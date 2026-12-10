import { afterEach, expect, it, vi } from 'vitest';
import { bookApi, mapBookSources } from './client';
import { askBookVerification } from './verification-client';
import { parseBookSources } from './sources';
vi.mock('./verification-client', () => ({ askBookVerification: vi.fn() }));
const source = parseBookSources(JSON.stringify({ bookSourceName: '源', bookSourceUrl: 'https://example.com/', ruleSearch: {} })).sources[0];
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(askBookVerification).mockReset(); });
it('deferred challenges release all query workers so later healthy sources still run', async () => {
  vi.stubGlobal('window', { location: { pathname: '/library' }, dispatchEvent: vi.fn() });
  vi.mocked(askBookVerification).mockImplementation(() => new Promise(() => {}));
  const fetch = vi.fn(async (_url, init) => { const id = JSON.parse(init.body).source.id; return id === 'healthy' ? Response.json({ result: ['可读书籍'] }) : Response.json({ challenge: { id }, error: '需要验证码' }, { status: 409 }); });
  vi.stubGlobal('fetch', fetch);
  const rows = ['one', 'two', 'three', 'healthy'].map(id => ({ ...source, id }));
  const result = await mapBookSources(rows, source => bookApi<string[]>(source, 'search', {}, undefined, { verification: 'defer' }), AbortSignal.timeout(1000));
  expect(fetch).toHaveBeenCalledTimes(4); expect(result.result).toEqual([['可读书籍']]); expect(result.errors).toHaveLength(3);
});
it('interactive single-source reading retries once after confirmation, but background updates never prompt', async () => {
  vi.stubGlobal('window', { location: { pathname: '/library' }, dispatchEvent: vi.fn() });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ challenge: { id: 'manual' }, error: '需要验证码' }, { status: 409 })).mockResolvedValueOnce(Response.json({ result: '章节正文' })).mockResolvedValueOnce(Response.json({ challenge: { id: 'background' }, error: '需要验证码' }, { status: 409 }));
  vi.stubGlobal('fetch', fetch); vi.mocked(askBookVerification).mockResolvedValue(true);
  expect(await bookApi(source, 'content')).toBe('章节正文');
  await expect(bookApi(source, 'detail', {}, undefined, { verification: 'silent' })).rejects.toThrow('需要验证码'); expect(askBookVerification).toHaveBeenCalledTimes(1);
});
it('a single manual probe opens verification from settings as well as the library, then retries the original keyword once', async () => {
  vi.stubGlobal('window', { location: { pathname: '/' }, dispatchEvent: vi.fn() });
  const waiting = { status: 'access', verification: { expiresAt: Date.now() + 120000 } }, ready = { status: 'ready' };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ result: waiting, challenge: { id: 'probe' } })).mockResolvedValueOnce(Response.json({ result: ready }));
  vi.stubGlobal('fetch', fetch); vi.mocked(askBookVerification).mockResolvedValue(true);
  expect(await bookApi(source, 'probe', { keyword: '山海来信' }, undefined, { verification: 'wait' })).toEqual(ready);
  expect(askBookVerification).toHaveBeenCalledTimes(1); expect(fetch).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ action: 'probe', keyword: '山海来信' });
});
it('batch probes keep a structured verification result without blocking, and skipping a single probe preserves that result', async () => {
  vi.stubGlobal('window', { location: { pathname: '/library' }, dispatchEvent: vi.fn() });
  const result = { status: 'access', verification: { expiresAt: Date.now() + 120000 } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ result, challenge: { id: 'probe' } })));
  expect(await bookApi(source, 'probe', {}, undefined, { verification: 'silent' })).toEqual(result); expect(askBookVerification).not.toHaveBeenCalled();
  vi.mocked(askBookVerification).mockResolvedValue(false);
  expect(await bookApi(source, 'probe', {}, undefined, { verification: 'wait' })).toEqual(result); expect(askBookVerification).toHaveBeenCalledTimes(1);
});
it('does not endlessly reopen a probe when the verified retry meets a fresh CAPTCHA', async () => {
  vi.stubGlobal('window', { location: { pathname: '/library' }, dispatchEvent: vi.fn() });
  const result = { status: 'access', verification: { expiresAt: Date.now() + 120000 } }, fetch = vi.fn(async () => Response.json({ result, challenge: { id: 'new-probe' } }));
  vi.stubGlobal('fetch', fetch); vi.mocked(askBookVerification).mockResolvedValue(true);
  expect(await bookApi(source, 'probe', {}, undefined, { verification: 'wait' })).toEqual(result); expect(fetch).toHaveBeenCalledTimes(2); expect(askBookVerification).toHaveBeenCalledTimes(1);
});
