import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchUpstream } from './fetch-utils';
import { hasNativeSiteLoginAccess } from './native-site-login';
import { JAVDB_ORIGIN, JavDbLoginRequiredError, javDbCacheKey, manageJavDbSession, withJavDbRequest } from './javdb-session';

vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn() }));

const signal = () => new AbortController().signal;
const cookie = (value: string, expirationDate = Date.now() / 1000 + 3600) => ({
  name: '_jdb_session', value, path: '/', domain: 'javdb.com',
  secure: true, httpOnly: true, expirationDate, sameSite: 'no_restriction',
});
const profile = JAVDB_ORIGIN + '/users/profile';
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-javdb-session-'));
  vi.stubEnv('LIBRETV_METADATA_DIR', root);
  vi.resetAllMocks();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

it('validates a browser session before saving; only the native path can use it', async () => {
  vi.mocked(fetchUpstream).mockImplementation(async (url, options) => {
    expect(url).toBe(profile);
    expect(options?.headersForUrl?.(url, new Headers()).get('cookie')).toBe('_jdb_session=fixture-only');
    return new Response('<main>Account settings</main>', { headers: { 'Content-Type': 'text/html' } });
  });
  const accepted = await manageJavDbSession('replace', [cookie('fixture-only')], signal());
  expect(accepted).toMatchObject({ hasSession: true });
  expect(JSON.stringify(accepted)).not.toContain('fixture-only');
  expect(await withJavDbRequest(false, signal(), async session => session)).toBeUndefined();
  const native = await withJavDbRequest(true, signal(), async session => ({
    main: session?.header(profile), other: session?.header('https://example.test/'),
  }));
  expect(native).toEqual({ main: '_jdb_session=fixture-only', other: '' });
  const folder = path.join(root, 'catalog', 'website-sessions');
  const files = await fs.readdir(folder);
  const encrypted = path.join(folder, files.find(name => name.endsWith('.json'))!);
  expect(await fs.readFile(encrypted, 'utf8')).not.toContain('fixture-only');
  expect((await fs.stat(encrypted)).mode & 0o777).toBe(0o600);
  const previous = await fs.readFile(encrypted);
  await manageJavDbSession('status', undefined, signal());
  await withJavDbRequest(true, signal(), async session => session?.header(profile));
  expect(await fs.readFile(encrypted)).toEqual(previous);
});

it('keeps official Cookie renewals, classifies an expired login and rotates its cache revision', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response('<main>Account settings</main>',
    { headers: { 'Content-Type': 'text/html' } }));
  await manageJavDbSession('replace', [cookie('original-fixture')], signal());
  const before = javDbCacheKey(true);
  await withJavDbRequest(true, signal(), async session => {
    session?.capture(profile, new Response('', { headers: { 'Set-Cookie': '_jdb_session=rotated-fixture; Path=/; Secure; HttpOnly; Max-Age=7200' } }));
  });
  expect(await withJavDbRequest(true, signal(), async session => session?.header(profile))).toBe('_jdb_session=rotated-fixture');
  await expect(withJavDbRequest(true, signal(), async () => { throw new JavDbLoginRequiredError(); })).rejects.toBeInstanceOf(JavDbLoginRequiredError);
  expect(await manageJavDbSession('status', undefined, signal())).toEqual({ hasSession: false });
  expect(javDbCacheKey(true)).not.toBe(before);
  expect(javDbCacheKey(false)).toBe('public');
});

it('rejects an anonymous login-form response even if it carries a session Cookie', async () => {
  vi.mocked(fetchUpstream).mockResolvedValue(new Response('<form action="/auth/signin"><input name="_rucaptcha"></form>',
    { headers: { 'Content-Type': 'text/html' } }));
  expect(await manageJavDbSession('replace', [cookie('anonymous-fixture')], signal())).toEqual({ hasSession: false });
  expect(await manageJavDbSession('status', undefined, signal())).toEqual({ hasSession: false });
});

it('allows only the per-process native bridge header', () => {
  vi.stubEnv('LIBRETV_BOOK_LOGIN_TOKEN', 'a'.repeat(64));
  const request = (header = '') => new Request('http://localhost/api/books/login', { headers: { 'x-yytv-book-login': header } });
  expect(hasNativeSiteLoginAccess(request())).toBe(false);
  expect(hasNativeSiteLoginAccess(request('b'.repeat(64)))).toBe(false);
  expect(hasNativeSiteLoginAccess(request('a'.repeat(64)))).toBe(true);
});
