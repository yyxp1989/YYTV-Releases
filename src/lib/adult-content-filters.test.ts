import { expect, it } from 'vitest';
import { adultContentMatcher, normalizeAdultContentFilters, restoreAdultContentFilters } from './adult-content-filters';
import { adultItemTags, adultJavDbTagDirectories, adultMediaTagGroups, adultSectionOf, adultTagSearchKeys, displayAdultTags, matchesAdultCatalogTags } from './adult-catalog';
import snapshot from './data/javdb-tag-directory.json';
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

it('H 影片、动漫和短剧均可按 CMS 题材匹配', () => {
  const cms = { ...item, typeName: '影片', hgMetadata: undefined, cmsMetadata: { tags: ['冒险', 'ＡＢＣ'] } };
  expect(adultSectionOf(cms)).toBe('movie');
  expect(adultSectionOf({ ...cms, typeName: '其他', cmsMetadata: { tags: ['动画'] } })).toBe('anime');
  expect(adultSectionOf({ ...cms, typeName: '短剧', totalEpisodes: 1 })).toBe('short');
  expect(adultItemTags({ ...cms, typeName: '短剧' })).toEqual(['冒险', 'ＡＢＣ']);
  expect(adultContentMatcher({ keywords: [], tags: ['abc'] })(cms)).toBe(true);
  expect(adultContentMatcher({ keywords: ['险'], tags: [] })(cms)).toBe(true);
});

it('中日英别名共用中文显示与屏蔽规则，保留源标签', () => {
  const sourceTags = [' ＢＩＧ  ＢＲＥＡＳＴＳ ', 'large breasts', 'huge breasts', 'housewives', 'milf', 'hitozuma', '原始标签'];
  const anime = { ...item, hgMetadata: undefined, cmsMetadata: { tags: sourceTags } };
  expect(displayAdultTags(adultItemTags(anime))).toEqual(['巨乳', '超乳', '家庭主妇', '熟女', '人妻', '原始标签']);
  expect(adultItemTags(anime)).toEqual(sourceTags);
  expect(adultTagSearchKeys('巨乳')).toContain('large breasts');
  expect(normalizeAdultContentFilters({ tags: ['large breasts', '巨乳'] }).tags).toEqual(['large breasts']);
  expect(adultContentMatcher({ keywords: [], tags: ['巨乳'] })(anime)).toBe(true);
  expect(adultContentMatcher({ keywords: ['家 庭', 'housew'], tags: [] })(anime)).toBe(true);
  expect(adultContentMatcher({ keywords: ['超乳'], tags: [] })(anime)).toBe(true);
  const film = { ...item, cmsMetadata: { tags: ['巨乳'] } };
  expect(adultContentMatcher({ keywords: ['large'], tags: [] })(film)).toBe(true);
  expect(adultContentMatcher({ keywords: [], tags: ['big breasts'] })(film)).toBe(true);
  expect(adultContentMatcher({ keywords: [], tags: ['huge breasts'] })(film)).toBe(false);
  expect(adultContentMatcher({ keywords: [], tags: ['人妻'] })({ ...item, cmsMetadata: { tags: ['milf', 'housewives'] } })).toBe(false);
});

it('片库标签筛选同时匹配所有已选标签，复用同义词规则', () => {
  expect(matchesAdultCatalogTags(['fantasy', 'school life'], ['奇幻', '校园'])).toBe(true);
  expect(matchesAdultCatalogTags(['fantasy'], ['奇幻', '校园'])).toBe(false);
  expect(matchesAdultCatalogTags([], [])).toBe(true);
});

it('用 JavDB 本地目录统一旧标签并按影片和动漫分别分组', () => {
  expect(displayAdultTags(['Glasses', 'メガネ', '眼鏡', 'SF', '寫實', '未识别タグ']))
    .toEqual(['眼镜', '科幻', '写实', '未识别タグ']);
  expect(adultMediaTagGroups('movie', ['Glasses', 'メガネ', '巨乳', 'Horror'], ['censored:c3:3']))
    .toEqual([{ name: '服装', tags: ['眼镜'] }, { name: '体型', tags: ['巨乳'] }, { name: '类别', tags: ['恐怖'] }]);
  expect(adultMediaTagGroups('anime', ['Horror', 'fantasy'], ['censored:c7:253']))
    .toEqual([{ name: '主题', tags: ['恐怖', '奇幻'] }]);
  const film = { ...item, hgMetadata: { tags: ['Glasses', '校服'] } };
  expect(adultContentMatcher({ keywords: ['眼鏡'], tags: [] })(film)).toBe(true);
  expect(matchesAdultCatalogTags(['Glasses', 'メガネ'], ['眼镜'])).toBe(true);
});

it('新增全 H 默认标签并保留旧的自定义配置和新版取消勾选', () => {
  const defaults = { keywords: [], tags: ['母子', '父女', '轮乱', '乱伦'] };
  expect(restoreAdultContentFilters(undefined)).toEqual(defaults);
  expect(restoreAdultContentFilters({ keywords: [], tags: [] })).toEqual(defaults);
  expect(restoreAdultContentFilters({ keywords: [], tags: ['奇幻'] })).toEqual({ keywords: [], tags: ['轮乱', '乱伦', '奇幻'] });
  expect(restoreAdultContentFilters({ keywords: [], tags: [], presetApplied: true })).toEqual({ keywords: [], tags: ['轮乱', '乱伦'] });
  expect(restoreAdultContentFilters({ keywords: [], tags: [], presetVersion: 2 })).toEqual({ keywords: [], tags: [] });
  const blocks = adultContentMatcher(defaults);
  expect(blocks({ ...item, hgMetadata: { tags: ['校园', '父女'] } })).toBe(true);
  expect(blocks({ ...item, hgMetadata: { tags: ['母子'] } })).toBe(true);
  for (const typeName of ['短剧', '影片', '动漫']) {
    expect(blocks({ ...item, typeName, cmsMetadata: { tags: ['轮乱'] } })).toBe(true);
    expect(blocks({ ...item, typeName, hgMetadata: { tags: ['乱伦'] } })).toBe(true);
  }
  expect(blocks({ ...item, name: '母子重逢', hgMetadata: { tags: ['家庭'] } })).toBe(false);
});

it('保留 JavDB 快照五类的标签分组，并允许保存全量屏蔽选择', () => {
  const { movie, anime } = adultJavDbTagDirectories;
  expect(movie.map(directory => directory.name)).toEqual(['有码', '无码', '欧美', 'FC2']);
  expect(anime.map(directory => directory.name)).toEqual(['动漫']);
  const directories = [...movie, ...anime];
  const catalogIds = ['censored', 'uncensored', 'western', 'fc2', 'anime'] as const;
  for (const [index, catalog] of catalogIds.entries()) {
    const tagGroups = snapshot.catalogs[catalog].filter(group => !['c9', 'c10', 'c11'].includes(group.code));
    expect(directories[index].groups).toEqual(tagGroups.map(group => ({
      name: group.name,
      tags: displayAdultTags(group.tags.map(([, label]) => label)),
    })));
  }
  const allTags = [...new Set(directories.flatMap(directory => directory.groups.flatMap(group => group.tags)))];
  expect(allTags.length).toBeGreaterThan(500);
  expect(normalizeAdultContentFilters({ tags: allTags }).tags).toHaveLength(allTags.length);
  expect(matchesAdultCatalogTags(['幻想'], ['奇幻'])).toBe(true);
  expect(adultContentMatcher({ keywords: [], tags: ['奇幻'] })({ name: '样例', cmsMetadata: { tags: ['幻想'] } })).toBe(true);
});
