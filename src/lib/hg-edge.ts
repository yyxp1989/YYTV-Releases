import { createCipheriv, createDecipheriv, createECDH, hkdfSync } from 'node:crypto';

/**
 * hg.json 源专用的取源解码：复刻 HGhubX 的 dx150-edge-v1。
 *
 * - 公开只读：POST /api/public/request + X-HG-Public-JSON，明文信封；
 * - 其余 scope：ECDH P-256 握手 → HKDF-SHA256 派生 req/res → AES-256-GCM 封装，
 *   nonce = 12 字节（末 4 字节为 BE32(seq)），AAD = "<info>\nreq|res\n<seq>\n<ts>"。
 *
 * 该模块只在服务端运行（Next route runtime = nodejs），不执行插件 code。
 */
const PROTOCOL = 'dx150-edge-v1';
const SCOPE_PUBLIC = 'public';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 12_000;

export type HgScope = 'public' | 'dynamic' | 'playback' | 'user' | 'account';

interface HgSession {
  origin: string;
  scope: HgScope;
  info: string;
  kid: string;
  sid: string;
  reqKey: Buffer;
  resKey: Buffer;
  clockOffset: number;
  expiresAt: number;
  seq: number;
}

export interface HgPathRequest {
  scope: HgScope;
  method: 'GET' | 'POST' | 'DELETE' | 'HEAD';
  path: string;
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
}

const sessions = new Map<string, HgSession>();

const b64 = (value: Buffer) => value.toString('base64');
const b64url = (value: Buffer) => value.toString('base64url');
const fromB64 = (value: string) => Buffer.from(String(value || ''), 'base64');

function sortQuery(pathWithQuery: string): string {
  const index = pathWithQuery.indexOf('?');
  if (index < 0) return pathWithQuery;
  const pathname = pathWithQuery.slice(0, index);
  const query = pathWithQuery.slice(index + 1);
  if (!query) return pathname;
  const pairs = query.split('&').filter(Boolean).map(pair => {
    const eq = pair.indexOf('=');
    return eq < 0 ? [pair, ''] : [pair.slice(0, eq), pair.slice(eq + 1)];
  });
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `${pathname}?${pairs.map(([key, value]) => (value ? `${key}=${value}` : key)).join('&')}`;
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function request(origin: string, pathname: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) {
  const response = await fetch(`${origin}${pathname}`, {
    ...init,
    signal: withTimeout(signal, timeoutMs),
    headers: { Accept: 'application/json', Referer: `${origin}/`, ...(init.headers || {}) },
    cache: 'no-store',
    redirect: 'error',
  });
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error('hg 接口响应过大');
  }
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new Error('hg 接口响应过大');
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  return { status: response.status, ok: response.ok, text, headers: response.headers };
}

function unwrap(status: number, text: string): unknown {
  if (status === 401) throw new Error('hg 源需要登录');
  const trimmed = (text || '').trim();
  if (status < 200 || status >= 300) {
    let message = '';
    try { const parsed = JSON.parse(trimmed); message = String(parsed?.error || parsed?.msg || parsed?.message || ''); } catch { /* 非 JSON */ }
    throw new Error(message ? `HTTP ${status}: ${message}` : `HTTP ${status}`);
  }
  if (!trimmed) return null;
  const parsed = JSON.parse(trimmed);
  if (parsed === null) return null;
  if (typeof parsed === 'object' && parsed.status === 1) return 'data' in parsed ? parsed.data : null;
  throw new Error(String((parsed && (parsed.msg || parsed.message || parsed.error)) || 'hg 接口返回失败'));
}

function handshakePath(scope: HgScope) {
  return `/api/${scope}/request`;
}

