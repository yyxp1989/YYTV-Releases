import { expect, it } from 'vitest';
import { adultViewRankings } from './adult-rankings';
import type { SearchResultItem } from './types';

function row(sourceKey: string, vodId: string, typeName: string, views: number, isAdult = true): SearchResultItem {
  return { sourceKey, sourceName: sourceKey, vodId, typeName, name: `样本 ${vodId}`, isAdult, cmsMetadata: { views } };
}

it('only ranks records with matching H categories and valid views, separately for each source', () => {
  const items = [
    row('a', '1', '影片', 10), row('a', '2', '影片', 100), row('a', '1', '影片', 400),
    row('a', '3', '影片', 100), row('a', '4', '动漫', 600), row('a', '5', '影片', 0),
    row('a', '6', '影片', 1000, false), row('b', '1', '影片', 30), row('a', '7', '短剧', 1000),
  ];
  const movies = adultViewRankings(items, 'movie');
  expect(movies.get('a')?.map(({ item, position, metricValue }) => [item.vodId, position, metricValue]))
    .toEqual([['2', 1, 100], ['3', 1, 100], ['1', 3, 10]]);
  expect(movies.get('b')?.map(({ position, metricValue }) => [position, metricValue])).toEqual([[1, 30]]);
  const anime = adultViewRankings(items, 'anime');
  expect([...anime.values()].flat().map(({ item }) => item.vodId)).toEqual(['4']);
});
