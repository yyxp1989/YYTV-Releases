import { afterEach, beforeAll, expect, it, vi } from 'vitest';
const service = vi.hoisted(() => ({ begin: vi.fn(), next: vi.fn() }));
vi.mock('@/lib/actor-search', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/actor-search')>(), beginActorSearch: service.begin, nextActorPage: service.next }));
import { POST } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';
import { ActorSearchExpired } from '@/lib/actor-search';
beforeAll(() => { process.env.PASSWORD = 'actor-route-test'; });
afterEach(() => { vi.clearAllMocks(); });
const request = (body: unknown, token = signSession().token) => new Request('https://local.test/api/search/actor', {
  method: 'POST', headers: { 'Content-Type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` }, body: JSON.stringify(body),
});
it('requires authentication for both initial search and opaque pagination', async () => {
  expect((await POST(request({ wd: '朱一龙', sources: [] }, 'invalid'))).status).toBe(401);
  expect((await POST(request({ cursor: 'abc' }, 'invalid'))).status).toBe(401);
  expect(service.begin).not.toHaveBeenCalled(); expect(service.next).not.toHaveBeenCalled();
});
it.each([null, { wd: '' }, { wd: 'x'.repeat(101), sources: [] }, { wd: '演员', sources: [{ url: 1 }] }, { cursor: 3 }, { cursor: 'x'.repeat(50) }])('rejects malformed parameters: %j', async body => {
  expect((await POST(request(body))).status).toBe(400);
  expect(service.begin).not.toHaveBeenCalled(); expect(service.next).not.toHaveBeenCalled();
});
it('returns a verified actor page and uses the same private owner hash on subsequent requests', async () => {
  const token = signSession().token, page = { person: { id: '1', name: '演员' }, items: [], warnings: [], nextCursor: '1'.repeat(32) + '.1' };
  service.begin.mockResolvedValue(page); service.next.mockResolvedValue(page);
  expect(await (await POST(request({ wd: '演员', sources: [] }, token))).json()).toEqual(page);
  expect(await (await POST(request({ cursor: page.nextCursor }, token))).json()).toEqual(page);
  expect(service.begin.mock.calls[0][2]).toBe(service.next.mock.calls[0][1]);
  expect(service.begin.mock.calls[0][2]).not.toBe(token);
});
it('reports an expired cursor separately from a failed lookup, without exposing upstream details', async () => {
  service.next.mockRejectedValue(new ActorSearchExpired('搜索已过期，请重新加载'));
  expect((await POST(request({ cursor: '0'.repeat(32) + '.1' }))).status).toBe(410);
  service.begin.mockRejectedValue(new Error('private internal failure'));
  const response = await POST(request({ wd: '演员', sources: [] }));
  expect(response.status).toBe(502); expect(await response.text()).not.toContain('private internal');
});
