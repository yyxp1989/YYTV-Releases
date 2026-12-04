import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { fetchUpstream } from '@/lib/fetch-utils';
import { hgDetail, hgHome, hgPlayback } from '@/lib/hg-edge';
import { probePlayback } from '@/lib/playback-probe';
import { searchAnimeSource, detailAnimeSource, resolveAnimeEpisode } from '@/lib/anime-provider';
import { filterAdultResults, parseSearchList } from '@/lib/cms-parser';
import { adultVodCatalog, parseVodSourceCategories } from '@/lib/vod-source-categories';
import { sourceCheckPassed } from '@/lib/source-check-quality';

vi.mock('@/lib/api-guard', () => ({ guardRequest: () => null }));
vi.mock('@/lib/ssrf', () => ({ checkUpstreamAllowed: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/fetch-utils', () => ({ fetchUpstream: vi.fn() }));
vi.mock('@/lib/hg-edge', () => ({ hgDetail: vi.fn(), hgHome: vi.fn(), hgPlayback: vi.fn() }));
vi.mock('@/lib/playback-probe', () => ({ probePlayback: vi.fn() }));
vi.mock('@/lib/anime-provider', () => ({ searchAnimeSource: vi.fn(), detailAnimeSource: vi.fn(), resolveAnimeEpisode: vi.fn() }));

const run = (url = 'https://catalog.example/api.php?region=demo&wd=old', hg?: unknown, isAdult?: boolean) => POST(new Request('https://app.test/api/source/test', {
  method: 'POST', body: JSON.stringify({ url, hg, isAdult }),
})).then(response => response.json());
const rows = [{ vod_id: '11', vod_name: '例剧', vod_play_url: '第一集$https://cdn.example/a.m3u8' }];
const classes = [{ type_id: 2, type_name: '连续剧' }, { type_id: 5, type_pid: 2, type_name: '欧美' },
  { type_id: 6, type_name: '韩剧' }, { type_id: 7, type_name: '美剧' }, { type_id: 8, type_name: '日剧' },
  { type_id: 3, type_name: '日韩动漫' }, { type_id: 4, type_name: '喜剧片' }];
beforeEach(() => vi.clearAllMocks());

it('rejects blocked upstream addresses before requesting media or catalogs', async () => {
  vi.mocked(checkUpstreamAllowed).mockResolvedValueOnce({ ok: false, reason: '不允许的目标地址' });
  expect(await run('http://127.0.0.1/api')).toMatchObject({ status: 'invalid' });
  expect(fetchUpstream).not.toHaveBeenCalled();
});

it('separates HTTP 200 login errors, malformed objects and valid empty catalogs', async () => {
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ code: 401, msg: '需要登录' }));
  expect(await run()).toMatchObject({ status: 'restricted' });
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ success: true }));
  expect(await run()).toMatchObject({ status: 'invalid' });
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ code: 1, list: [], class: classes }));
  expect(await run()).toMatchObject({ status: 'no-sample', count: 0, categoryEvidence: 'sample', categories: expect.arrayContaining([{ name: '韩剧', kind: 'tv', typeId: '6' }]) });
  expect(probePlayback).not.toHaveBeenCalled();
});

it('preserves endpoint parameters and uses media results rather than the presence of a URL', async () => {
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list: rows, class: classes }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: 'HTTP 403' });
  expect(await run()).toMatchObject({ status: 'restricted', sampleTitle: '例剧' });
  const target = new URL(String(vi.mocked(fetchUpstream).mock.calls[0][0]));
  expect(Object.fromEntries(target.searchParams)).toEqual({ region: 'demo', ac: 'videolist', pg: '1' });
  expect(probePlayback).toHaveBeenCalledWith('https://cdn.example/a.m3u8', expect.any(AbortSignal), false, { fallbackVariant: true, mediaHeaders: undefined });
});

