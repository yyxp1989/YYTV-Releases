import { afterEach, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AdRuleStore, boundedText, verifyAdRules } from './ad-rule-store';
import { AD_RULE_PURPOSE, validateAdRules } from './ad-rule-policy';
import { bundledAdRules } from './hls-ad-filter';
const keys = generateKeyPairSync('ed25519'), publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const signed = (version: number) => {
  const payload = Buffer.from(JSON.stringify({ ...bundledAdRules, version })).toString('base64');
  return { purpose: AD_RULE_PURPOSE, keyId: 'yytv-ed25519-2026', payload, signature: sign(null, Buffer.from(`${AD_RULE_PURPOSE}\n${payload}`), keys.privateKey).toString('base64') };
};
const dirs: string[] = [];
async function file() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-rules-')); dirs.push(dir); return path.join(dir, 'ad-rules.json'); }
afterEach(async () => { vi.useRealTimers(); await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))); });
it('authenticates the exact payload and separates rule signatures from App manifests', () => {
  expect(verifyAdRules(signed(2), publicKey).version).toBe(2);
  expect(() => verifyAdRules({ ...signed(2), payload: signed(3).payload }, publicKey)).toThrow();
  expect(() => verifyAdRules({ ...signed(2), purpose: 'yytv-update' }, publicKey)).toThrow();
  expect(() => verifyAdRules(signed(2))).toThrow();
});
it('rejects scripts, unknown fields, scope-only deletion and duplicate IDs', () => {
  for (const rules of [[{ id: 'x', action: 'remove', code: 'fetch()' }], [{ id: 'x', action: 'remove', hosts: ['cdn.example'] }], [bundledAdRules.rules[0], bundledAdRules.rules[0]]]) expect(() => validateAdRules({ ...bundledAdRules, rules })).toThrow();
});
it('persists a signed update, reloads offline and refuses a downgrade', async () => {
  const target = await file(); const request = vi.fn(async () => Response.json(signed(2)));
  const store = new AdRuleStore(target, request, publicKey);
  await Promise.all([store.refresh(), store.refresh()]); expect(request).toHaveBeenCalledOnce(); expect((await store.get()).version).toBe(2);
  const restarted = new AdRuleStore(target, async () => Response.json(signed(1)), publicKey);
  await restarted.refresh(); expect((await restarted.get()).version).toBe(2);
  const offline = new AdRuleStore(target, async () => { throw new Error('offline'); }, publicKey);
  await offline.refresh(); expect((await offline.get()).version).toBe(2);
});
it('retains bundled or last-good rules after a bad signature or damaged cache', async () => {
  const target = await file(); await fs.writeFile(target, '{broken');
  const store = new AdRuleStore(target, async () => Response.json({ ...signed(3), signature: signed(2).signature }), publicKey);
  await store.refresh(); expect((await store.get()).version).toBe(1);
  expect(await fs.readFile(target, 'utf8')).toBe('{broken');
});
it('bounds response size even without content-length', async () => {
  await expect(boundedText(new Response('x'.repeat(100)), 20)).rejects.toThrow();
});
