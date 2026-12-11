import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
vi.mock('./fetch-utils', () => ({ fetchUpstream: vi.fn() }));
let root: string, service: typeof import('./recommend-ratings'), upstream: typeof import('./fetch-utils')['fetchUpstream'];
const identity = { title: 'Example Season 1', year: '2024', kind: 'tv' as const, doubanId: '123' };
const description = (total = '24', title = identity.title, year = identity.year) => `<td>片名</td><td>${title}</td><td>首播</td><td>${year}-01-01</td><td>集数</td><td>${total}</td><td>IMDb</td><td>tt1234567</td>`;
beforeEach(async () => { vi.resetModules(); root = await fs.mkdtemp(path.join(os.tmpdir(),'yytv-episodes-')); vi.stubEnv('LIBRETV_METADATA_DIR',root); upstream=(await import('./fetch-utils')).fetchUpstream; vi.mocked(upstream).mockReset().mockResolvedValue(Response.json({html:description()})); service=await import('./recommend-ratings'); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root,{recursive:true,force:true}); });
it('automatically fetches a verified season total once, persists it and restores it across server restart', async () => {
  expect(await service.followEpisodeMetadata(identity)).toEqual({totalEpisodes:24,totalSource:'douban'}); expect(upstream).toHaveBeenCalledTimes(1);
  await service.followEpisodeMetadata(identity); expect(upstream).toHaveBeenCalledTimes(1); vi.resetModules(); service=await import('./recommend-ratings'); expect(await service.followEpisodeMetadata(identity)).toEqual({totalEpisodes:24,totalSource:'douban'}); expect(upstream).toHaveBeenCalledTimes(1);
});
it.each([['Another Season','2024'],[identity.title,'1994']])('does not attach another title or year (%s, %s)',async (title,year)=>{vi.mocked(upstream).mockResolvedValue(Response.json({html:description('24',title,year)})); expect(await service.followEpisodeMetadata(identity)).toEqual({});});
it('finds a unique exact season and year when the follow has no Douban ID',async()=>{
  vi.mocked(upstream).mockImplementation(async url=>url.includes('subject_suggest')?Response.json([{id:'123',title:identity.title,year:identity.year,type:'tv'}]):Response.json({html:description()}));
  expect(await service.followEpisodeMetadata({...identity,doubanId:undefined})).toEqual({totalEpisodes:24,totalSource:'douban'});
});
it('uses a bounded IMDb metadata fallback but does not count a multi-season show as one season',async()=>{
  vi.mocked(upstream).mockImplementation(async url=>url.includes('imdb.com')?new Response(`<script type="application/ld+json">${JSON.stringify({'@type':'TVSeries',url:'https://www.imdb.com/title/tt1234567/',datePublished:'2024',numberOfSeasons:1,numberOfEpisodes:12})}</script>`):Response.json({html:description('')}));
  expect(await service.followEpisodeMetadata(identity)).toEqual({totalEpisodes:12,totalSource:'imdb'});
});
it('does not block follow checks or repeatedly query an unavailable endpoint',async()=>{vi.mocked(upstream).mockRejectedValue(new Error('offline')); expect(await service.followEpisodeMetadata(identity)).toEqual({});expect(await service.followEpisodeMetadata(identity)).toEqual({});expect(upstream).toHaveBeenCalledTimes(1);});
