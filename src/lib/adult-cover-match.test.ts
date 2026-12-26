import { expect, it } from 'vitest';
import { coverDistance, coverSignature } from './adult-cover-match';
import { splitAdultAnimeTitle } from './adult-anime-episode';
import { confirmedAdultAnimeEpisodes, manualAdultPlaybackIndex } from './adult-manual-playback';
import type { VideoDetail } from './types';

const pixels = (brightness: (index: number) => number) => new Uint8ClampedArray(
  Array.from({ length: 72 }, (_, index) => [brightness(index), brightness(index), brightness(index), 255]).flat(),
);

it('识别轻微重编码，排除纯色占位图和明显不同的图片', () => {
  const pattern = (index: number) => (index * 37 % 200) + 20;
  const original = coverSignature(pixels(pattern), 0.7)!;
  const recompressed = coverSignature(pixels(index => pattern(index) + (index % 5)), 0.71)!;
  const other = coverSignature(pixels(index => 255 - pattern(index)), 0.7)!;
  expect(coverDistance(original, recompressed)).toBeLessThanOrEqual(8);
  expect(coverDistance(original, other)).toBeGreaterThan(8);
  expect(coverSignature(pixels(() => 100), 0.7)).toBeUndefined();
});

it('用真实目录集号处理合集，拒绝冲突或未经证实的分集', () => {
  const detail: VideoDetail = { episodes: ['pv', 'ep3', 'ep2', 'ep1'], episodeLabels: ['预告', '第 3 集', '第 2 話', '第 1 集'],
    videoInfo: { title: '作品合集', sourceKey: 'test', sourceName: '样例源' } };
  expect(manualAdultPlaybackIndex(detail, 2)).toBe(2);
  expect(manualAdultPlaybackIndex(detail, 4)).toBeUndefined();
  expect(manualAdultPlaybackIndex({ ...detail, episodeLabels: undefined }, 2)).toBeUndefined();
  expect(manualAdultPlaybackIndex({ ...detail, videoInfo: { ...detail.videoInfo, title: '作品 #1' } }, 2)).toBeUndefined();
  const one = { ...detail, episodes: ['ep2'], episodeLabels: ['正片'], videoInfo: { ...detail.videoInfo, title: '作品 #2' } };
  expect(manualAdultPlaybackIndex(one, 2)).toBe(0);
  expect(manualAdultPlaybackIndex({ ...one, episodeLabels: ['预告'] }, 2)).toBeUndefined();
});

it('将合集的完整集号从标题拆出，逐集核验目录位置', () => {
  const title = splitAdultAnimeTitle('【アニメ】样例合辑 ＃1・＃2');
  expect(title).toMatchObject({ title: '【アニメ】样例合辑', collection: [1, 2] });
  expect(title.episode).toBeUndefined();
  const detail: VideoDetail = { episodes: ['ep2', 'pv', 'ep1', 'ep3'], episodeLabels: ['＃2', '预告', '第 1 話', '第 3 集'],
    videoInfo: { title: '样例合辑', sourceKey: 'test', sourceName: '样例源' } };
  expect(confirmedAdultAnimeEpisodes(detail, title.collection!)).toEqual([{ index: 2, number: 1 }, { index: 0, number: 2 }]);
  expect(confirmedAdultAnimeEpisodes({ ...detail, episodeLabels: ['＃2', '预告', '＃2', '第 3 集'] }, title.collection!)).toEqual([]);
  expect(confirmedAdultAnimeEpisodes({ ...detail, episodeLabels: ['＃2', '预告', '正片', '第 3 集'] }, title.collection!))
    .toEqual([{ index: 0, number: 2 }]);
});