async function handshake(origin: string, scope: HgScope, signal?: AbortSignal): Promise<HgSession> {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey();
  const response = await request(origin, handshakePath(scope), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ v: 1, type: 'hello', client_pub: b64url(publicKey) }),
  }, HANDSHAKE_TIMEOUT_MS, signal);
  if (response.status === 404 || response.status === 405) {
    throw Object.assign(new Error('hg 源不支持加密通道'), { legacy: true });
  }
  if (!response.ok) throw new Error(`hg 握手失败（HTTP ${response.status}）`);
  const hello = JSON.parse(response.text);
  if (hello?.v !== 1 || hello?.type !== 'hello' || !hello.server_pub || !hello.salt) {
    throw new Error('hg 握手响应格式无效');
  }
  const info = `${PROTOCOL}\n${scope}\n${hello.site}\n${hello.kid}\n${hello.sid}`;
  const salt = fromB64(hello.salt);
  const shared = ecdh.computeSecret(fromB64(hello.server_pub));
  const reqKey = Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(`${info}\nreq`), 32));
  const resKey = Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(`${info}\nres`), 32));
  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(30, Number(hello.expires_at) - Number(hello.server_time));
  return {
    origin, scope, info, kid: String(hello.kid), sid: String(hello.sid), reqKey, resKey,
    clockOffset: Number(hello.server_time) - now, expiresAt: Date.now() + ttl * 1000, seq: 0,
  };
}

async function getSession(origin: string, scope: HgScope, signal: AbortSignal | undefined, force = false): Promise<HgSession> {
  const key = `${origin}|${scope}`;
  const cached = sessions.get(key);
  if (!force && cached && cached.expiresAt - Date.now() > 15_000 && cached.seq < 16_000) return cached;
  const fresh = await handshake(origin, scope, signal);
  sessions.set(key, fresh);
  return fresh;
}

function nonceFor(seq: number): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt32BE(seq >>> 0, 8);
  return nonce;
}

function seal(key: Buffer, nonce: Buffer, plaintext: string, aad: string): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  return Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final(), cipher.getAuthTag()]);
}

function open(key: Buffer, nonce: Buffer, sealed: Buffer, aad: string): string {
  const tag = sealed.subarray(sealed.length - 16);
  const body = sealed.subarray(0, sealed.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

function encodeBody(body: unknown): { body: string; contentType: string } {
  if (body === undefined || body === null) return { body: '', contentType: '' };
  return { body: b64(Buffer.from(JSON.stringify(body), 'utf8')), contentType: 'application/json' };
}

function decryptInner(text: string): unknown {
  const inner = JSON.parse(text);
  if (!inner || typeof inner !== 'object') throw new Error('hg 加密响应无效');
  const bodyText = inner.body ? fromB64(String(inner.body)).toString('utf8') : '';
  return unwrap(Number(inner.status), bodyText);
}

/** 一次 hg 接口调用（自动选择公开快通道或加密通道）。 */
export async function hgCall(origin: string, { scope, method, path, body, token, signal }: HgPathRequest): Promise<unknown> {
  const base = origin.replace(/\/+$/, '');
  const finalPath = scope === SCOPE_PUBLIC ? sortQuery(path) : path;
  const encoded = encodeBody(body);
  const envelope = { method, path: finalPath, body: encoded.body, content_type: encoded.contentType };

  if (scope === SCOPE_PUBLIC && method === 'GET' && body === undefined) {
    const response = await request(base, handshakePath(scope), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-HG-Public-JSON': '1' },
      body: JSON.stringify(envelope),
    }, CALL_TIMEOUT_MS, signal);
    if (response.status !== 404 && response.status !== 405) return unwrap(response.status, response.text);
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const session = await getSession(base, scope, signal, attempt > 0);
      session.seq += 1;
      const seq = session.seq;
      const ts = Math.floor(Date.now() / 1000) + session.clockOffset;
      const packet: Record<string, unknown> = { request: envelope };
      if (token && scope !== SCOPE_PUBLIC) packet.authorization = `Bearer ${token}`;
      const nonce = nonceFor(seq);
      const aadRequest = `${session.info}\nreq\n${seq}\n${ts}`;
      const sealed = seal(session.reqKey, nonce, JSON.stringify(packet), aadRequest);
      const response = await request(base, handshakePath(scope), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ v: 1, type: 'call', kid: session.kid, sid: session.sid, seq, ts, ciphertext: b64url(sealed) }),
      }, CALL_TIMEOUT_MS, signal);
      if (response.status === 404 || response.status === 405) throw Object.assign(new Error('hg 源不支持加密通道'), { legacy: true });
      if (!response.ok) {
        sessions.delete(`${base}|${scope}`);
        lastError = new Error(`hg 调用失败（HTTP ${response.status}）`);
        continue;
      }
      const result = JSON.parse(response.text);
      if (result?.v !== 1 || result?.type !== 'result' || result?.sid !== session.sid || result?.kid !== session.kid
        || result?.seq !== seq || result?.ts !== ts) {
        sessions.delete(`${base}|${scope}`);
        lastError = new Error('hg 加密响应不匹配');
        continue;
      }
      const plaintext = open(session.resKey, nonce, fromB64(String(result.ciphertext)), `${session.info}\nres\n${seq}\n${ts}`);
      sessions.set(`${base}|${scope}`, session);
      return decryptInner(plaintext);
    } catch (error) {
      if ((error as { legacy?: boolean })?.legacy) {
        // 旧版明文接口：同一信封发给 /api/edge/request
        const response = await request(base, '/api/edge/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(envelope),
        }, CALL_TIMEOUT_MS, signal);
        return unwrap(response.status, response.text);
      }
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('hg 接口调用失败');
}

