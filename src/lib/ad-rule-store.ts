import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { verify } from 'node:crypto';
import trust from '../../desktop/update-trust.json';
import { fetchUpstream } from './fetch-utils';
import { AD_RULE_MAX_BYTES, AD_RULE_PURPOSE, validateAdRules, type AdRuleSet } from './ad-rule-policy';
import { bundledAdRules } from './hls-ad-filter';

export const AD_RULE_URL = 'https://raw.githubusercontent.com/yyxp1989/YYTV-Releases/main/yytv-ad-rules.json';
export interface SignedAdRules { purpose: string; keyId: string; payload: string; signature: string }

export function verifyAdRules(document: unknown, publicKey = trust.publicKey): AdRuleSet {
  const d = document as SignedAdRules;
  if (!d || typeof d !== 'object' || Array.isArray(d) || d.purpose !== AD_RULE_PURPOSE || d.keyId !== trust.keyId || typeof d.payload !== 'string' || d.payload.length > AD_RULE_MAX_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(d.payload) || typeof d.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(d.signature)) throw new Error('规则签名格式无效');
  if (!verify(null, Buffer.from(`${AD_RULE_PURPOSE}\n${d.payload}`), publicKey, Buffer.from(d.signature, 'base64'))) throw new Error('规则签名校验失败');
  return validateAdRules(JSON.parse(Buffer.from(d.payload, 'base64').toString('utf8')));
}

export async function boundedText(response: Response, limit = AD_RULE_MAX_BYTES): Promise<string> {
  if (!response.ok || Number(response.headers.get('content-length') || 0) > limit || !response.body) throw new Error('规则响应无效');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length; if (size > limit) throw new Error('规则文件过大');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}

export class AdRuleStore {
  private active = bundledAdRules;
  private initialized?: Promise<void>;
  private pending?: Promise<void>;
  private lastCheck = 0;
  constructor(private file: string, private request: () => Promise<Response> = () => fetchUpstream(AD_RULE_URL, { timeoutMs: 5000, headers: { Accept: 'application/json' } }), private publicKey = trust.publicKey) {}
  private init(): Promise<void> {
    return this.initialized ??= (async () => {
      try {
        const stat = await fs.stat(this.file); if (stat.size > AD_RULE_MAX_BYTES) return;
        const cached = verifyAdRules(JSON.parse(await fs.readFile(this.file, 'utf8')), this.publicKey);
        if (cached.version >= this.active.version) this.active = cached;
      } catch { /* First run or damaged cache: bundled rules remain available. */ }
    })();
  }
  async get(): Promise<AdRuleSet> { await this.init(); return this.active; }
  async refresh(): Promise<void> {
    await this.init();
    if (this.pending) return this.pending;
    if (Date.now() - this.lastCheck < 6 * 60 * 60 * 1000) return;
    this.lastCheck = Date.now();
    this.pending = (async () => {
      try {
        const text = await boundedText(await this.request()), signed = JSON.parse(text);
        const next = verifyAdRules(signed, this.publicKey);
        if (next.version <= this.active.version) return;
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        const staging = `${this.file}.part`;
        await fs.writeFile(staging, text, { mode: 0o600 });
        await fs.rename(staging, this.file);
        this.active = next;
      } catch { /* Offline, unpublished feed, invalid signature or failed disk write: retain last good rules. */ }
    })().finally(() => { this.pending = undefined; });
    return this.pending;
  }
}
export const adRuleStore = new AdRuleStore(path.join(process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache/libretv/metadata'), 'ad-rules.json'));
