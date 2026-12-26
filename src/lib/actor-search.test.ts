import { beforeEach, describe, expect, it, vi } from 'vitest';
const upstream = vi.hoisted(() => ({ resolve: vi.fn(), credits: vi.fn(), json: vi.fn() }));
vi.mock('./actor-directory', () => ({ resolveActor: upstream.resolve, actorCredits: upstream.credits, actorJson: upstream.json }));
import { ActorSearchExpired, actorSourceConfigs, beginActorSearch, nextActorPage } from './actor-search';
import { actorPageItems } from './actor-search-model';
const actor = { id: '1', name: '朱一龙' };
const source = { key: 'bf', name: '测试源', url: 'https://cms.example/api', preferred: true };
const signal = () => new AbortController().signal;
const row = (page: number) => ({ vod_id: page, vod_name: `作品${page}`, vod_actor: '朱一龙', type_name: '剧情片', vod_year: '2022' });
beforeEach(() => {
  vi.clearAllMocks(); upstream.resolve.mockResolvedValue({ value: actor, stale: false });
  upstream.credits.mockResolvedValue({ value: { works: [], total: 0 }, stale: false });
  upstream.json.mockImplementation(async (url: string) => { const page = Number(new URL(url).searchParams.get('pg')); return { pagecount: 7, list: [row(page)] }; });
});
describe('bounded actor search sessions', () => {
  it('loads past the old five-page cutoff, preserves each page and safely replays retries', async () => {
    const pages = [await beginActorSearch('朱一龙', [source], 'owner', signal())];
    const second = await nextActorPage(pages[0].nextCursor!, 'owner', signal());
    expect(await nextActorPage(pages[0].nextCursor!, 'owner', signal())).toEqual(second); pages.push(second);
    while (pages.at(-1)!.nextCursor) pages.push(await nextActorPage(pages.at(-1)!.nextCursor!, 'owner', signal()));
    expect(upstream.json).toHaveBeenCalledTimes(7);
    expect(actorPageItems(pages)).toHaveLength(7);
    expect(actorPageItems(pages).at(-1)?.title).toBe('作品7');
  });
  it('searches backups even when preferred has results, excludes anime and adult sources', async () => {
    const sources = [source, { ...source, key: 'backup', url: 'https://backup.example/api', preferred: false }, { ...source, name: '樱花动漫', url: 'https://anime.example' }, { ...source, url: 'https://adult.example', isAdult: true }];
    await beginActorSearch('朱一龙', sources, 'owner', signal());
    expect(upstream.json).toHaveBeenCalledTimes(2);
    expect(upstream.json.mock.calls.some(([url]) => String(url).includes('backup.example'))).toBe(true);
  });
  it('stops repeated pages instead of scrolling forever', async () => {
    upstream.json.mockResolvedValue({ pagecount: 50, list: [row(1)] });
    const first = await beginActorSearch('朱一龙', [source], 'owner', signal());
    const last = await nextActorPage(first.nextCursor!, 'owner', signal());
    expect(last.nextCursor).toBeUndefined(); expect(last.warnings.join()).toContain('重复');
  });
  it('retains directory works when sources fail, retries failed pages once and then explains partial results', async () => {
    upstream.json.mockRejectedValue(new Error('offline'));
    upstream.credits.mockResolvedValue({ value: { total: 1, works: [{ roles: ['演员'], work: { id: '2', title: '人生大事', year: '2022', type: 'movie' } }] }, stale: false });
    const first = await beginActorSearch('朱一龙', [source], 'owner', signal());
    expect(first.items[0].title).toBe('人生大事');
    const last = await nextActorPage(first.nextCursor!, 'owner', signal());
    expect(last.nextCursor).toBeUndefined(); expect(last.warnings.join()).toContain('暂未查询完整');
    expect(actorPageItems([first, last])).toHaveLength(1);
  });
  it('does not skip source pages after a cancelled request', async () => {
    const first = await beginActorSearch('朱一龙', [source], 'owner', signal());
    const cancelled = new AbortController(); cancelled.abort();
    await expect(nextActorPage(first.nextCursor!, 'owner', cancelled.signal)).rejects.toThrow();
    const retry = await nextActorPage(first.nextCursor!, 'owner', signal());
    expect(retry.items[0].title).toBe('作品2');
  });
  it('rejects another authenticated owner and expired/forged cursors', async () => {
    const first = await beginActorSearch('朱一龙', [source], 'owner', signal());
    await expect(nextActorPage(first.nextCursor!, 'different-owner', signal())).rejects.toBeInstanceOf(ActorSearchExpired);
    await expect(nextActorPage('http://127.0.0.1', 'owner', signal())).rejects.toBeInstanceOf(ActorSearchExpired);
  });
  it('falls back to title search when the query is not a verified person, without source fanout', async () => {
    upstream.resolve.mockResolvedValue({ value: null });
    expect(await beginActorSearch('人生大事', [source], 'owner', signal())).toEqual({ person: null, items: [], warnings: [] });
    expect(upstream.json).not.toHaveBeenCalled();
  });
  it('bounds input and copies only known source fields', () => {
    expect(() => actorSourceConfigs(Array(101).fill(source))).toThrow();
    expect(() => actorSourceConfigs([{ ...source, url: 123 }])).toThrow();
    expect(actorSourceConfigs([{ ...source, anything: 'ignored' }])[0]).not.toHaveProperty('anything');
  });
});