it('tests a second real episode before rejecting a title, and skips preview and duplicate links', async () => {
  const fixture = { ...rows[0], vod_play_url: [
    '预告$https://cdn.example/preview.m3u8', '第一集$https://cdn.example/a.m3u8',
    '第一集$https://cdn.example/a.m3u8', '第二集$https://cdn.example/b.m3u8', '第三集$https://cdn.example/c.m3u8',
  ].join('#') };
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list: [fixture] }))
    .mockResolvedValueOnce(Response.json({ class: classes }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: 'HTTP 404' })
    .mockResolvedValueOnce({ playable: true, height: 720 });
  expect(await run()).toMatchObject({ status: 'playable', sampleTitle: '例剧', height: 720 });
  expect(vi.mocked(probePlayback).mock.calls.map(([url]) => url)).toEqual(['https://cdn.example/a.m3u8', 'https://cdn.example/b.m3u8']);
});

it('reports specific playback failures and excludes raw upstream errors and signed URLs', async () => {
  const fixture = { ...rows[0], vod_play_url: `${rows[0].vod_play_url}#第二集$https://cdn.example/b.m3u8` };
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list: [fixture] }))
    .mockResolvedValueOnce(Response.json({ class: classes }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: '播放列表没有视频分片' })
    .mockResolvedValueOnce({ playable: false, error: 'fetch failed: https://cdn.example/video?auth=private' });
  expect(await run()).toMatchObject({ status: 'media-unavailable', sampleTitle: '例剧',
    error: '播放列表没有视频分片 · 读取媒体失败（网络连接异常）' });
});

it('reads categories and falls back to a second title if only the first sample is broken', async () => {
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list: [...rows, {
    vod_id: '12', vod_name: '例剧二', vod_play_url: '第1集$https://cdn.example/b.mp4',
  }] })).mockResolvedValueOnce(Response.json({ class: classes }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: '清单损坏' })
    .mockResolvedValueOnce({ playable: true, height: 720 });
  expect(await run()).toMatchObject({ status: 'playable', sampleTitle: '例剧二', height: 720, categoryEvidence: 'catalog', categories: [
    { name: '连续剧', kind: 'tv', typeId: '2' }, { name: '欧美', kind: 'tv', typeId: '5' }, { name: '韩剧', kind: 'tv', typeId: '6' },
    { name: '美剧', kind: 'tv', typeId: '7' }, { name: '日剧', kind: 'tv', typeId: '8' },
    { name: '日韩动漫', kind: 'anime', typeId: '3' }, { name: '喜剧片', kind: 'movie', typeId: '4' },
  ] });
  expect(new URL(String(vi.mocked(fetchUpstream).mock.calls[1][0])).searchParams.get('ac')).toBe('list');
});

it('returns matching catalog fingerprints for mirror addresses without returning their media URLs', async () => {
  const list = [1, 2, 3].map(id => ({ vod_id: id, vod_name: `样本${id}`, type_name: '喜剧片',
    vod_play_url: `正片$https://media.example/${id}.m3u8` }));
  for (let i = 0; i < 2; i++) {
    vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ total: 12, list }))
      .mockResolvedValueOnce(Response.json({ class: classes }));
    vi.mocked(probePlayback).mockResolvedValueOnce({ playable: true });
  }
  const primary = await run('https://one.example/api.php');
  const mirror = await run('https://two.example/api.php');
  expect(primary).toMatchObject({ status: 'playable', catalogFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(mirror.catalogFingerprint).toBe(primary.catalogFingerprint);
  expect(JSON.stringify(mirror)).not.toContain('media.example');
});

it('returns real catalog titles and class names even when the media sample does not play', async () => {
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ class: classes, list: [
    { ...rows[0], vod_name: '<b>无声之城</b>', type_name: '欧美', vod_year: '2025' },
    { ...rows[0], vod_id: '12', vod_name: '另一部剧', type_name: '欧美' },
    { ...rows[0], vod_id: '13', vod_name: '湖畔剧院', type_name: '喜剧片', vod_year: '2024' },
  ] }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: 'HTTP 404' })
    .mockResolvedValueOnce({ playable: false, error: 'HTTP 404' });
  expect(await run()).toMatchObject({ status: 'media-unavailable', catalogSamples: [
    { title: '无声之城', category: '欧美', year: '2025' },
    { title: '湖畔剧院', category: '喜剧片', year: '2024' },
    { title: '另一部剧', category: '欧美' },
  ] });
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
  expect(probePlayback).toHaveBeenCalledTimes(2);
});

