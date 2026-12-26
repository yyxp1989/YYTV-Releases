import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './client-api';
import { useAppStore } from './store';
import { DEFAULT_VOD_SOURCE_BINDINGS } from './vod-source-tags';
import { canResume, choosePlayback, comparePlayback, inspectPlaybackCandidate, matchEpisode, resumeEpisode, savePlaybackContext, loadPlaybackContext } from './auto-playback';
import type { PlaybackProbe, SearchResultItem, VideoDetail } from './types';
vi.mock('./client-api', async importOriginal => ({
  ...await importOriginal<typeof import('./client-api')>(),
  api: { detail: vi.fn(), playbackProbe: vi.fn(), search: vi.fn(), resolvePlayback: vi.fn(async (url: string) => url) },
}));
const detail = (labels: string[], title = '测试影片'): VideoDetail => ({ episodes: labels.map((_, i) => `https://cdn.example/${i}.m3u8`), episodeLabels: labels, videoInfo: { title, sourceKey: 's', sourceName: 's' } });
const film = detail(['正片']);
const candidate = (id: string): SearchResultItem => ({ name: '测试影片', sourceKey: id, sourceName: id, vodId: id, sourceUrl: `https://${id}.example/api` });
afterEach(() => { vi.clearAllMocks(); vi.mocked(api.search).mockReset(); vi.unstubAllGlobals(); useAppStore.setState({ qualityMap: {}, envSources: [], customAPIs: [], sourcePreferences: {}, selectedKeys: [], vodSourceBindings: DEFAULT_VOD_SOURCE_BINDINGS, vodSourceTags: { names: [], assignments: {} } }); });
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
  it.each(['tv', 'anime'] as const)('requires a unique episode match even for a partial %s directory', kind => {
    const target = { index: 0, label: '第12集', count: 1 };
    expect(matchEpisode(target, detail(['第01集']), kind)).toBeUndefined();
    expect(matchEpisode(target, detail(['正片']), kind)).toBeUndefined();
    expect(matchEpisode(target, { ...film, episodeLabels: undefined }, kind)).toBeUndefined();
    expect(matchEpisode(target, detail(['12']), kind)).toBe(0);
    expect(matchEpisode(target, detail(['12', '第12话']), kind)).toBeUndefined();
    expect(matchEpisode({ index: 0, count: 0 }, detail(['12']), kind)).toBeUndefined();
    expect(matchEpisode({ index: 0, count: 0 }, detail(['正片']), kind)).toBeUndefined();
    expect(matchEpisode({ index: 0, count: 0 }, detail(['第01集']), kind)).toBe(0);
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


it('probes an omitted 720p movie source after the preferred source and an already known backup both fail', async () => {
  const preferred = { ...candidate('preferred-kongqiang'), name: '空枪', year: '2026' };
  const failed = { ...candidate('known-kongqiang'), name: '空枪', year: '2026' };
  const gold = { ...candidate('gold-kongqiang'), name: '空枪', year: '2026', sourceName: '金鹰资源' };
  const off = candidate('disabled-kongqiang');
  const sources = [preferred, failed, gold, off].map(row => ({ key: row.sourceKey, name: row.sourceName, url: row.sourceUrl!,
    preferred: row === preferred }));
  useAppStore.setState({ customAPIs: sources, selectedKeys: sources.slice(0, 3).map(row => row.key),
    vodSourceTags: { names: [], assignments: Object.fromEntries(sources.map(row => [row.url, 'movie' as const])) } });
  vi.mocked(api.search).mockResolvedValue({ list: [preferred, failed, gold, { ...gold, vodId: 'remake', year: '2005' }], failures: [] });
  vi.mocked(api.detail).mockImplementation(async id => {
    const directory = detail(id === gold.vodId ? ['预告片', '正片'] : ['高清'], '空枪');
    return { ...directory, episodes: directory.episodes.map((_, i) => `https://cdn.example/${id}/${i}.m3u8`),
      videoInfo: { ...directory.videoInfo, year: '2026' } };
  });
  vi.mocked(api.playbackProbe).mockImplementation(async url => ({ playable: url.includes(gold.vodId), height: 720 }));
  const result = await choosePlayback([preferred, failed], { index: 0, label: '高清', count: 1 }, { kind: 'movie', graceMs: 0 });
  expect(result.item).toEqual(gold);
  expect(result.index).toBe(1);
  expect(result.probe.height).toBe(720);
  expect(vi.mocked(api.detail).mock.calls.map(([id]) => id)).toEqual([preferred.vodId, failed.vodId, gold.vodId]);
  expect(api.search).toHaveBeenCalledOnce();
  expect(vi.mocked(api.search).mock.calls[0][1].map(row => row.key)).toEqual([preferred.sourceKey, failed.sourceKey, gold.sourceKey]);
  expect(vi.mocked(api.search).mock.calls[0][3]).toMatchObject({ kind: 'movie', includeBackups: true });
});

it.each(['tv', 'anime'] as const)('discovers the same episode on an omitted %s backup, including in the manual picker', async kind => {
  const title = kind === 'tv' ? '测试剧集' : '测试动漫';
  const item = (key: string) => ({ ...candidate(`${kind}-${key}`), name: title, year: '2026' });
  const preferred = item('preferred'), failed = item('failed'), otherEpisode = item('other-episode');
  const backup = { ...item('backup'), ...(kind === 'anime' ? { sourceUrl: 'https://www.2kdm.com' } : {}) };
  const sources = [preferred, failed, otherEpisode, backup].map(row => ({
    key: row.sourceKey, name: row.sourceName, url: row.sourceUrl!, preferred: row === preferred,
  }));
  useAppStore.setState({
    customAPIs: sources, selectedKeys: sources.map(source => source.key),
    vodSourceTags: { names: [], assignments: Object.fromEntries(sources.map(source => [source.url, kind])) },
  });
  const media = `https://cdn.example/${kind}/episode-3.m3u8`;
  const episodeReference = kind === 'anime' ? 'https://www.2kdm.com/vodplay/32-1-3.html' : media;
  vi.mocked(api.search).mockResolvedValue({ list: [preferred, failed, otherEpisode, backup], failures: [] });
  vi.mocked(api.detail).mockImplementation(async id => {
    if (id === backup.vodId) {
      const directory = detail(['预告', '第04集', '03'], title);
      return { ...directory, episodes: [directory.episodes[0], directory.episodes[1], episodeReference] };
    }
    return { ...detail([id === otherEpisode.vodId ? '第01集' : '第03集'], title), episodes: [`https://cdn.example/${id}.m3u8`] };
  });
  if (kind === 'anime') vi.mocked(api.resolvePlayback).mockImplementationOnce(async url => url)
    .mockImplementationOnce(async url => url).mockResolvedValueOnce(media);
  vi.mocked(api.playbackProbe).mockImplementation(async url => ({ playable: url === media, height: url === media ? 720 : undefined }));

  const target = { index: 0, label: kind === 'anime' ? '第3话' : '第3集', count: 1 };
  const choice = await choosePlayback([preferred, failed], target, { kind, graceMs: 0 });
  expect(choice.item).toEqual(backup);
  expect(choice.index).toBe(2);
  expect(choice.url).toBe(media);
  expect(api.search).toHaveBeenCalledOnce();
  expect(vi.mocked(api.search).mock.calls[0][3]).toMatchObject({ kind, includeBackups: true });
  expect(api.resolvePlayback).toHaveBeenCalledWith(episodeReference, expect.any(AbortSignal), kind);
  expect(vi.mocked(api.playbackProbe).mock.calls.map(([url]) => url)).toEqual([
    `https://cdn.example/${preferred.vodId}.m3u8`, `https://cdn.example/${failed.vodId}.m3u8`, media,
  ]);

  if (kind === 'anime') vi.mocked(api.resolvePlayback).mockResolvedValueOnce(media);
  const manual = await inspectPlaybackCandidate(backup, sources[3], target, { kind });
  expect(manual).toMatchObject({ index: choice.index, url: choice.url, probe: { playable: true } });
});

it('recovers without an initial directory and skips the source the player already attempted', async () => {
  const dead = candidate('dead'), backup = candidate('backup-after-empty');
  const sources = [dead, backup].map(row => ({ key: row.sourceKey, name: row.sourceName, url: row.sourceUrl! }));
  useAppStore.setState({ customAPIs: sources, selectedKeys: sources.map(row => row.key),
    vodSourceTags: { names: [], assignments: Object.fromEntries(sources.map(row => [row.url, 'movie' as const])) } });
  vi.mocked(api.search).mockResolvedValue({ list: [backup], failures: [] });
  vi.mocked(api.detail).mockResolvedValue(film);
  vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true });
  const result = await choosePlayback([], { index: 0, count: 1 }, { title: backup.name, kind: 'movie', exclude: new Set([dead.sourceKey]) });
  expect(result.item).toEqual(backup);
  expect(vi.mocked(api.search).mock.calls[0][1].map(row => row.key)).toEqual([backup.sourceKey]);
});

