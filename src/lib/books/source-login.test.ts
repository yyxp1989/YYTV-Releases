import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bookLoginUrl } from './source-login';
import { BookSession, bookLoginStatus, browserSessionCookies, replaceBrowserSession, withBookSession } from './verification-session';
import { parseBookSources } from './sources';
const source = parseBookSources('{"bookSourceName":"登录测试源","bookSourceUrl":"https://books.example/","ruleSearch":{}}').sources[0];
let directory: string;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-book-login-')); });
afterEach(async () => { vi.useRealTimers(); await fs.rm(directory, { recursive: true, force: true }); });
const cookie = (patch = {}) => ({ name: 'sid', value: 'private-test-value', domain: 'books.example', path: '/', secure: true, httpOnly: true, session: false, expirationDate: Date.now() / 1000 + 3600, sameSite: 'lax', ...patch });
it('uses only literal same-origin login pages, never scripts or cross-origin forms', () => {
  for (const raw of ['https://books.example/login', '/login']) expect(bookLoginUrl({ ...source, loginUrl: raw })).toBe('https://books.example/login');
  for (const raw of ['@js:danger()', '<js>danger()</js>', 'java.login()', '{"url":"/login"}', 'https://another.example/login', 'javascript:alert(1)', 'https://name:password@books.example/login']) expect(bookLoginUrl({ ...source, loginUrl: raw })).toBe('https://books.example/');
});
it('isolates imported browser cookies by origin, path, domain, expiry and secure transport', () => {
  const session = new BookSession('key', source.bookSourceUrl.replace(/\/$/, ''), directory);
  replaceBrowserSession(session, [cookie({ path: '/read' }), cookie({ name: 'foreign', domain: 'other.example' }), cookie({ name: 'expired', expirationDate: 1 }), cookie({ name: 'parent', domain: '.example' })]);
  expect(session.header('https://books.example/read/1')).toBe('sid=private-test-value'); expect(session.header('https://books.example/reader')).toBe('');
  expect(session.header('https://other.example/read')).toBe(''); expect(session.header('http://books.example/read')).toBe('');
  expect(browserSessionCookies(session)[0]).toMatchObject({ httpOnly: true, sameSite: 'lax' });
  expect(bookLoginStatus(session)).toMatchObject({ hasSession: true }); expect(JSON.stringify(bookLoginStatus(session))).not.toContain('private-test-value');
  for (const value of [[cookie({ value: 'injected\r\nvalue' })], [cookie({ name: 'invalid cookie' })], Array(65).fill(cookie())]) expect(() => replaceBrowserSession(session, value)).toThrow();
});
it('persists encrypted login state across restart; clear removes it without changing source configuration', async () => {
  const session = new BookSession('f'.repeat(64), 'https://books.example', directory);
  await withBookSession(session, AbortSignal.timeout(1000), async () => replaceBrowserSession(session, [cookie()]));
  const file = path.join(directory, session.key + '.json'), disk = await fs.readFile(file, 'utf8'); expect(disk).not.toContain('private-test-value');
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  const fresh = new BookSession(session.key, session.origin, directory);
  await withBookSession(fresh, AbortSignal.timeout(1000), async () => { expect(fresh.header(session.origin + '/')).toContain('sid=private-test-value'); expect(fresh.headers(session.origin + '/', new Headers({ Cookie: 'sid=stale; preference=keep' })).get('cookie')).toBe('sid=private-test-value; preference=keep'); });
  await withBookSession(fresh, AbortSignal.timeout(1000), async () => replaceBrowserSession(fresh, []));
  await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' }); expect(source).not.toHaveProperty('cookie');
});
it('preserves the upstream lifetime beyond twelve hours and expires only at its declared deadline', () => {
  vi.useFakeTimers(); const session = new BookSession('key', 'https://books.example', directory), deadline = Date.now() + 365 * 86400000;
  replaceBrowserSession(session, [cookie({ expirationDate: deadline / 1000 })]);
  expect(bookLoginStatus(session).expiresAt).toBe(deadline);
  vi.setSystemTime(Date.now() + 13 * 3600000); expect(bookLoginStatus(session).hasSession).toBe(true);
  vi.setSystemTime(deadline + 1); expect(bookLoginStatus(session)).toEqual({ hasSession: false });
});
it('retains cookies without an upstream deadline across time and restart, without inventing a browser expiry', async () => {
  vi.useFakeTimers(); const session = new BookSession('e'.repeat(64), 'https://books.example', directory);
  await withBookSession(session, AbortSignal.timeout(1000), async () => replaceBrowserSession(session, [cookie({ session: true, expirationDate: undefined })]));
  expect(session.cookies[0].expires).toBeNull(); expect(bookLoginStatus(session)).toEqual({ hasSession: true });
  expect(browserSessionCookies(session)[0]).toMatchObject({ session: true }); expect(browserSessionCookies(session)[0]).not.toHaveProperty('expirationDate');
  vi.setSystemTime(Date.now() + 2 * 365 * 86400000);
  const restored = new BookSession(session.key, session.origin, directory);
  await withBookSession(restored, AbortSignal.timeout(1000), async () => { expect(restored.header(session.origin + '/')).toContain('sid=private-test-value'); });
  expect(bookLoginStatus(restored)).toEqual({ hasSession: true });
});
it('honors upstream Max-Age precedence and deletion while keeping unspecified cookies indefinitely', async () => {
  vi.useFakeTimers(); const session = new BookSession('d'.repeat(64), 'https://books.example', directory), now = Date.now();
  session.capture(session.origin + '/', new Response('', { headers: { 'Set-Cookie': 'sid=fixture; Path=/; HttpOnly' } }));
  expect(session.cookies[0].expires).toBeNull();
  session.capture(session.origin + '/', new Response('', { headers: { 'Set-Cookie': 'long=fixture; Path=/; Max-Age=2592000' } }));
  expect(session.cookies.find(c => c.name === 'long')?.expires).toBe(now + 30 * 86400000);
  expect(bookLoginStatus(session)).toEqual({ hasSession: true });
  session.capture(session.origin + '/', new Response('', { headers: { 'Set-Cookie': 'sid=; Path=/; Max-Age=0; Expires=Wed, 01 Jan 2042 00:00:00 GMT' } }));
  expect(session.header(session.origin + '/')).not.toContain('sid=');
  session.capture(session.origin + '/', new Response('', { headers: { 'Set-Cookie': 'short=fixture; Path=/; Max-Age=10; Expires=Wed, 01 Jan 2042 00:00:00 GMT' } }));
  vi.setSystemTime(now + 11000); expect(session.header(session.origin + '/')).toBe('long=fixture');
  await withBookSession(session, AbortSignal.timeout(1000), async () => {});
});