it('uses the anime adapter to resolve an actual media sample', async () => {
  vi.mocked(searchAnimeSource).mockResolvedValueOnce([{ sourceKey: 'test', sourceName: '动漫', vodId: '11', name: '样本动漫' }]);
  vi.mocked(detailAnimeSource).mockResolvedValueOnce({
    episodes: ['https://www.2kdm.com/vodplay/11-1-1.html'], videoInfo: { sourceName: '动漫', sourceKey: 'test' },
  });
  vi.mocked(resolveAnimeEpisode).mockResolvedValueOnce('https://media.example/sample.m3u8');
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: true });
  expect(await run('https://www.2kdm.com')).toMatchObject({ status: 'playable' });
  expect(fetchUpstream).not.toHaveBeenCalled();
  expect(probePlayback).toHaveBeenCalledWith('https://media.example/sample.m3u8', expect.any(AbortSignal), false, { fallbackVariant: true, mediaHeaders: undefined });
});

it('classifies a compound upstream category and a region child into all applicable kinds', () => {
  expect(parseVodSourceCategories([
    { type_id: 1, type_name: '电影、电视剧 / 动漫' },
    { type_id: 2, type_pid: 1, type_name: '日韩' },
    { type_id: 3, type_pid: 1, type_name: '韩剧' },
    { type_id: 4, type_name: '动画电影' },
  ])).toMatchObject([
    { name: '电影、电视剧 / 动漫', kind: 'movie' }, { name: '电影、电视剧 / 动漫', kind: 'tv' }, { name: '电影、电视剧 / 动漫', kind: 'anime' },
    { name: '日韩', kind: 'movie' }, { name: '日韩', kind: 'tv' }, { name: '日韩', kind: 'anime' }, { name: '韩剧', kind: 'tv' },
    { name: '动画电影', kind: 'anime' }, { name: '动画电影', kind: 'movie' },
  ]);
});

it('keeps explicit adult categories and their children out of the ordinary anime and TV groups', () => {
  expect(parseVodSourceCategories([
    { type_id: 1, type_name: '里番动漫' }, { type_id: 2, type_name: 'AV 中文字幕' },
    { type_id: 3, type_pid: 2, type_name: '日韩动漫' },
    { type_id: 4, type_name: '国产动漫' }, { type_id: 5, type_name: '家庭伦理剧' },
    { type_id: 6, type_name: 'AV1 编码' },
  ])).toMatchObject([
    { name: '里番动漫', kind: 'adult' }, { name: 'AV 中文字幕', kind: 'adult' }, { name: '日韩动漫', kind: 'adult' },
    { name: '国产动漫', kind: 'anime' }, { name: '家庭伦理剧', kind: 'tv' }, { name: 'AV1 编码', kind: undefined },
  ]);
  expect(filterAdultResults([{ typeName: '里番' }, { typeName: 'AV' }, { typeName: '日剧' }], true)).toEqual([{ typeName: '日剧' }]);
});

it('separates adult descendants with the same display name as an ordinary category', async () => {
  const source = { key: 'mixed', name: '混合源', url: 'https://catalog.example/api.php' };
  const hierarchy = [
    { type_id: 10, type_name: 'ＡＶ专区', children: [{ type_id: 11, type_name: '欧美' }] },
    { type_id: 20, type_name: '电影', children: [{ type_id: 21, type_name: '欧美' }] },
    { type_id: 30, type_name: '欧美伦理' },
    { type_id: 40, type_name: '日本伦理剧' },
  ];
  const categories = parseVodSourceCategories(hierarchy);
  expect(categories).toEqual([
    { name: 'ＡＶ专区', typeId: '10', kind: 'adult' }, { name: '欧美', typeId: '11', kind: 'adult', hSection: 'movie' },
    { name: '电影', typeId: '20', kind: 'movie' }, { name: '欧美', typeId: '21', kind: 'movie' },
    { name: '欧美伦理', typeId: '30', kind: undefined }, { name: '日本伦理剧', typeId: '40', kind: 'tv' },
  ]);
  const list = [
    { ...rows[0], type_id: 11, vod_name: '成人组测试条目' },
    { ...rows[0], type_id: 21, type_name: '欧美', vod_id: '12', vod_name: '普通电影测试条目' },
  ];
  const adultCatalog = adultVodCatalog(categories);
  expect(filterAdultResults(parseSearchList({ list }, { ...source, adultCatalog }), true).map(item => item.vodId)).toEqual(['12']);
  expect(filterAdultResults(parseSearchList({ list, class: hierarchy }, source), true).map(item => item.vodId)).toEqual(['12']);
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list, class: hierarchy }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: true });
  expect(await run()).toMatchObject({ catalogSamples: [
    { title: '成人组测试条目', adult: true }, { title: '普通电影测试条目', category: '欧美' },
  ] });
});

