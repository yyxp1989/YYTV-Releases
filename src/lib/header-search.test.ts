import { describe, expect, it } from 'vitest';
import { headerSearchHref } from './header-search';

const base = 'https://libretv.localhost';
const url = (href: string) => new URL(href, base);

describe('清空顶栏搜索', () => {
  it.each(['movie', 'tv', 'anime'])('保留影视分类 %s', kind => {
    const search = headerSearchHref(url('/?kind=' + kind), '测试');
    expect(url(search).searchParams.get('kind')).toBe(kind);
    expect(headerSearchHref(url(search), '')).toBe('/?kind=' + kind);
  });

  it.each(['/movie/discover?section=ranking', '/tv/discover?section=ranking&chart=douban', '/anime/schedule?day=5', '/anime/ranking'])('恢复原栏目 %s', origin => {
    const search = headerSearchHref(url(origin), '甲');
    const second = headerSearchHref(url(search), '乙');
    expect(headerSearchHref(url(second), '')).toBe(origin);
  });

  it('保留图书馆浏览页、漫画源和分类', () => {
    const origin = '/library?section=comic&view=sources&source=a&category=3&genre=冒险';
    const search = headerSearchHref(url(origin), '书名');
    expect(url(search).searchParams.get('section')).toBe('comic');
    expect(url(search).searchParams.get('source')).toBeNull();
    expect(url(headerSearchHref(url(search), '')).searchParams.toString()).toBe(url(origin).searchParams.toString());
  });

  it('原著直达搜索清空后保留回到短剧的入口', () => {
    const search = url('/library?section=web&q=书名&author=作者&original=123&fromDrama=567');
    expect(headerSearchHref(search, '')).toBe('/library?section=web&fromDrama=567');
  });

  it('拒绝离开 YYTV 或跳到非浏览路径的返回地址', () => {
    for (const address of ['https://example.com/library', '//example.com/movie/discover', '/watch', '/library']) {
      const search = url('/?kind=movie&s=测试');
      search.searchParams.set('searchFrom', address);
      expect(headerSearchHref(search, '')).toBe('/?kind=movie');
    }
  });
});
