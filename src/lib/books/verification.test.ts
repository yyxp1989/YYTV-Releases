import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { BookSession, bookSession, withBookSession } from './verification-session';
import { parseBookSources } from './sources';
import { captchaImage, decodeBmp } from './captcha-image';
import { handleBookVerification, BookVerificationRequired, answerBookChallenge, cancelBookChallenge, captchaForm, pendingBookChallenge, verificationConfig, type VerificationTransport } from './verification';
import { recognizeCaptcha } from './captcha-ocr';
import { ruleElements, runBookScript, type RuleContext } from './rules';
vi.mock('./captcha-ocr', () => ({ recognizeCaptcha: vi.fn() }));
const source = () => parseBookSources(JSON.stringify({ bookSourceName: '验证码测试', bookSourceUrl: 'https://books.example', searchUrl: '/search', ruleSearch: { bookList: '.book' }, imageVerification: { kind: 'form', imageUrl: '/captcha', field: 'yzm', length: 4, characters: '0123456789' } })).sources[0];
const form = { content: '<form action="/search"><input name="actyzm" value="csrf-test"><input name="yzm"><input name="button" value="确认"></form>', url: 'https://books.example/search' };
let directory: string, png: Buffer;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-verification-unit-')); vi.stubEnv('LIBRETV_METADATA_DIR', directory); vi.mocked(recognizeCaptcha).mockReset().mockResolvedValue('1234'); png = await sharp({ create: { width: 100, height: 25, channels: 3, background: '#fff' } }).png().toBuffer(); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(directory, { recursive: true, force: true }); });
it('decodes a bounded bottom-up BMP and rejects dimensions, compression and truncation', async () => {
  const bmp = Buffer.alloc(70); bmp.write('BM'); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(2, 18); bmp.writeInt32LE(2, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28); bmp[54] = 255; bmp[62 + 2] = 255;
  const decoded = decodeBmp(bmp); expect(decoded).toMatchObject({ width: 2, height: 2 }); expect([...decoded.data.subarray(0, 3)]).toEqual([255, 0, 0]); expect([...decoded.data.subarray(6, 9)]).toEqual([0, 0, 255]);
  expect((await captchaImage(bmp)).png.subarray(1, 4).toString()).toBe('PNG');
  expect(() => decodeBmp(bmp.subarray(0, 55))).toThrow(); const bad = Buffer.from(bmp); bad.writeInt32LE(100000, 18); expect(() => decodeBmp(bad)).toThrow(); bad.writeInt32LE(2, 18); bad.writeUInt32LE(1, 30); expect(() => decodeBmp(bad)).toThrow();
});
it('cookies respect source, origin, path, expiry and safe redirect destinations', () => {
  const session = new BookSession('test', 'https://books.example', directory);
  session.capture('https://books.example/login', new Response('', { headers: { 'Set-Cookie': 'sid=private-session; Path=/search; Secure; HttpOnly' } }));
  expect(session.header('https://books.example/search/book')).toContain('sid=private-session'); expect(session.header('https://books.example/searching')).toBe(''); expect(session.header('https://other.example/search')).toBe('');
  const headers = session.headers('https://other.example/', new Headers()); expect(headers.has('cookie')).toBe(false); expect(headers.has('authorization')).toBe(false);
  session.capture('https://books.example/', new Response('', { headers: { 'Set-Cookie': 'bad=secret; Domain=other.example; Path=/' } })); expect(session.cookies.some(c => c.name === 'bad')).toBe(false);
  session.capture('https://books.example/', new Response('', { headers: { 'Set-Cookie': 'sid=; Path=/search; Max-Age=0' } })); expect(session.header('https://books.example/search')).toBe('');
});
it('persists encrypted cookies across a fresh session and serializes same-source operations', async () => {
  const s = bookSession(source()), calls: string[] = [];
  await Promise.all([withBookSession(s, AbortSignal.timeout(1000), async () => { calls.push('a'); await new Promise(r => setTimeout(r, 10)); s.capture(s.origin + '/', new Response('', { headers: { 'Set-Cookie': 'sid=sensitive-value; Path=/' } })); calls.push('b'); }), withBookSession(s, AbortSignal.timeout(1000), async () => { calls.push('c'); })]);
  expect(calls).toEqual(['a', 'b', 'c']); const file = path.join(s.directory, s.key + '.json'), contents = await fs.readFile(file, 'utf8'); expect(contents).not.toContain('sensitive-value'); expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  const fresh = new BookSession(s.key, s.origin, s.directory); await withBookSession(fresh, AbortSignal.timeout(1000), async () => { expect(fresh.header(s.origin + '/')).toContain('sid=sensitive-value'); fresh.capture(s.origin + '/', new Response('', { headers: { 'Set-Cookie': 'sid=; Max-Age=0; Path=/' } })); });
  await expect(fs.stat(file)).rejects.toThrow();
  const changed = bookSession({ ...source(), searchUrl: '/changed' }); expect(changed.key).not.toBe(s.key);
});
it('validates images and form origins and never turns an account password form into automatic CAPTCHA login', () => {
  const s = source(), config = verificationConfig(s)!; expect(captchaForm(form, config)?.fields).toEqual({ actyzm: 'csrf-test', button: '确认' });
  expect(captchaForm({ ...form, content: form.content.replace('</form>', '<input type="password"></form>') }, config)).toBeUndefined();
  expect(() => captchaForm({ ...form, content: form.content.replace('/search', 'https://evil.example/collect') }, config)).toThrow('同一站点');
  expect(() => verificationConfig({ ...s, imageVerification: { kind: 'form', imageUrl: 'http://127.0.0.1/a' } })).toThrow();
});
it('recognition submits CSRF and code and returns only the server-accepted page', async () => {
  const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000);
  const transport = vi.fn<VerificationTransport>().mockImplementation(async (url, options, _signal, image) => { if (image) return png; expect(url).toBe(form.url); expect(options.body).toContain('actyzm=csrf-test'); expect(options.body).toContain('yzm=1234'); return { ...form, content: '<article class="book">匹配的书籍</article>' }; });
  const page = await withBookSession(session, signal, () => handleBookVerification(s, session, form, transport, signal)); expect(page.content).toContain('匹配的书籍'); expect(transport).toHaveBeenCalledTimes(2); expect(pendingBookChallenge(session)).toBeUndefined();
});
it('refreshes an unreadable image and continues automatically when the second image is recognized', async () => {
  const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000), second = await sharp(png).negate().png().toBuffer(); let images = 0, posts = 0;
  vi.mocked(recognizeCaptcha).mockResolvedValueOnce('').mockResolvedValueOnce('1234');
  const transport: VerificationTransport = async (_url, options, _signal, image) => { if (image) return ++images === 1 ? png : second; posts++; expect(options.body).toContain('yzm=1234'); return { ...form, content: '<b>书籍列表</b>' }; };
  expect((await handleBookVerification(s, session, form, transport, signal)).content).toContain('书籍列表');
  expect(images).toBe(2); expect(posts).toBe(1); expect(vi.mocked(recognizeCaptcha).mock.calls[0][0].equals(vi.mocked(recognizeCaptcha).mock.calls[1][0])).toBe(false); expect(pendingBookChallenge(session)).toBeUndefined();
  const diagnostics = JSON.parse(await fs.readFile(path.join(session.directory, 'diagnostics-v1.json'), 'utf8'));
  expect(diagnostics.sources[0]).toMatchObject({ runs: 1, outcomes: { unrecognized: 1, accepted: 1 }, last: { outcome: 'accepted', attempts: 2, submissions: 1 } });
});
it('falls back after two unreadable images without submitting invalid or short answers', async () => {
  const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000); vi.mocked(recognizeCaptcha).mockResolvedValueOnce('12').mockResolvedValueOnce('12a4');
  const transport = vi.fn<VerificationTransport>().mockResolvedValue(png);
  await expect(handleBookVerification(s, session, form, transport, signal)).rejects.toMatchObject({ challenge: { automatic: { reason: 'unrecognized', attempts: 2 } } });
  expect(transport).toHaveBeenCalledTimes(2); expect(transport.mock.calls.every(args => args[3])).toBe(true); expect(pendingBookChallenge(session)?.automatic?.reason).toBe('unrecognized');
});
it('reports model failure separately, avoids pointless image refresh and omits raw errors from diagnostics', async () => {
  const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000); vi.mocked(recognizeCaptcha).mockRejectedValue(new Error('private model path /tmp/sensitive-session'));
  const transport = vi.fn<VerificationTransport>().mockResolvedValue(png);
  await expect(handleBookVerification(s, session, form, transport, signal)).rejects.toMatchObject({ challenge: { automatic: { reason: 'model-error', attempts: 1 } } });
  expect(transport).toHaveBeenCalledTimes(1); const record = await fs.readFile(path.join(session.directory, 'diagnostics-v1.json'), 'utf8'); expect(record).not.toMatch(/sensitive-session|books\.example|data:image|csrf-test|1234/); expect(JSON.parse(record).sources[0].outcomes['model-error']).toBe(1);
});
it('keeps the latest image and refreshed form tokens for manual entry after a rejected then unreadable attempt', async () => {
  const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000); let images = 0, posts = 0;
  vi.mocked(recognizeCaptcha).mockResolvedValueOnce('1234').mockResolvedValueOnce('');
  const transport: VerificationTransport = async (_url, options, _signal, image) => { if (image) { images++; return png; } posts++; if (posts === 1) return { ...form, content: form.content.replace('csrf-test', 'refreshed-token') }; expect(options.body).toContain('actyzm=refreshed-token'); return { ...form, content: '<b>已通过</b>' }; };
  await expect(handleBookVerification(s, session, form, transport, signal)).rejects.toMatchObject({ challenge: { automatic: { reason: 'unrecognized', attempts: 2 } } });
  expect(images).toBe(2); expect(posts).toBe(1); const view = pendingBookChallenge(session)!;
  expect(await answerBookChallenge(view.id, '9876', signal)).toMatchObject({ verified: true });
});
it('cancellation during recognition never creates a manual challenge or reports a model error', async () => {
  const s = source(), session = bookSession(s), controller = new AbortController();
  vi.mocked(recognizeCaptcha).mockImplementation(async () => { controller.abort(new DOMException('Stopped', 'AbortError')); throw controller.signal.reason; });
  await expect(handleBookVerification(s, session, form, async () => png, controller.signal)).rejects.toMatchObject({ name: 'AbortError' }); expect(pendingBookChallenge(session)).toBeUndefined();
  await expect(fs.stat(path.join(session.directory, 'diagnostics-v1.json'))).rejects.toThrow();
});
it('diagnostic write errors do not block the manual fallback', async () => {
  const file = path.join(directory, 'not-a-directory'); await fs.writeFile(file, 'unrelated'); const s = source(), session = new BookSession('a'.repeat(64), 'https://books.example', file);
  vi.mocked(recognizeCaptcha).mockResolvedValue('');
  await expect(handleBookVerification(s, session, form, async () => png, AbortSignal.timeout(5000))).rejects.toMatchObject({ challenge: { automatic: { reason: 'unrecognized', attempts: 2 } } }); expect(await fs.readFile(file, 'utf8')).toBe('unrelated');
});
it('failed automatic recognition is bounded and a manual answer resumes the same server form/session', async () => {
  const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000); let posts = 0;
  const transport: VerificationTransport = async (_url, options, _signal, image) => { if (image) return png; posts++; return options.body?.includes('yzm=9876') ? { ...form, content: '<b>书籍列表</b>' } : form; };
  let view;
  try { await withBookSession(session, signal, () => handleBookVerification(s, session, form, transport, signal)); } catch (e) { expect(e).toBeInstanceOf(BookVerificationRequired); view = (e as BookVerificationRequired).challenge; }
  expect(posts).toBe(2); expect(view!.automatic).toEqual({ reason: 'rejected', attempts: 2 }); expect(view!.image).toMatch(/^data:image\/png;base64,/); expect(JSON.stringify(view)).not.toContain('csrf-test');
  expect(await answerBookChallenge(view!.id, '9876', signal)).toMatchObject({ verified: true }); expect(pendingBookChallenge(session)).toBeUndefined(); await expect(answerBookChallenge(view!.id, '9876', signal)).rejects.toThrow('过期');
});
it('manual cancellation cannot create a stale replacement challenge after the network request finishes', async () => {
  vi.mocked(recognizeCaptcha).mockResolvedValue(''); const s = source(), session = bookSession(s), signal = AbortSignal.timeout(5000); let release!: () => void;
  const transport: VerificationTransport = async (_url, _options, _signal, image) => { if (image) return png; await new Promise<void>(r => { release = r; }); return form; };
  try { await handleBookVerification(s, session, form, transport, signal); } catch {}
  const view = pendingBookChallenge(session)!; const answering = answerBookChallenge(view.id, '1234', signal); await vi.waitFor(() => expect(release).toBeTypeOf('function')); cancelBookChallenge(view.id); release(); await expect(answering).rejects.toThrow('取消'); expect(pendingBookChallenge(session)).toBeUndefined();
});
it('supports leading JS plus CSS, GBK URL encoding, and propagates host verification through a script catch', async () => {
  const ctx: RuleContext = { source: source(), baseUrl: 'https://books.example/', signal: AbortSignal.timeout(5000), variables: {}, request: async () => '' };
  expect(await ruleElements('<p>正文</p>', '<js>result</js>\np', ctx)).toHaveLength(1);
  expect(await runBookScript('java.encodeURI("中文", "gbk")', '', ctx)).toBe('%D6%D0%CE%C4');
  expect(await runBookScript('typeof process+":"+typeof require', '', ctx)).toBe('undefined:undefined');
  const error = new BookVerificationRequired({ id: 'test', sourceId: 'test', sourceName: 'test', image: 'data:image/png;base64,', expiresAt: Date.now() + 1000 });
  ctx.request = async () => { throw error; };
  await expect(runBookScript('try{java.ajax("https://books.example/")}catch(e){}; "ignored"', '', ctx)).rejects.toBe(error);
});
