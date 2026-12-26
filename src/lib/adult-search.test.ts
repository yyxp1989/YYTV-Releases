import { describe, expect, it } from 'vitest';
import { adultAnimeSearchMatcher, adultSearchMatcher, mergeAdultSearchHits } from './adult-search';
import { adultAnimeSourceTerms } from './adult-anime-aliases';

describe('H 统一搜索', () => {
  it('能匹配日文片名片段和归一化番号', () => {
    expect(adultSearchMatcher('これくらいしか娯楽がない')(['OVA田舎にはこれくらいしか娯楽がない ＃1'])).toBe(true);
    expect(adultSearchMatcher('XY-044')(['其他译名'], 'XY-44')).toBe(true);
  });

  it('交叉搜索中日文片名，显式指定集数时区分不同集', () => {
    expect(adultAnimeSourceTerms('これくらいしか娯楽がない')).toEqual(['乡下几乎没有娱乐活动', 'これくらいしか娯楽がない']);
    const match = adultAnimeSearchMatcher('OVA田舎にはこれくらいしか娯楽がない ＃1');
    expect(match(['乡下几乎没有娱乐活动'])).toBe(true);
    expect(match(['鄉下幾乎沒有娛樂活動 第1話'])).toBe(true);
    expect(match(['乡下几乎没有娱乐活动 第2集'])).toBe(false);
  });

  it('为同一个片目保留多个来源标签，并区分不同集数、分类和番号', () => {
    const base = { section: 'anime', title: '动画样本 #1', date: '2026-01-01' } as const;
    const results = mergeAdultSearchHits([
      { ...base, key: 'saved', ids: ['source:1'], origin: '片库' },
      { ...base, key: 'rank', ids: ['rank:1'], origin: '榜单' },
      { ...base, key: 'vod', ids: ['source:1'], origin: '源库' },
      { ...base, key: 'another-episode', ids: ['rank:2'], origin: '榜单', title: '动画样本 #2' },
      { ...base, key: 'different-category', ids: ['source:1'], origin: '源库', section: 'movie' },
      { ...base, key: 'number-a', ids: ['rank:a'], origin: '榜单', title: '独立版本', number: 'XY-44' },
      { ...base, key: 'number-b', ids: ['rank:b'], origin: '榜单', title: '独立版本', number: 'XY-45' },
    ]);
    expect(results.map(group => [group.key, [...group.origins]])).toEqual([
      ['saved', ['片库', '榜单', '源库']],
      ['another-episode', ['榜单']],
      ['different-category', ['源库']],
      ['number-a', ['榜单']],
      ['number-b', ['榜单']],
    ]);
  });
});
