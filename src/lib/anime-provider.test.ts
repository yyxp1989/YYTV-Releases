import { beforeEach, describe, expect, it, vi } from 'vitest';
import { detailAnimeSource, parseTwoKDetail, readTwoKPlayer, resolveAnimeEpisode, searchAnimeSource } from './anime-provider';
import { fetchUpstream } from './fetch-utils';
const cache = new Map();
vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn(), getCache: (key: string) => cache.get(key), setCache: (key: string, value: unknown) => cache.set(key, value) }));
vi.mock('./ssrf', () => ({ checkUpstreamAllowed: vi.fn(async () => ({ ok: true })) }));
const xifan = { key: 'x', name: '稀饭动漫 Next', url: 'https://api.xifanacg.com', scope: 'anime' as const };
const twoK = { key: 'k', name: '2k动漫', url: 'https://www.2kdm.com', scope: 'anime' as const };
const json = (body: unknown) => new Response(JSON.stringify(body));
beforeEach(() => { cache.clear(); vi.clearAllMocks(); });
describe('anime source adapters', () => {
  it('keeps films/seasons as distinct source IDs and requests the site API with runtime public configuration', async () => {
    vi.mocked(fetchUpstream).mockImplementation(async url => {
      if (url.includes('css1.json')) return json({ mediaSources: [{ id: 'xifan-dongman-next', arguments: { searchConfig: { headers: 'apikey: sb_publishable_fixture_public_key' } } }] });
      return json([{ id: 26, title: '测试动漫', release_year: 2023, total_episodes: 28 }, { id: 27, title: '测试动漫 第二季', release_year: 2026 }]);
    });
    const result = await searchAnimeSource(xifan, '测试动漫');
    expect(result.map(item => [item.vodId, item.name, item.year])).toEqual([['26', '测试动漫', '2023'], ['27', '测试动漫 第二季', '2026']]);
    expect(fetchUpstream).toHaveBeenCalledWith(expect.stringContaining('search_animes'), expect.objectContaining({ method: 'POST', body: expect.stringContaining('测试动漫') }));
  });
  it('loads a directory without issuing playback tokens for every episode, preserves PV and authoritative totals', async () => {
    vi.mocked(fetchUpstream).mockResolvedValue(json({ anime: { title: '测试动漫', total_episodes: 12, is_finished: false, release_year: 2026 }, sources: [{ name: '主线', episodes: [{ id: 101, kind: 'main', title: '第一话', episode_number: 1 }, { id: 102, kind: 'pv', title: '预告' }] }] }));
    const detail = await detailAnimeSource(xifan, '26');
    expect(detail.episodes).toEqual(['https://next.xifanacg.com/anime/26/play/101', 'https://next.xifanacg.com/anime/26/play/102']);
    expect(detail.episodeLabels).toEqual(['第1集', 'PV / 预告 · 预告']); expect(detail.videoInfo.totalEpisodes).toBe(12); expect(detail.videoInfo.isEnd).toBe(false);
    expect(vi.mocked(fetchUpstream).mock.calls.some(([url]) => url.includes('issue-web-playback'))).toBe(false);
  });
  it('parses only the chosen 2k title/channel and never invents total episodes from the available directory', () => {
    const detail = parseTwoKDetail('<div class="module-info-heading"><h1>测试动漫</h1></div><div class="module-info-tag">2026 日本</div><div id="y-playList"><div class="module-tab-item">APP专线</div><div class="module-tab-item">网页专线</div></div><div class="module-play-list-content"><a href="/vodplay/23-1-1.html">第01集</a></div><div class="module-play-list-content"><a href="/vodplay/23-2-1.html">第01集</a><a href="/vodplay/24-2-1.html">其他季</a><a href="/vodplay/23-2-1.html">重复</a><a href="https://evil.test">错误</a></div><div class="module-info-item">备注：更新至第01集</div>', twoK, '23');
    expect(detail.episodes).toEqual(['https://www.2kdm.com/vodplay/23-2-1.html']); expect(detail.videoInfo.totalEpisodes).toBeUndefined(); expect(detail.videoInfo.isEnd).toBe(false);
  });
  it('parses player JSON as data and rejects executable JavaScript', () => {
    expect(readTwoKPlayer('<script>var player_aaaa={"id":"2","url":"https://cdn.example/a.mp4"}</script>').id).toBe('2');
    expect(() => readTwoKPlayer('<script>var player_aaaa=(()=>{throw new Error("executed")})()</script>')).toThrow();
  });
  it('resolves a short-lived 2k URL through bounded same-origin parser pages without running website scripts', async () => {
    vi.mocked(fetchUpstream).mockImplementation(async url => url.includes('/vodplay/') ? new Response('<script>var player_aaaa={"id":"23","encrypt":3,"from":"m2","url":"encoded"}</script>') : url.includes('index.php') ? new Response('<script>window.location.href="/addons/dp/player/dp.php?url=encoded"</script>') : new Response('<script>var config={"url":"https://cdn.example/episode.mp4?expires=123"}</script>'));
    expect(await resolveAnimeEpisode('https://www.2kdm.com/vodplay/23-2-1.html')).toBe('https://cdn.example/episode.mp4?expires=123');
    expect(fetchUpstream).toHaveBeenCalledTimes(3);
  });
  it('rejects parser redirects to other origins and rejects arbitrary resolver URLs before requesting them', async () => {
    await expect(resolveAnimeEpisode('https://127.0.0.1/private')).rejects.toThrow(); expect(fetchUpstream).not.toHaveBeenCalled();
    vi.mocked(fetchUpstream).mockImplementation(async url => url.includes('/vodplay/') ? new Response('<script>var player_aaaa={"id":"23","encrypt":3,"from":"m2","url":"encoded"}</script>') : new Response('<script>window.location.href="https://evil.example/exfiltrate"</script>'));
    await expect(resolveAnimeEpisode('https://www.2kdm.com/vodplay/23-2-1.html')).rejects.toThrow('跳转无效');
  });
});