it('uses the only matching full movie behind previews without picking another cut', () => {
  expect(matchEpisode({ index: 0, label: 'HD', count: 1 }, detail(['预告', '正片']), 'movie')).toBe(1);
  expect(matchEpisode({ index: 0, label: 'HD', count: 1 }, detail(['预告', '正片', '正片']), 'movie')).toBeUndefined();
  expect(matchEpisode({ index: 0, label: 'HD', count: 1 }, detail(['预告', '花絮']), 'movie')).toBeUndefined();
  expect(matchEpisode({ index: 0, label: 'HD', count: 1 }, detail(['预告', '正片']), 'tv')).toBeUndefined();
});

it('falls back to the other anime title after a failed probe and ignores other years and seasons', async () => {
  const main = { ...candidate('anime-main'), name: '赛博朋克：边缘行者 2', year: '2026' };
  const backup = { ...candidate('anime-alt'), name: '赛博朋克：边缘行者 第二季', year: '2026' };
  const sources = [main, backup].map(row => ({ key: row.sourceKey, name: row.sourceName, url: row.sourceUrl! }));
  useAppStore.setState({ customAPIs: sources, selectedKeys: sources.map(s => s.key),
    vodSourceTags: { names: [], assignments: Object.fromEntries(sources.map(s => [s.url, 'anime' as const])) } });
  vi.mocked(api.search).mockImplementation(async title => ({ list: title === main.name ? [main] :
    [{ ...backup, vodId: 'wrong-season', name: '赛博朋克：边缘行者 第三季' }, { ...backup, vodId: 'wrong-year', year: '2022' }, backup], failures: [] }));
  vi.mocked(api.detail).mockImplementation(async id => detail(['第1集'], id === main.vodId ? main.name : backup.name));
  vi.mocked(api.playbackProbe).mockResolvedValueOnce({ playable: false }).mockResolvedValue({ playable: true });
  const result = await choosePlayback([main], { index: 0, count: 1 }, { kind: 'anime', titleAliases: [backup.name], graceMs: 0 });
  expect(result.item).toEqual(backup);
  expect(vi.mocked(api.search).mock.calls.map(([query]) => query)).toEqual([main.name, backup.name]);
  expect(vi.mocked(api.detail).mock.calls.map(([id]) => id)).toEqual([main.vodId, backup.vodId]);
  await choosePlayback([main], { index: 0, count: 1 }, { kind: 'anime', titleAliases: [backup.name], graceMs: 0 });
  expect(api.search).toHaveBeenCalledTimes(2);
});

