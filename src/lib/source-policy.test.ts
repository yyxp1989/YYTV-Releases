import { describe, expect, it } from 'vitest';
import { animeAdapter, isAnimeEpisodeReference, isAnimeOnlySource, sourcesForKind } from './source-policy';
import type { SourceConfig } from './types';
const general: SourceConfig = { key: 'general', name: '暴风资源', url: 'https://bfzyapi.com/api.php/provide/vod' };
const anime: SourceConfig[] = [
  { key: 'xifan', name: '改过名字的站', url: 'https://api.xifanacg.com', preferred: true },
  { key: '2k', name: '2k动漫', url: 'https://www.2kdm.com', preferred: true },
  { key: 'sakura', name: '樱花动漫', url: 'https://some-anime.example/api' },
  { key: 'manual', name: '手动来源', url: 'https://another.example/api', scope: 'anime' },
];
describe('anime-only source groups', () => {
  it('movie, TV and unscoped searches exclude anime-only sources; anime keeps general backups', () => {
    for (const kind of ['movie', 'tv', undefined]) expect(sourcesForKind([general, ...anime], kind)).toEqual([general]);
    expect(sourcesForKind([general, ...anime], 'anime')).toEqual([anime[0], anime[1], general, anime[2], anime[3]]);
  });
  it('old source names and known hosts are scoped without marking similarly named general CMS sources', () => {
    anime.forEach(source => expect(isAnimeOnlySource(source)).toBe(true));
    expect(isAnimeOnlySource({ ...general, name: '樱花资源' })).toBe(false);
    expect(animeAdapter({ url: 'https://untrusted.example', name: '稀饭动漫' } as SourceConfig)).toBeUndefined();
  });
  it('sorts only by editable preference, without granting known anime hosts an implicit priority', () => {
    const ordinaryAnime = anime.map(source => ({ ...source, preferred: false }));
    expect(sourcesForKind([general, ...ordinaryAnime], 'anime')).toEqual([general, ...ordinaryAnime]);
    const preferredGeneral = { ...general, preferred: true };
    for (const kind of ['movie', 'tv', 'anime']) expect(sourcesForKind([general, ...anime, preferredGeneral], kind)[0]).toEqual(kind === 'anime' ? anime[0] : preferredGeneral);
    expect(sourcesForKind([anime[0], general], 'movie')).toEqual([general]);
  });
  it('only fixed canonical HTTPS episode references enter the resolver', () => {
    expect(isAnimeEpisodeReference('https://next.xifanacg.com/anime/26/play/123')).toBe(true);
    expect(isAnimeEpisodeReference('https://www.2kdm.com/vodplay/2383-2-1.html')).toBe(true);
    for (const value of ['http://www.2kdm.com/vodplay/1-2-3.html', 'https://www.2kdm.com.evil.test/vodplay/1-2-3.html', 'https://user:pass@www.2kdm.com/vodplay/1-2-3.html', 'https://www.2kdm.com:444/vodplay/1-2-3.html', 'https://www.2kdm.com/vodplay/1-2-3.html?redirect=evil', 'https://cdn.example/movie.mp4']) expect(isAnimeEpisodeReference(value)).toBe(false);
  });
});
