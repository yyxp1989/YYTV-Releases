import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './client-api';
import { useAppStore } from './store';
import { DEFAULT_VOD_SOURCE_BINDINGS } from './vod-source-tags';
import { canResume, choosePlayback, comparePlayback, matchEpisode, savePlaybackContext, loadPlaybackContext } from './auto-playback';
import type { PlaybackProbe, SearchResultItem, VideoDetail } from './types';
vi.mock('./client-api', () => ({ api: { detail: vi.fn(), playbackProbe: vi.fn() } }));
const detail = (labels: string[], title = '测试影片'): VideoDetail => ({ episodes: labels.map((_, i) => `https://cdn.example/${i}.m3u8`), episodeLabels: labels, videoInfo: { title, sourceKey: 's', sourceName: 's' } });
const film = detail(['正片']);
const candidate = (id: string): SearchResultItem => ({ name: '测试影片', sourceKey: id, sourceName: id, vodId: id, sourceUrl: `https://${id}.example/api` });
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); useAppStore.setState({ qualityMap: {}, envSources: [], customAPIs: [], sourcePreferences: {}, selectedKeys: [], vodSourceBindings: DEFAULT_VOD_SOURCE_BINDINGS, vodSourceTags: { names: [], assignments: {} } }); });
it('stores distinct automatic-playback contexts on LAN HTTP without randomUUID', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key), get length() { return values.size; }, key: (index: number) => [...values.keys()][index] });
  const first = savePlaybackContext([candidate('a')]), second = savePlaybackContext([candidate('b')]);
  expect(first).not.toBe(second); expect(first).toMatch(/^[a-f0-9]{32}$/);
  expect(loadPlaybackContext(first)).toEqual([candidate('a')]); expect(loadPlaybackContext(second)).toEqual([candidate('b')]);
});
describe('automatic episode and quality policy', () => {
  it('matches labeled episode number even when array order differs', () => {
    expect(matchEpisode({ index: 1, label: '第02集', count: 2 }, detail(['预告', '第01集', '第02集']))).toBe(2);
    expect(matchEpisode({ index: 17, label: '第十八集', count: 30 }, detail(['第17集', '第18集']))).toBe(1);
    expect(matchEpisode({ index: 1, label: '第02集', count: 2 }, detail(['第01集']))).toBeUndefined();
    expect(matchEpisode({ index: 1, label: '第02集', count: 2 }, detail(['第1-20集']))).toBeUndefined();
  });
  it('never silently falls back to episode zero and separates upper/lower segments', () => {
    expect(matchEpisode({ index: 17, count: 30 }, detail(['第01集']))).toBeUndefined();
    expect(matchEpisode({ index: 0, label: '第01集上', count: 2 }, detail(['第01集下', '第01集上']))).toBe(1);
    expect(matchEpisode({ index: 0, count: 1 }, detail(['预告片']))).toBeUndefined();
    expect(matchEpisode({ index: 0, label: 'HD', count: 1 }, detail(['正片']))).toBe(0);
  });
  it('matches a unique named feature when its directory also contains previews', () => {
    expect(matchEpisode({ index: 1, label: '正片', count: 2 }, detail(['预告', '正片']))).toBe(1);
    expect(matchEpisode({ index: 1, label: '正片', count: 2 }, detail(['正片', 'PV']))).toBe(0);
    expect(matchEpisode({ index: 1, label: '正片', count: 2 }, detail(['PV', 'HD']))).toBeUndefined();
    expect(matchEpisode({ index: 1, label: '正片', count: 2 }, detail(['预告']))).toBeUndefined();
  });
  it('matches a named episode exactly and rejects ambiguous or different labels', () => {
    expect(matchEpisode({ index: 1, label: '特别篇·归来', count: 2 }, detail(['特别篇·归来', '特别篇·出发']))).toBe(0);
    expect(matchEpisode({ index: 1, label: '特别篇·归来', count: 2 }, detail(['特别篇·归来', '特别篇·归来']))).toBeUndefined();
    expect(matchEpisode({ index: 1, label: '特别篇·归来', count: 2 }, detail(['特别篇·出发', '特别篇·终章']))).toBeUndefined();
  });
  it('prefers sustainable HD over a bandwidth-starved 4K source, then resolution and actual speed', () => {
    const p: PlaybackProbe = { playable: true, height: 1080, bandwidth: 5e6, kbps: 10000, latencyMs: 100 };
    expect(comparePlayback(p, { ...p, height: 2160, bandwidth: 20e6, kbps: 2000 })).toBeLessThan(0);
    expect(comparePlayback({ ...p, height: 2160, kbps: 50000 }, p)).toBeLessThan(0);
    expect(comparePlayback(p, { ...p, kbps: 8000 })).toBeLessThan(0);
  });
  it('only resumes compatible timelines and playable positions', () => {
    expect(canResume(1800, 1820, 900)).toBe(true);
    expect(canResume(1000, 1820, 900)).toBe(false);
    expect(canResume(undefined, 1820, 900)).toBe(false);
    expect(canResume(1800, 1820, 1799)).toBe(false);
  });
});
describe('bounded source chooser', () => {
  it('chooses a playable higher quality candidate, skipping failed sources', async () => {
    vi.mocked(api.detail).mockImplementation(async (id) => ({ ...film, episodes: [`https://cdn.example/${id}.m3u8`] }));
    vi.mocked(api.playbackProbe).mockImplementation(async (url) => url.includes('bad') ? { playable: false, error: '404' } : { playable: true, height: url.includes('hd') ? 1080 : 720, kbps: 10000 });
    const result = await choosePlayback([candidate('bad'), candidate('sd'), candidate('hd')], { index: 0, count: 1 }, { graceMs: 5 });
    expect(result.item.vodId).toBe('hd');
    expect(api.playbackProbe).toHaveBeenCalledTimes(3);
  });
  it('does not wait indefinitely for a hung candidate and excludes attempted sources', async () => {
    vi.mocked(api.detail).mockImplementation(async (id) => id === 'hung' ? new Promise(() => {}) : ({ ...film, episodes: [`https://cdn.example/${id}.m3u8`] }));
    vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true, height: 1080 });
    const result = await choosePlayback([candidate('excluded'), candidate('hung'), candidate('fast')], { index: 0, count: 1 }, { exclude: new Set(['excluded:excluded']), graceMs: 5, budgetMs: 100 });
    expect(result.item.vodId).toBe('fast');
    expect(api.detail).not.toHaveBeenCalledWith('excluded', expect.anything(), expect.anything());
  });
  it('does not probe another title or mismatched episode', async () => {
    vi.mocked(api.detail).mockResolvedValue(detail(['第01集'], '其他电影'));
    await expect(choosePlayback([candidate('wrong')], { index: 0, count: 1 })).rejects.toThrow();
    expect(api.playbackProbe).not.toHaveBeenCalled();
  });
  it('does not substitute a PV-only resource for a full feature', () => {
    expect(matchEpisode({ index: 0, label: '正片', count: 1 }, detail(['PV']))).toBeUndefined();
  });
  it('allows an explicitly selected preview but rejects a full feature for that target', () => {
    expect(matchEpisode({ index: 0, label: 'PV', count: 1 }, detail(['PV']))).toBe(0);
    expect(matchEpisode({ index: 0, label: 'PV', count: 1 }, detail(['正片']))).toBeUndefined();
  });
  it('user cancellation rejects rather than navigating later', async () => {
    vi.mocked(api.detail).mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const job = choosePlayback([candidate('cancel')], { index: 0, count: 1 }, { signal: controller.signal });
    controller.abort();
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  });
});
it('prefers the two default anime providers before a faster/higher-resolution general backup', async () => {
  const primary={...candidate('anime-primary'),sourceUrl:'https://api.xifanacg.com',name:'测试影片'},backup=candidate('general-backup');
  useAppStore.setState({ envSources: [{ key: primary.sourceKey, name: primary.sourceName, url: primary.sourceUrl, preferred: true }] });
  vi.mocked(api.detail).mockResolvedValue(film);
  vi.mocked(api.playbackProbe).mockResolvedValue({playable:true,height:1080,latencyMs:50});
  const result=await choosePlayback([backup,primary],{index:0,count:1},{kind:'anime',graceMs:0});
  expect(result.item.sourceKey).toBe(primary.sourceKey); expect(api.detail).toHaveBeenCalledTimes(1);
});
it('uses general anime backups only after the preferred providers fail', async () => {
  const primary={...candidate('anime-primary'),sourceUrl:'https://api.xifanacg.com'},backup=candidate('general-backup');
  useAppStore.setState({ envSources: [{ key: primary.sourceKey, name: primary.sourceName, url: primary.sourceUrl, preferred: true }],
    vodSourceTags: { names: [], assignments: { [backup.sourceUrl!]: 'anime' } } });
  vi.mocked(api.detail).mockImplementation(async(_id,source)=>{if(source.url.includes('xifan'))throw new Error('unavailable');return film;});
  vi.mocked(api.playbackProbe).mockResolvedValue({playable:true,height:1080,latencyMs:50});
  const result=await choosePlayback([primary,backup],{index:0,count:1},{kind:'anime',graceMs:0});
  expect(result.item.sourceKey).toBe(backup.sourceKey); expect(api.detail).toHaveBeenCalledTimes(2);
});
it.each(['movie', 'tv', 'anime'] as const)('selects a user-preferred general source for %s', async kind => {
  const preferred = candidate(`preferred-${kind}`), backup = candidate(`ordinary-${kind}`);
  useAppStore.setState({ customAPIs: [{ key: preferred.sourceKey, name: preferred.sourceName, url: preferred.sourceUrl! }],
    vodSourceTags: { names: [], assignments: { [preferred.sourceUrl!]: kind } } });
  useAppStore.getState().setSourcePreferred(preferred.sourceKey, true);
  vi.mocked(api.detail).mockResolvedValue(film);
  vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true, height: 1080 });
  expect((await choosePlayback([backup, preferred], { index: 0, count: 1 }, { kind, graceMs: 0 })).item).toEqual(preferred);
  expect(api.detail).toHaveBeenCalledTimes(1);
});
it('cancels a default anime preference and permits a different user-preferred source to take precedence', async () => {
  const old = { ...candidate('old-default'), sourceUrl: 'https://www.2kdm.com' }, chosen = candidate('chosen');
  useAppStore.setState({ envSources: [{ key: old.sourceKey, name: old.sourceName, url: old.sourceUrl, preferred: true }, { key: chosen.sourceKey, name: chosen.sourceName, url: chosen.sourceUrl! }],
    vodSourceTags: { names: [], assignments: { [chosen.sourceUrl!]: 'anime' } } });
  useAppStore.getState().setSourcePreferred(old.sourceKey, false);
  useAppStore.getState().setSourcePreferred(chosen.sourceKey, true);
  vi.mocked(api.detail).mockResolvedValue(film);
  vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true, height: 1080 });
  expect((await choosePlayback([old, chosen], { index: 0, count: 1 }, { kind: 'anime', graceMs: 0 })).item).toEqual(chosen);
  expect(api.detail).toHaveBeenCalledTimes(1);
});

it('skips an out-of-category preferred result when selecting playback', async () => {
  const movie = candidate('bound-movie'), tv = candidate('bound-tv');
  useAppStore.setState({
    customAPIs: [{ key: tv.sourceKey, name: tv.sourceName, url: tv.sourceUrl!, preferred: true }],
    vodSourceTags: { names: [], assignments: { [movie.sourceUrl!]: 'movie', [tv.sourceUrl!]: 'tv' } },
  });
  vi.mocked(api.detail).mockResolvedValue(film);
  vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true });
  expect((await choosePlayback([tv, movie], { index: 0, count: 1 }, { kind: 'movie', graceMs: 0 })).item).toEqual(movie);
  expect(vi.mocked(api.detail).mock.calls.map(([id]) => id)).toEqual([movie.vodId]);
});