it('tries the anime alias after a transient search error and stops for authentication or cancellation', async () => {
  const title = '轨道动画 第二季', backup = { ...candidate('anime-alias'), name: '轨道动画 2' };
  const sources = [{ key: backup.sourceKey, name: backup.sourceName, url: backup.sourceUrl! }];
  const options = { kind: 'anime' as const, title, sources, graceMs: 0 };
  const target = { index: 0, label: '第1集', count: 1 };
  vi.mocked(api.search).mockRejectedValueOnce(new ApiError('暂时不可用', 503)).mockResolvedValue({ list: [backup], failures: [] });
  vi.mocked(api.detail).mockResolvedValue(detail(['第1集'], backup.name));
  vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true });

  await expect(choosePlayback([], target, options)).resolves.toMatchObject({ item: backup });
  expect(vi.mocked(api.search).mock.calls.map(([query]) => query)).toEqual([title, backup.name]);

  vi.mocked(api.search).mockClear().mockRejectedValueOnce(new ApiError('需要登录', 401));
  await expect(choosePlayback([], target, options)).rejects.toMatchObject({ status: 401 });
  expect(api.search).toHaveBeenCalledOnce();

  const abort = new AbortController();
  vi.mocked(api.search).mockClear().mockImplementationOnce(async () => {
    abort.abort();
    throw new ApiError('暂时不可用', 503);
  });
  await expect(choosePlayback([], target, { ...options, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(api.search).toHaveBeenCalledOnce();
});

it.each(['search', 'probe'] as const)('gives a later anime alias fresh search time after a slow %s', async slow => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('超时', 'TimeoutError')), 10);
    return controller.signal;
  });
  const main = { ...candidate('anime-slow'), name: '轨道动画 第二季' };
  const backup = { ...candidate('anime-backup'), name: '轨道动画 2' };
  const sources = [main, backup].map(row => ({ key: row.sourceKey, name: row.sourceName, url: row.sourceUrl! }));
  try {
    vi.mocked(api.search).mockImplementation(async (query, _sources, _filter, opts) => {
      if (slow === 'search' && query === main.name) {
        const signal = opts!.signal!;
        await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }
      return { list: [query === main.name ? main : backup], failures: [] };
    });
    vi.mocked(api.detail).mockImplementation(async id => {
      if (id === main.vodId) {
        await new Promise(resolve => setTimeout(resolve, 20));
        return detail([], main.name);
      }
      return detail(['第1集'], backup.name);
    });
    vi.mocked(api.playbackProbe).mockResolvedValue({ playable: true });
    const pending = choosePlayback([], { index: 0, label: '第1集', count: 1 }, {
      kind: 'anime', title: main.name, sources, graceMs: 0, budgetMs: 50,
    });
    const result = expect(pending).resolves.toMatchObject({ item: backup });
    await vi.runAllTimersAsync();
    await result;
    expect(vi.mocked(api.search).mock.calls.map(([query]) => query)).toEqual([main.name, backup.name]);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
});

it('resolves a history entry after catalog changes without clamping to another episode', () => {
  const target = { index:1, label:'第02集', count:3 };
  expect(resumeEpisode(target, detail(['预告', '第1集', '第2集', '第3集']), 'tv')).toBe(2);
  expect(resumeEpisode(target, detail(['第2话', '第1话']), 'anime')).toBe(0);
  expect(resumeEpisode(target, detail(['第1集']), 'tv')).toBeUndefined();
  expect(resumeEpisode(target, detail(['第2集','EP02']), 'anime')).toBeUndefined();
  expect(resumeEpisode({index:1,count:3}, detail(['','','']), 'tv')).toBe(1);
  expect(resumeEpisode({index:1,count:3}, detail(['','']), 'tv')).toBeUndefined();
});
