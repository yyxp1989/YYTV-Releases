import { createCipheriv, createDecipheriv, createECDH, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { hkdfSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hgDetail, hgHome, hgPlayback, hgSearch } from './hg-edge';
import { hgPlaybackResult } from './hg-mapping';

const PROTOCOL = 'dx150-edge-v1';
const b64 = (value: Buffer) => value.toString('base64');
const b64url = (value: Buffer) => value.toString('base64url');
const fromB64 = (value: string) => Buffer.from(String(value), 'base64');

interface MockSession { sid: string; kid: string; reqKey: Buffer; resKey: Buffer; info: string }

const sessions = new Map<string, MockSession>();
let hellos = 0;
let calls = 0;

const business: Record<string, unknown> = {
  '/api/videos': { items: [{ id: 12, title: '样例短剧', cover: 'https://img.example/cover.jpg', episode_count: 2 }], pagination: { page: 1, pages: 1 } },
  '/api/search': { items: [{ id: 12, title: '样例短剧', cover: 'https://img.example/cover.jpg', episode_count: 2 }], pagination: { page: 1, pages: 1 } },
  '/api/videos/12': {
    id: 12, title: '样例短剧', cover: 'https://img.example/cover.jpg', episode_count: 2, total_episodes: 2,
    episodes: [{ ep_num: 1, title: '第1集' }, { ep_num: 2, title: '第2集' }], tags: ['短剧'],
  },
  '/api/videos/12/episodes/1/playback': {
    mode: 1, id: '12', ep: 1,
    cdn: { authKey: 'x-cdn-auth', authValue: 'cdn-secret' },
    streams: { main: 'https://cdn.example/play.m3u8?auth_key=abc' },
  },
};

function nonceFor(seq: number) {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt32BE(seq >>> 0, 8);
  return nonce;
}

function seal(key: Buffer, nonce: Buffer, plaintext: string, aad: string) {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  return Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final(), cipher.getAuthTag()]);
}

function open(key: Buffer, nonce: Buffer, sealed: Buffer, aad: string) {
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString('utf8');
}

let server: Server;
let origin = '';

function json(res: import('node:http').ServerResponse, body: string, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }); res.end(body);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const scope = /^\/api\/([^/]+)\/request$/.exec(req.url || '')?.[1] || '';
      if (!scope) return json(res, '{}', 404);
      const body = raw ? JSON.parse(raw) : {};
      // 公开快通道：明文信封直接返回 {status:1,data}
      if (scope === 'public' && !body.type) {
        const path = String(body.path || '').split('?')[0];
        const data = business[path] || { items: [] };
        return json(res, JSON.stringify({ status: 1, data }));
      }
      if (body.type === 'hello') {
        hellos += 1;
        const ecdh = createECDH('prime256v1');
        ecdh.generateKeys();
        const salt = randomBytes(32);
        const shared = ecdh.computeSecret(fromB64(body.client_pub));
        const sid = b64url(randomBytes(18));
        const kid = 'v20261202';
        const site = 'mock.local';
        const info = `${PROTOCOL}\n${scope}\n${site}\n${kid}\n${sid}`;
        const now = Math.floor(Date.now() / 1000);
        sessions.set(sid, {
          sid, kid, info,
          reqKey: Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(`${info}\nreq`), 32)),
          resKey: Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(`${info}\nres`), 32)),
        });
        return json(res, JSON.stringify({
          v: 1, type: 'hello', kid, sid, site,
          server_pub: b64url(ecdh.getPublicKey()), salt: b64(salt),
          server_time: now, expires_at: now + 600,
        }));
      }
      if (body.type === 'call') {
        calls += 1;
        const session = sessions.get(String(body.sid));
        if (!session) return json(res, JSON.stringify({ error: 'unknown session' }), 400);
        const plaintext = open(session.reqKey, nonceFor(body.seq), fromB64(body.ciphertext), `${session.info}\nreq\n${body.seq}\n${body.ts}`);
        const packet = JSON.parse(plaintext);
        const path = String(packet?.request?.path || '').split('?')[0];
        const data = business[path];
        if (!data) return json(res, JSON.stringify({ error: 'not found' }), 404);
        const inner = JSON.stringify({ status: 200, headers: { 'content-type': ['application/json'] }, body: b64(Buffer.from(JSON.stringify({ status: 1, data }), 'utf8')) });
        const sealed = seal(session.resKey, nonceFor(body.seq), inner, `${session.info}\nres\n${body.seq}\n${body.ts}`);
        return json(res, JSON.stringify({ v: 1, type: 'result', kid: session.kid, sid: session.sid, seq: body.seq, ts: body.ts, ciphertext: b64url(sealed) }));
      }
      return json(res, '{}', 400);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server 未启动');
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe('hg-edge（dx150-edge-v1）', () => {
  it('公开快通道取首页', async () => {
    const list = await hgHome(origin, { page: 1, size: 6 });
    expect(list.items).toHaveLength(1);
    expect(list.items[0].title).toBe('样例短剧');
  });

  it('流式读取超过上限时取消响应', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)); }, cancel });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream)));
    try {
      await expect(hgHome(origin)).rejects.toThrow('hg 接口响应过大');
      expect(cancel).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it('加密通道取搜索/详情/播放，并复用同一会话', async () => {
    const search = await hgSearch(origin, '样例');
    expect(search.items[0].id).toBe(12);
    const detail = await hgDetail(origin, '12');
    expect(detail.episodes).toHaveLength(2);
    const playback = await hgPlayback(origin, '12', 1);
    const resolved = hgPlaybackResult(playback);
    expect(resolved).toEqual({ url: 'https://cdn.example/play.m3u8?auth_key=abc', headers: { 'x-cdn-auth': 'cdn-secret' }, isHls: true });
    // dynamic 与 playback 各自一个会话：共 2 次握手；三次加密调用复用会话
    expect(hellos).toBe(2);
    expect(calls).toBe(3);
  });
});
