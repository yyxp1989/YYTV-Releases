import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/lib/api-guard', () => ({ guardRequest: vi.fn() }));
vi.mock('@/lib/ssrf', () => ({ checkUpstreamAllowed: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/books/verification-session', () => ({ bookSession: vi.fn(() => ({ origin: 'https://books.example' })), withBookSession: vi.fn(async (_session, _signal, action) => action()), browserSessionCookies: vi.fn(() => [{ name: 'sid', value: 'native-only' }]), replaceBrowserSession: vi.fn(), bookLoginStatus: vi.fn(() => ({ hasSession: true, expiresAt: 10 })) }));
vi.mock('@/lib/books/verification', () => ({ pendingBookChallenge: vi.fn(), cancelBookChallenge: vi.fn() }));
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { browserSessionCookies, replaceBrowserSession } from '@/lib/books/verification-session';
import { pendingBookChallenge, cancelBookChallenge } from '@/lib/books/verification';
import { POST } from './route';
const source = { bookSourceName: '测试书源', bookSourceUrl: 'https://books.example/', ruleSearch: {}, loginUrl: '/login' }, token = 'a'.repeat(64);
const request = (action: string, auth = token, patch = {}) => new Request('http://127.0.0.1/api/books/login', { method: 'POST', headers: { 'x-yytv-book-login': auth }, body: JSON.stringify({ action, source, ...patch }) });
beforeEach(() => { vi.stubEnv('LIBRETV_BOOK_LOGIN_TOKEN', token); vi.clearAllMocks(); vi.mocked(guardRequest).mockReturnValue(null); vi.mocked(pendingBookChallenge).mockReturnValue(undefined); });
it('requires app authentication and a host-only secret before touching any cookie', async () => {
  for (const auth of ['', 'b'.repeat(64), 'é'.repeat(64)]) expect((await POST(request('read', auth))).status).toBe(403);
  vi.mocked(guardRequest).mockReturnValue(new Response(null, { status: 401 }) as never); expect((await POST(request('read'))).status).toBe(401); expect(browserSessionCookies).not.toHaveBeenCalled(); expect(replaceBrowserSession).not.toHaveBeenCalled();
});
it('returns cookie values only on the native read operation and status is redacted', async () => {
  const status = await POST(request('status')); expect(await status.json()).toEqual({ hasSession: true, expiresAt: 10 }); expect(browserSessionCookies).not.toHaveBeenCalled(); expect(checkUpstreamAllowed).not.toHaveBeenCalled();
  const read = await POST(request('read')); expect(await read.json()).toMatchObject({ loginUrl: 'https://books.example/login', cookies: [{ value: 'native-only' }] }); expect(checkUpstreamAllowed).toHaveBeenCalled(); expect(read.headers.get('Cache-Control')).toBe('no-store');
});
it('clears stale captcha state after a native session update without enabling or changing the source', async () => {
  vi.mocked(pendingBookChallenge).mockReturnValue({ id: 'challenge' } as never);
  await POST(request('replace', token, { cookies: [] })); expect(replaceBrowserSession).toHaveBeenCalledWith(expect.anything(), []); expect(cancelBookChallenge).toHaveBeenCalledWith('challenge');
  expect((await POST(request('invalid'))).status).toBe(400);
  expect((await POST(request('read', token, { source: {} }))).status).toBe(400);
});