it('checks extensionless HG sources using their metadata and tries another sample when the playlist is unreadable', async () => {
  const meta = { id: 'sample.hg', name: '样例源', version: '1.0', origin: 'https://hg.example', channels: [] };
  vi.mocked(hgHome).mockResolvedValueOnce({ items: [{ id: 10, title: '第一个样本' }, { id: 11, title: '第二个样本' }] });
  vi.mocked(hgDetail).mockResolvedValueOnce({ id: 10, episodes: [{ ep_num: 3 }] })
    .mockResolvedValueOnce({ id: 11, episodes: [{ ep_num: 8 }] });
  vi.mocked(hgPlayback).mockResolvedValueOnce({ streams: { main: 'https://media.example/broken.m3u8' } })
    .mockResolvedValueOnce({ streams: { main: 'https://media.example/sample.mp4' } });
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: '播放列表没有视频分片' })
    .mockResolvedValueOnce({ playable: true, height: 720 });
  expect(await run('https://feed.example/current', meta)).toMatchObject({ status: 'playable', sampleTitle: '第二个样本', height: 720 });
  expect(hgPlayback).toHaveBeenNthCalledWith(1, meta.origin, '10', 3, expect.any(AbortSignal));
  expect(hgPlayback).toHaveBeenNthCalledWith(2, meta.origin, '11', 8, expect.any(AbortSignal));
  expect(probePlayback).toHaveBeenLastCalledWith('https://media.example/sample.mp4', expect.any(AbortSignal), false, { fallbackVariant: true, mediaHeaders: {} });
  expect(fetchUpstream).not.toHaveBeenCalled();
});

it('passes HG CDN authorization to the probe of each sampled episode and never persists the header', async () => {
  const meta = { id: 'sample.hg', name: '样例源', version: '1.0', origin: 'https://hg.example', channels: [] };
  vi.mocked(hgHome).mockResolvedValueOnce({ items: [{ id: 10, title: '样本剧集' }] });
  vi.mocked(hgDetail).mockResolvedValueOnce({ id: 10, episodes: [{ ep_num: 1, title: '预告片' }, { ep_num: 2 }, { ep_num: 3 }] });
  vi.mocked(hgPlayback).mockResolvedValueOnce({ streams: { main: 'https://media.example/a.m3u8' }, cdn: { authKey: 'x-cdn-auth', authValue: 'a' } })
    .mockResolvedValueOnce({ streams: { main: 'https://media.example/b.m3u8' }, cdn: { authKey: 'x-cdn-auth', authValue: 'b' } });
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: false, error: 'HTTP 404' }).mockResolvedValueOnce({ playable: true });
  const result = await run('https://feed.example/current', meta);
  expect(result).toMatchObject({ status: 'playable', sampleTitle: '样本剧集' });
  expect(JSON.stringify(result)).not.toContain('x-cdn-auth');
  expect(vi.mocked(hgPlayback).mock.calls.map(([, , number]) => number)).toEqual([2, 3]);
  expect(vi.mocked(probePlayback).mock.calls.map(([, , , options]) => options?.mediaHeaders)).toEqual([{ 'x-cdn-auth': 'a' }, { 'x-cdn-auth': 'b' }]);
});