export interface HgVideo {
  id: number | string;
  title?: string;
  cover?: string;
  episode_count?: number;
  total_episodes?: number;
  duration?: number | string;
  description?: string;
  tags?: unknown;
  author?: { name?: string };
  is_finished?: boolean;
  [key: string]: unknown;
}

export interface HgList {
  items: HgVideo[];
  pagination?: { page?: number; pages?: number; size?: number; total?: number };
}

export interface HgEpisode {
  ep_num?: number;
  title?: string;
  duration?: number;
  status?: number;
}

export interface HgDetail extends HgVideo {
  episodes?: HgEpisode[];
  episode_count?: number;
  total_episodes?: number;
}

export interface HgPlayback {
  mode?: number;
  cdn?: { authKey?: string; authValue?: string; imgAuthKey?: string; imgAuthValue?: string; [key: string]: unknown };
  streams?: { main?: string; hevc?: string; preview?: string };
  [key: string]: unknown;
}

const listOrEmpty = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export async function hgHome(origin: string, { page = 1, size = 6, tag, signal }: { page?: number; size?: number; tag?: string; signal?: AbortSignal } = {}): Promise<HgList> {
  const path = tag ? `/api/videos/tag/${encodeURIComponent(tag)}?page=${page}&size=${size}&sort=latest` : `/api/videos?page=${page}&size=${size}`;
  const data = await hgCall(origin, { scope: 'public', method: 'GET', path, signal });
  return { items: listOrEmpty((data as HgList)?.items) as HgVideo[], pagination: (data as HgList)?.pagination };
}

export async function hgSearch(origin: string, keyword: string, { page = 1, size = 20, signal }: { page?: number; size?: number; signal?: AbortSignal } = {}): Promise<HgList> {
  const data = await hgCall(origin, { scope: 'dynamic', method: 'GET', path: `/api/search?q=${encodeURIComponent(keyword)}&page=${page}&size=${size}`, signal });
  return { items: listOrEmpty((data as HgList)?.items) as HgVideo[], pagination: (data as HgList)?.pagination };
}

export async function hgDetail(origin: string, id: string, signal?: AbortSignal): Promise<HgDetail> {
  return (await hgCall(origin, { scope: 'dynamic', method: 'GET', path: `/api/videos/${encodeURIComponent(id)}`, signal })) as HgDetail;
}

export async function hgPlayback(origin: string, id: string, ep: number, signal?: AbortSignal): Promise<HgPlayback> {
  const primary = await hgCall(origin, {
    scope: 'playback', method: 'POST', path: `/api/videos/${encodeURIComponent(id)}/episodes/${Number(ep) || 1}/playback`, body: {}, signal,
  }).catch(error => { throw error; });
  const playback = primary as HgPlayback;
  if (playback?.streams?.main || playback?.streams?.hevc) return playback;
  const legacy = await hgCall(origin, {
    scope: 'playback', method: 'GET', path: `/api/videos/${encodeURIComponent(id)}/play?ep=${Number(ep) || 1}&page_texts=0`, signal,
  });
  return legacy as HgPlayback;
}

/** 源测活：解析包 + 首页样本，返回可展示的结果。 */
export async function hgProbe(origin: string, signal?: AbortSignal): Promise<{ ms: number; count: number; sampleTitle?: string }> {
  const started = Date.now();
  const list = await hgHome(origin, { page: 1, size: 3, signal });
  return { ms: Date.now() - started, count: list.items.length, sampleTitle: list.items[0]?.title };
}
