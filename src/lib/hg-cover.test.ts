import { createCipheriv } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hgCoverUrl, parseHgCoverReference, readHgCover } from './hg-cover';
import type { HgSourceMeta } from './hg-source';
import { buildImageCandidates } from './utils';
import { signSession, verifySession } from './auth';

const imageDecrypt = { algorithm: 'aes-128-cbc', key: '0123456789abcdef', iv: 'abcdefghijklmnop' };
const source: HgSourceMeta = { id: 'cover-test', version: '1', apiVersion: '1', name: '样例', origin: 'https://img.example', channels: [], imageDecrypt };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=', 'base64');
afterEach(() => vi.unstubAllEnvs());

describe('HG 封面', () => {
  it('桌面封面签名跨会话有效，同时登录会话仍随服务重启失效', () => {
    vi.stubEnv('PROXY_SECRET', 'fixture-session-one');
    vi.stubEnv('LIBRETV_HG_COVER_KEY', 'cover-fixture');
    const session = signSession().token;
    const cover = hgCoverUrl('/cover.png', source)!;
    vi.stubEnv('PROXY_SECRET', 'fixture-session-two');
    expect(verifySession(session)).toBe(false);
    expect(parseHgCoverReference(cover)?.url).toBe('https://img.example/cover.png');
    vi.stubEnv('LIBRETV_HG_COVER_KEY', 'another-cover-fixture');
    expect(parseHgCoverReference(cover)).toBeNull();
  });

  it('在各种图片模式中保留站内引用，并拒绝签名被修改的引用', () => {
    const url = hgCoverUrl('/cover.png?auth_key=fixture', source)!;
    expect(parseHgCoverReference(url)).toEqual({ url: 'https://img.example/cover.png?auth_key=fixture', settings: imageDecrypt });
    for (const mode of ['direct', 'proxy', 'custom'] as const) {
      expect(buildImageCandidates(url, mode, 'https://proxy.example?url={url}')).toEqual([url]);
    }
    expect(parseHgCoverReference(url.slice(0, -1) + (url.endsWith('0') ? '1' : '0'))).toBeNull();
    expect(hgCoverUrl('/cover.png', { ...source, imageDecrypt: undefined })).toBe('https://img.example/cover.png');
  });

  it('解密图片，兼容明文图片，并拒绝非图片或超过限制的响应', async () => {
    const cipher = createCipheriv(imageDecrypt.algorithm, imageDecrypt.key, imageDecrypt.iv);
    const encrypted = Buffer.concat([cipher.update(png), cipher.final()]);
    expect(await readHgCover(new Response(encrypted), imageDecrypt)).toEqual({ bytes: png, type: 'image/png' });
    expect(await readHgCover(new Response(new Uint8Array(png)), imageDecrypt)).toEqual({ bytes: png, type: 'image/png' });
    expect(await readHgCover(new Response('<html>error</html>'), imageDecrypt)).toBeNull();
    expect(await readHgCover(new Response('oversize', { headers: { 'Content-Length': '5000000' } }), imageDecrypt)).toBeNull();
  });
});
