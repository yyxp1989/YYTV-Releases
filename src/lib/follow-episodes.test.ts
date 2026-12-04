import { expect, it } from 'vitest';
import { imdbSingleSeasonTotal, withEpisodeMetadata } from './follow-episodes';
import { availabilityFromDetail, bestAvailability, followTab, followUpdateText, followWatchText, waitingAvailability, type FollowEntry } from './following';
import { parseDetail, parseSearchList } from './cms-parser';
const source = { key: 'a', name: 'A', url: 'https://cms.example/api' };
const candidate = { sourceKey: 'a', sourceName: 'A', vodId: '1', name: 'Example Season 1', year: '2024' };
const available = (remarks: string, latest = 12, fields = {}) => availabilityFromDetail({ episodes: ['https://cdn.example/a.m3u8'], episodeLabels: [`第${latest}集`], videoInfo: { ...source, sourceKey: 'a', sourceName: 'A', remarks, ...fields } }, candidate, 'tv');
const entry = (availability = available('更新至12集')): FollowEntry => ({ id: 'test', title: candidate.name, titleKey: 'test', kind: 'tv', year: '2024', addedAt: 1, newUpdate: true, availability });
it.each(['全12集', '第12集完结', '已完结', '大结局'])('recognizes explicit completion %s without equating current length with a total', remarks => {
  expect(followTab(entry(available(remarks)))).toBe('completed'); expect(followTab(entry(available('更新至12集')))).toBe('updating');
});
it.each(['未完结', '尚未完结', '未完待续', '共24集，更新至12集'])('keeps %s in updating', remarks => expect(followTab(entry(available(remarks)))).toBe('updating'));
it('parses explicit CMS totals and completion flags with safe types', () => {
  const raw = { vod_id: 1, vod_name: candidate.name, vod_total: '24', vod_isend: '1', vod_play_url: '第24集$https://cdn.example/a.m3u8' };
  const result = parseDetail({ list: [raw] }, source); expect(result.videoInfo).toMatchObject({ isEnd: true, totalEpisodes: 24 });
  expect(parseSearchList({ list: [raw] }, source)[0]).toMatchObject({ isEnd: true, totalEpisodes: 24 });
  expect(availabilityFromDetail(result, candidate, 'tv')).toMatchObject({ completed: true, totalEpisodes: 24, latestEpisode: 24 });
  expect(parseDetail({ list: [{ ...raw, vod_total: -1, vod_isend: 0 }] }, source).videoInfo.totalEpisodes).toBeUndefined();
});
it('uses verified season totals only after all regular episodes have arrived', () => {
  const metadata = { totalEpisodes: 24, totalSource: 'douban' as const };
  expect(withEpisodeMetadata(available('更新至12集'), metadata)).toMatchObject({ totalEpisodes: 24, totalSource: 'douban' });
  expect(followTab(entry(withEpisodeMetadata(available('更新至12集'), metadata)))).toBe('updating');
  expect(followTab(entry(withEpisodeMetadata(available('更新至24集',24), metadata)))).toBe('completed');
  expect(withEpisodeMetadata(available('更新至25集',25), metadata).totalEpisodes).toBeUndefined();
});
it('never promotes a PV, a planned count or an unnumbered list to a completed series', () => {
  expect(followTab(entry(withEpisodeMetadata({ ...waitingAvailability(), state: 'pv' }, { totalEpisodes: 24, totalSource: 'douban' })))).toBe('updating');
  expect(bestAvailability([available('更新至12集',12,{ totalEpisodes: 12 })]).completed).toBeUndefined();
  expect(available('第12集预告',12,{ isEnd: true }).state).toBe('pv');
});
it('merges completion from another healthy source but rejects completion behind newer actual episodes', () => {
  expect(bestAvailability([available('更新至12集'), available('全12集')]).completed).toBe(true);
  expect(bestAvailability([available('更新至13集',13), available('全12集')]).completed).toBeUndefined();
  expect(bestAvailability([available('全12集'), withEpisodeMetadata(available('更新至12集'), { totalEpisodes: 24, totalSource: 'douban' })]).completed).toBeUndefined();
});
it('formats actual watched episode labels, previews, films and missing progress without using a source index as an episode number', () => {
  const followed = entry(), progress = { sourceKey: 'a', vodId: '1', title: followed.title, episodeIndex: 0, episodeLabel: '第10集', totalEpisodes: 12, playbackPosition: 120, duration: 1000, timestamp: 1 };
  expect(followWatchText(followed)).toBe('尚未观看'); expect(followWatchText({ ...followed, progress })).toBe('看到第 10 集');
  expect(followWatchText({ ...followed, progress: { ...progress, episodeLabel: '第11集预告' } })).toBe('已看 PV / 预告');
  expect(followUpdateText(followed)).toBe('更新至第 12 集'); expect(followTab({ ...followed, kind: 'movie', availability: { ...waitingAvailability(), state: 'feature' } })).toBe('completed');
});
const imdb = (patch = {}) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'TVSeries', url: 'https://www.imdb.com/title/tt1234567/', datePublished: '2024-01-01', numberOfSeasons: 1, numberOfEpisodes: 24, ...patch })}</script>`;
it('uses IMDb only when exact ID, year and a single season are explicitly confirmed', () => {
  expect(imdbSingleSeasonTotal(imdb(), 'tt1234567', '2024')).toBe(24);
  for (const html of [imdb({numberOfSeasons:2}),imdb({numberOfSeasons:undefined}),imdb({datePublished:'2023'}),imdb({url:'https://www.imdb.com/title/tt9999999/'}),imdb({numberOfEpisodes:0}),'<script type="application/ld+json">bad</script>']) expect(imdbSingleSeasonTotal(html,'tt1234567','2024')).toBeUndefined();
});
