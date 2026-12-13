import { expect, it } from 'vitest';
import { SCREEN_DISCOVERY_SECTIONS, screenDiscoveryCharts, screenDiscoveryFilters, screenDiscoverySelection, screenDiscoveryUrl, uniqueScreenDiscoveryEntries, type ScreenDiscoveryEntry } from './screen-discovery';

it('provides different movie and TV columns without creating a new top-level variety category', () => {
  expect(SCREEN_DISCOVERY_SECTIONS.movie.map(section => section.id)).toEqual(['ranking', 'classics', 'hidden']);
  expect(SCREEN_DISCOVERY_SECTIONS.tv.map(section => section.id)).toEqual(['ranking', 'acclaimed', 'variety']);
  expect(screenDiscoveryCharts('movie').map(chart => chart.id)).toEqual(['douban_movie_weekly']);
  expect(screenDiscoveryCharts('tv').map(chart => chart.id)).toEqual(['douban_tv_chinese', 'douban_tv_global', 'douban_show_chinese', 'douban_show_global', 'baidu_teleplay']);
});

it('uses one normalized selection for links, defaults and malformed browser URLs', () => {
  expect(screenDiscoverySelection('movie')).toEqual({ section: 'ranking', chart: 'douban_movie_weekly' });
  expect(screenDiscoverySelection('tv', 'ranking', 'douban_show_global')).toEqual({ section: 'ranking', chart: 'douban_show_global' });
  expect(screenDiscoverySelection('movie', 'variety', 'douban_show_global')).toEqual({ section: 'ranking', chart: 'douban_movie_weekly' });
  expect(screenDiscoverySelection('tv', 'acclaimed', 'douban_show_global')).toEqual({ section: 'acclaimed' });
  expect(screenDiscoveryUrl('tv', 'ranking', 'douban_show_global')).toBe('/tv/discover?section=ranking&chart=douban_show_global');
  expect(screenDiscoveryUrl('movie', 'hidden')).toBe('/movie/discover?section=hidden');
});

it.each([
  ['movie', 'variety', undefined], ['tv', 'classics', undefined], ['movie', 'ranking', 'douban_show_chinese'], ['tv', 'ranking', 'douban_movie_weekly'], ['tv', 'variety', 'douban_show_global'],
] as const)('rejects category or chart conflicts in strict API validation: %s/%s/%s', (kind, section, chart) => {
  expect(() => screenDiscoverySelection(kind, section, chart, true)).toThrow();
});

it('builds independent, truthful source presets and does not retain mutable library filters', () => {
  const hidden = screenDiscoveryFilters('movie', 'hidden'), acclaimed = screenDiscoveryFilters('tv', 'acclaimed'), variety = screenDiscoveryFilters('tv', 'variety');
  expect(hidden).toMatchObject({ kind: 'movie', source: 'douban', year: '', region: '', genre: '', minDouban: '7', doubanTag: '冷门佳片' });
  expect(acclaimed).toMatchObject({ kind: 'tv', tvType: 'series', minDouban: '8', sort: 'douban', year: '', region: '' });
  expect(variety).toMatchObject({ kind: 'tv', tvType: 'variety', source: 'douban', year: '', region: '' });
  hidden.year = '1990';
  expect(screenDiscoveryFilters('movie', 'hidden').year).toBe('');
});

it('deduplicates stable subject IDs across pages while retaining the first source rank', () => {
  const row = (id: string, rank: number, doubanId?: string): ScreenDiscoveryEntry => ({ rank, item: { id, title: id, kind: 'movie', cover: '', providers: [], regions: [], genres: [], doubanId } });
  const entries = [row('a', 1, '123'), row('b', 2, '124'), row('other', 21, '123'), row('b', 22, '124')];
  expect(uniqueScreenDiscoveryEntries(entries)).toEqual(entries.slice(0, 2));
});
