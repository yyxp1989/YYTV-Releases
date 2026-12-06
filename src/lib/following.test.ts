import { expect, it } from 'vitest';
import { availabilityFromDetail, availabilityText, bestAvailability, followEpisodeNumber, followMatches, followProgressMatches, followTitleKey, hasFollowUpdate, mergeFollowAvailability, waitingAvailability, type FollowEntry } from './following';
import type { VideoDetail, SearchResultItem } from './types';
const candidate: SearchResultItem = { sourceKey: 'a', sourceName: 'A', vodId: '1', name: '未来电影', year: '2026' };
const detail = (labels: string[], remarks = ''): VideoDetail => ({ episodes: labels.map((_, index) => `https://cdn.example/${index}.m3u8`), episodeLabels: labels, videoInfo: { sourceKey: 'a', sourceName: 'A', title: candidate.name, remarks } });
const entry: FollowEntry = { id: 'a', title: candidate.name, titleKey: followTitleKey(candidate.name), year: '2026', addedAt: 1, availability: waitingAvailability(), newUpdate: false };
it('keeps remakes and seasons distinct, but accepts punctuation and explicit preview suffixes', () => {
 expect(followMatches({ title: '杯雪·一战成名', year: '2026' }, { title: '杯雪一战成名', year: '2026' })).toBe(true);
 expect(followMatches({ title: '未来电影', year: '2026' }, { title: '未来电影（PV）', year: '2026' })).toBe(true);
 expect(followMatches(entry, { title: entry.title, year: '1994' })).toBe(false);
 expect(followMatches({ title: '某剧 第一季' }, { title: '某剧 第二季' })).toBe(false);
 expect(followTitleKey('预告犯')).toBe('预告犯');
});
it.each(['PV', 'PV2', '第01集预告', '先导预告', 'Trailer', 'Teaser'])('never counts %s as a regular episode or feature', label => {
 const result = availabilityFromDetail(detail([label]), candidate, 'movie'); expect(result.state).toBe('pv'); expect(result.episodeCount).toBe(0);
});
it('recognizes a preview hidden behind a generic source label', () => expect(availabilityFromDetail(detail(['HD'], '预告片'), candidate, 'movie').state).toBe('pv'));
it('does not mistake a film whose actual title contains 预告 for a preview', () => expect(availabilityFromDetail(detail(['HD']), { ...candidate, name: '预告犯' }, 'movie').state).toBe('feature'));
it('recognizes the full feature alongside optional preview tracks', () => expect(availabilityFromDetail(detail(['正片', 'PV'], '含预告'), candidate, 'movie').state).toBe('feature'));
it('does not label extras-only or unlabelled unknown media as a feature', () => {
 expect(availabilityFromDetail(detail(['幕后花絮']), candidate, 'movie').state).toBe('unknown');
 expect(availabilityFromDetail(detail(['']), candidate, 'unknown').state).toBe('unknown');
});
it('uses actual episode numbers and excludes previews and ranges', () => {
 const result = availabilityFromDetail(detail(['第01集', '第02集', '第10集', '第11集预告', '第12-15集全集']), candidate, 'tv');
 expect(result).toMatchObject({ state: 'episodes', latestEpisode: 10, episodeCount: 3 }); expect(availabilityText(result)).toBe('最近更新至第 10 集');
});
it.each([['第十二集',12],['EP09',9],['008',8],['第100集',100],['PV12',undefined],['第20集预告',undefined]])('reads %s without inventing counts', (label, expected) => expect(followEpisodeNumber(label as string)).toBe(expected));
it('keeps the best known update and merges preview identities across sources', () => {
 const pv = availabilityFromDetail(detail(['PV']), candidate, 'movie'), pv2 = availabilityFromDetail(detail(['PV2']), candidate, 'movie'), feature = availabilityFromDetail(detail(['正片']), candidate, 'movie');
 expect(bestAvailability([waitingAvailability(),feature]).state).toBe('feature'); expect(hasFollowUpdate(pv,feature)).toBe(true);expect(hasFollowUpdate(feature,pv)).toBe(false);
 expect(hasFollowUpdate(pv,bestAvailability([pv,pv2]))).toBe(true);
 expect(hasFollowUpdate(feature,{...feature,reference:{...candidate,vodId:'changed'}})).toBe(false);
});
it('never maps unknown-year progress onto a known remake without an exact source reference', () => {
 const progress = { title: entry.title, sourceKey: 'a', vodId:'1', episodeIndex:0,totalEpisodes:1,playbackPosition:120,duration:1000,timestamp:1 };
 expect(followProgressMatches(entry,progress)).toBe(false);
 expect(followProgressMatches({...entry,availability:{...entry.availability,reference:candidate}},progress)).toBe(true);
 expect(followProgressMatches(entry,{...progress,year:'1994'})).toBe(false);
 expect(followProgressMatches(entry,{...progress,year:'2026'})).toBe(true);
});
it('does not resurrect a previously read badge when an in-flight check finishes', () => {
 const availability = availabilityFromDetail(detail(['正片']), candidate, 'movie');
 expect(mergeFollowAvailability({ ...entry, availability, newUpdate: false }, availability).newUpdate).toBe(false);
});
it('still marks a genuinely new episode arriving after the user read the old update', () => {
 const before = { ...waitingAvailability(), state: 'episodes' as const, latestEpisode: 3, episodeCount: 3 };
 expect(mergeFollowAvailability({ ...entry, availability: before, newUpdate: false }, { ...before, latestEpisode: 4, episodeCount: 4 }).newUpdate).toBe(true);
});
it('does not downgrade a more recent result or count signed URL changes as updates', () => {
 const before = { ...waitingAvailability(), state: 'episodes' as const, latestEpisode: 4, episodeCount: 4 };
 const result = mergeFollowAvailability({ ...entry, availability: before, newUpdate: false }, { ...before, latestEpisode: 3 });
 expect(result.availability.latestEpisode).toBe(4); expect(result.newUpdate).toBe(false);
});
