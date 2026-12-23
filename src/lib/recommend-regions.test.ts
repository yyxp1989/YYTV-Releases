import { describe, expect, it } from 'vitest';
import { nativeRegionQueries, readRegionFilter, regionGroup, REGION_GROUPS } from './recommend-regions';
import { DEFAULT_CATALOG_FILTERS, readCatalogFilters, regionMatches } from './recommend-catalog';
import { doubanCatalogUrl } from './recommend-providers';
describe('local region groups', () => {
  it('exposes five groups, leaving the existing empty value as all regions', () => {
    expect(REGION_GROUPS).toEqual(['中国','欧美','日本','韩国','其他']);
    expect(readRegionFilter('')).toBe('');
    expect(regionMatches([], '')).toBe(true);
  });
  it('includes mainland, Hong Kong, Macao and Taiwan in China, without including other Asian countries', () => {
    for (const country of ['中国','中国大陆','中国香港','香港','中国台湾','台湾','中国澳门','澳门']) expect(regionMatches([country],'中国')).toBe(true);
    for (const country of ['日本','韩国','新加坡','马来西亚']) expect(regionMatches([country],'中国')).toBe(false);
  });
  it('groups Europe and the Americas while putting known nonmember countries in Other', () => {
    for (const country of ['美国','加拿大','英国','法国','德国','巴西','墨西哥']) expect(regionMatches([country],'欧美')).toBe(true);
    for (const country of ['印度','泰国','澳大利亚','新西兰','伊朗']) {
      expect(regionMatches([country],'其他')).toBe(true);expect(regionMatches([country],'欧美')).toBe(false);
    }
    expect(regionMatches(['日本'],'韩国')).toBe(false);
    expect(regionMatches(['日本'],'其他')).toBe(false);
  });
  it('does not misclassify unknown regions, and retains all applicable groups for coproductions', () => {
    for (const regions of [[],['未知'],['N/A']]) expect(regionMatches(regions,'其他')).toBe(false);
    expect(regionMatches(['美国','日本'],'欧美')).toBe(true);
    expect(regionMatches(['美国','日本'],'日本')).toBe(true);
  });
  it('migrates country preferences while preserving the other independent filters', () => {
    for (const [country,group] of [['美国','欧美'],['中国香港','中国'],['中国台湾','中国'],['韩国','韩国'],['日韩',''],['澳大利亚','其他'],['日本','日本']]) {
      expect(readCatalogFilters(new URLSearchParams({...DEFAULT_CATALOG_FILTERS,region:country,year:'2024',genre:'喜剧',minImdb:'7'}))).toMatchObject({region:group,year:'2024',genre:'喜剧',minImdb:'7'});
    }
    expect(()=>readRegionFilter('http://localhost')).toThrow();
  });
  it('maps China to Douban’s Chinese-language group and unions Bangumi countries instead of AND-ing them', () => {
    expect(new URL(doubanCatalogUrl('movie',{...DEFAULT_CATALOG_FILTERS,region:'中国'},0)).searchParams.get('tags')).toBe('华语');
    expect(nativeRegionQueries('bangumi','中国')).toEqual(['中国','中国香港','中国台湾']);
    expect(nativeRegionQueries('bangumi','欧美')).toContain('美国');
    expect(nativeRegionQueries('douban','其他')).toEqual(['印度','泰国','澳大利亚','']);
    expect(regionGroup('中国澳门')).toBe('中国');
    expect(nativeRegionQueries('douban','韩国')).toEqual(['韩国']);
    expect(nativeRegionQueries('bangumi','日本')).toEqual(['日本']);
    expect(regionMatches(['韩国'],'日本')).toBe(false);
    expect(regionMatches(['韩国'],'其他')).toBe(false);
  });
});
