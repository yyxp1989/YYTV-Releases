import { afterEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { probeBookSource } from '@/lib/books/probe';
import { pendingBookChallenge } from '@/lib/books/verification';
import { parseBookSources } from '@/lib/books/sources';
import { sourceFingerprint } from '@/lib/books/source-health';
vi.mock('@/lib/api-guard', () => ({ guardRequest: (req: Request) => req.headers.get('x-test-auth') === 'yes' ? null : new Response('Unauthorized', { status: 401 }) }));
vi.mock('@/lib/books/verification-session', () => ({ bookSession: vi.fn(() => ({})), withBookSession: vi.fn(async (_session, _signal, fn) => fn()) }));
vi.mock('@/lib/books/verification', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/books/verification')>(), pendingBookChallenge: vi.fn() }));
vi.mock('@/lib/books/probe', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/books/probe')>(), probeBookSource: vi.fn() }));
const source = parseBookSources(JSON.stringify({ bookSourceName: '图片测活', bookSourceUrl: 'https://example.com/', ruleSearch: { bookList: '.book' } })).sources[0];
const request = (auth = true) => new Request('http://localhost/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { 'x-test-auth': 'yes' } : {}) }, body: JSON.stringify({ source, action: 'probe' }) });
afterEach(() => { vi.clearAllMocks(); vi.mocked(pendingBookChallenge).mockReset(); vi.mocked(probeBookSource).mockReset(); });
it('requires authorization before reading a pending challenge', async () => {
  expect((await POST(request(false))).status).toBe(401); expect(pendingBookChallenge).not.toHaveBeenCalled();
});
it('repeated probes return fresh structured pending health instead of 409 or a network failure', async () => {
  const challenge = { id: 'a'.repeat(48), sourceId: source.id, sourceName: source.bookSourceName, image: 'data:image/png;base64,', expiresAt: Date.now() + 120000 };
  vi.mocked(pendingBookChallenge).mockReturnValue(challenge);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await POST(request()); expect(response.status).toBe(200);
    const data = await response.json(); expect(data.result).toMatchObject({ sourceId: source.id, fingerprint: sourceFingerprint(source), status: 'access', verification: { expiresAt: challenge.expiresAt } });
    expect(data.result.steps[0].code).toBe('verification'); expect(data.challenge.id).toBe(challenge.id); expect(JSON.stringify(data.result)).not.toContain('base64');
  }
  expect(probeBookSource).not.toHaveBeenCalled();
});
it('a successful reprobe returns normal health without reviving the old waiting state', async () => {
  vi.mocked(pendingBookChallenge).mockReturnValue(undefined);
  vi.mocked(probeBookSource).mockResolvedValue({ sourceId: source.id, fingerprint: sourceFingerprint(source), status: 'ready', checkedAt: Date.now(), ms: 1, steps: [{ stage: 'content', status: 'ok', ms: 1, message: '正文可读' }] });
  const response = await POST(request()); expect(response.status).toBe(200);
  const data = await response.json(); expect(data.result.status).toBe('ready'); expect(data.result.verification).toBeUndefined(); expect(data.challenge).toBeUndefined(); expect(probeBookSource).toHaveBeenCalledTimes(1);
});
it('comic image transport returns protected binary responses and rejects content type mismatches', async () => {
  const { BookEngine } = await import('@/lib/books/engine');
  const comic = parseBookSources(JSON.stringify({ ...source, bookSourceType: 2 })).sources[0];
  // Stub only the transport so the real imageResponse still sets the response headers.
  const transport = BookEngine.prototype as unknown as { imageUpstream: () => Promise<{ res: Response; validated: boolean }> };
  const image = vi.spyOn(transport, 'imageUpstream').mockResolvedValue({
    res: new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } }), validated: true,
  });
  const body = { source: comic, action: 'image', book: { id: 'fixture', name: '原创漫画', author: '林川', sourceId: comic.id, bookUrl: 'https://example.com/comic', contentType: 'comic' }, chapter: { title: '第一话', url: 'https://example.com/chapter/1' }, image: { url: 'https://example.com/image.png', referer: 'https://example.com/chapter/1' } };
  const req = (data: unknown, authorized = true) => new Request('http://localhost/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorized ? { 'x-test-auth': 'yes' } : {}) }, body: JSON.stringify(data) });
  try {
    expect((await POST(req(body, false))).status).toBe(401); expect(image).not.toHaveBeenCalled();
    const response = await POST(req(body)); expect(response.status).toBe(200); expect(response.headers.get('content-type')).toBe('image/png'); expect(response.headers.get('cache-control')).toBe('no-store'); expect(response.headers.get('x-content-type-options')).toBe('nosniff'); expect((await response.arrayBuffer()).byteLength).toBe(4);
    expect((await POST(req({ ...body, book: { ...body.book, contentType: undefined } }))).status).toBe(400);
    expect(image).toHaveBeenCalledOnce();
  } finally { image.mockRestore(); }
});
