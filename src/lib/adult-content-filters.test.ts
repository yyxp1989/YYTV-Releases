import { expect, it } from 'vitest';
import { adultContentMatcher, normalizeAdultContentFilters, restoreAdultContentFilters } from './adult-content-filters';
import type { SearchResultItem } from './types';

const item: SearchResultItem = { sourceKey: 'hg', sourceName: '样例源', vodId: '1', name: '样例电影', desc: '一个关于星际探索的故事',
  hgMetadata: { tags: ['都市', '奇幻'], author: 'YY' } };

it('关键词只匹配片名和标签，屏蔽标签精确匹配', () => {
  expect(adultContentMatcher({ keywords: ['星际'], tags: [] })(item)).toBe(false);
  expect(adultContentMatcher({ keywords: ['ＹＹ'], tags: [] })(item)).toBe(false);
  expect(adultContentMatcher({ keywords: ['电影'], tags: [] })(item)).toBe(true);
  expect(adultContentMatcher({ keywords: ['幻'], tags: [] })(item)).toBe(true);
  expect(adultContentMatcher({ keywords: [], tags: ['校园', '奇幻'] })(item)).toBe(true);
  expect(adultContentMatcher({ keywords: [], tags: ['幻'] })(item)).toBe(false);
  expect(adultContentMatcher({ keywords: ['邻里'], tags: ['校园'] })(item)).toBe(false);
});

it('清洗旧资料、空项和重复项', () => {
  expect(normalizeAdultContentFilters(undefined)).toEqual({ keywords: [], tags: [] });
  expect(normalizeAdultContentFilters({ keywords: [' ', 'YY', 'ｙｙ', 1, ' 样例 '], tags: ['奇幻', ' 奇幻 '] }))
    .toEqual({ keywords: ['YY', '样例'], tags: ['奇幻'] });
});

it('默认屏蔽母子和父女标签，保留自定义配置和保存后的取消勾选', () => {
  const defaults = { keywords: [], tags: ['母子', '父女'] };
  expect(restoreAdultContentFilters(undefined)).toEqual(defaults);
  expect(restoreAdultContentFilters({ keywords: [], tags: [] })).toEqual(defaults);
  expect(restoreAdultContentFilters({ keywords: [], tags: ['奇幻'] })).toEqual({ keywords: [], tags: ['奇幻'] });
  expect(restoreAdultContentFilters({ keywords: [], tags: [], presetApplied: true })).toEqual({ keywords: [], tags: [] });
  const blocks = adultContentMatcher(defaults);
  expect(blocks({ ...item, hgMetadata: { tags: ['校园', '父女'] } })).toBe(true);
  expect(blocks({ ...item, hgMetadata: { tags: ['母子'] } })).toBe(true);
  expect(blocks({ ...item, name: '母子重逢', hgMetadata: { tags: ['家庭'] } })).toBe(false);
});