it('uses the declared parent for ethics and leaves uncategorized ethics outside H', () => {
  expect(parseVodSourceCategories([
    { type_id: 1, type_name: '电影', children: [{ type_id: 2, type_name: '成人 伦理' }] },
    { type_id: 3, type_name: '成人　倫理' }, { type_id: 4, type_name: '伦理片' }, { type_id: 5, type_name: '伦理剧' },
  ])).toEqual([
    { typeId: '1', name: '电影', kind: 'movie' }, { typeId: '2', name: '成人 伦理', kind: 'movie' },
    { typeId: '3', name: '成人　倫理', kind: undefined }, { typeId: '4', name: '伦理片', kind: 'movie' },
    { typeId: '5', name: '伦理剧', kind: 'tv' },
  ]);
});

it('marks playable H films and anime with consistently missing information ineligible for default import', async () => {
  const catalog = [
    { ...rows[0], vod_name: '样本影片', type_name: '影片', vod_content: '<p>暂无简介</p>' },
    { ...rows[0], vod_id: '12', vod_name: '样本动画', type_name: '里番动漫', vod_content: '一段完整的动画简介。' },
    { ...rows[0], vod_id: '13', vod_name: '短片剧集', type_name: '短剧' },
  ];
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list: catalog }))
    .mockResolvedValueOnce(Response.json({ class: [] }))
    .mockResolvedValueOnce(Response.json({ list: [catalog[0]] }))
    .mockResolvedValueOnce(Response.json({ list: [catalog[1]] }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: true });
  const result = await run(undefined, undefined, true);
  expect(result).toMatchObject({ status: 'playable', hMetadata: {
    samples: 2, incomplete: 2, missing: { synopsis: 1, date: 2, duration: 2 },
  } });
  expect(sourceCheckPassed(result)).toBe(false);
  expect(vi.mocked(fetchUpstream).mock.calls.slice(2).map(([url]) => new URL(String(url)).searchParams.get('ids'))).toEqual(['11', '12']);
});

it('checks details before judging a mixed source and leaves unreadable samples out of the result', async () => {
  const adultClass = [{ type_id: 4, type_name: 'AV 影片' }];
  const adultRows = [{ ...rows[0], type_id: 4, type_name: 'AV 影片' },
    { ...rows[0], vod_id: '12', vod_name: '另一部影片', type_id: 4, type_name: 'AV 影片' }];
  vi.mocked(fetchUpstream).mockResolvedValueOnce(Response.json({ list: rows }))
    .mockResolvedValueOnce(Response.json({ class: adultClass }))
    .mockResolvedValueOnce(Response.json({ list: adultRows }))
    .mockResolvedValueOnce(Response.json({ list: [{ ...adultRows[0], vod_blurb: '测试剧情内容', vod_pubdate: '2026/3/6', vod_duration: 82 }] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: true });
  const result = await run();
  expect(result).toMatchObject({ status: 'playable', hMetadata: {
    samples: 1, incomplete: 0, missing: { synopsis: 0, date: 0, duration: 0 },
  } });
  expect(sourceCheckPassed(result)).toBe(true);
  expect(new URL(String(vi.mocked(fetchUpstream).mock.calls[2][0])).searchParams.get('t')).toBe('4');
});

it('checks HG film metadata while keeping playable short drama samples outside the quality gate', async () => {
  const meta = { id: 'sample.hg', name: '样例源', version: '1.0', origin: 'https://hg.example', channels: [] };
  vi.mocked(hgHome).mockResolvedValueOnce({ items: [
    { id: 1, title: '短剧样本', cate_name: '短剧', tags: ['AV'] },
    { id: 2, title: '影片样本', cate_name: 'AV 影片', created_at: '2026-03-06' },
  ] });
  vi.mocked(hgDetail).mockResolvedValueOnce({ id: 1, episodes: [{ ep_num: 1 }] })
    .mockResolvedValueOnce({ id: 2, description: '一段完整的影片简介。', episodes: [{ ep_num: 1 }] });
  vi.mocked(hgPlayback).mockResolvedValueOnce({ streams: { main: 'https://media.example/sample.mp4' } });
  vi.mocked(probePlayback).mockResolvedValueOnce({ playable: true });
  const result = await run('https://feed.example/current', meta);
  expect(result).toMatchObject({ status: 'playable', hMetadata: {
    samples: 1, incomplete: 1, missing: { synopsis: 0, date: 0, duration: 1 },
  } });
  expect(sourceCheckPassed(result)).toBe(false);
});
