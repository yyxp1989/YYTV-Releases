import { expect, it } from 'vitest';
import { animeRegion, defaultAnime, drawAnimeDeck, rankAnime } from './anime-recommendations';
import { DEFAULT_CATALOG_FILTERS, type RecommendItem } from './recommend-catalog';

const batch = (region: string, n: number) => Array.from({ length: n }, (_, i): RecommendItem => ({
  id: region + i, title: region + i, bangumiId: region + i, regions: [region], genres: [], year: '2026',
  kind: 'anime', providers: ['bangumi'], cover: '',
}));
const items = [...batch('中国大陆', 12), ...batch('日本', 14), ...batch('法国', 3)];

it('balances the first twenty and keeps native heat order within each recency group', () => {
  const old = { ...batch('日本', 1)[0], id: 'old', year: '2018' };
  const ranked = rankAnime([old, ...items], new Date(2026, 8));
  const top = ranked.slice(0, 20).map(animeRegion);
  expect(['日本', '中国', '其他'].map(region => top.filter(x => x === region).length)).toEqual([9, 9, 2]);
  expect(ranked[0].id).toBe('日本0');
  expect(new Set(ranked.map(item => item.id)).size).toBe(items.length + 1);
  expect(rankAnime(batch('日本', 4))).toHaveLength(4);
});

it('alternates five-card batches and fills short pools without repeating a card', () => {
  const pool = items.map(item => ({ id: item.id, kind: animeRegion(item) }));
  const first = drawAnimeDeck(pool, { ids: [], seen: [] });
  const next = drawAnimeDeck(pool, first);
  expect(first.ids.map(id => id.slice(0, 2))).toEqual(['日本', '中国', '日本', '中国', '日本']);
  expect(next.ids.map(id => id.slice(0, 2))).toEqual(['中国', '日本', '中国', '日本', '中国']);
  expect(new Set([...first.ids, ...next.ids]).size).toBe(10);
  expect(new Set(drawAnimeDeck(pool.slice(-5), next).ids).size).toBe(5);
});

it('only changes the unfiltered anime tab', () => {
  const anime = { ...DEFAULT_CATALOG_FILTERS, kind: 'anime' as const };
  expect(defaultAnime(anime)).toBe(true);
  expect(defaultAnime(DEFAULT_CATALOG_FILTERS)).toBe(false);
  for (const field of ['region', 'genre', 'year', 'source', 'sort', 'mode', 'minDouban']) {
    expect(defaultAnime({ ...anime, [field]: 'custom' })).toBe(false);
  }
});
