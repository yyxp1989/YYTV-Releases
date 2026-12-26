import { expect, it, vi } from 'vitest';
import { inspectFollow } from './follow-check';
import { waitingAvailability, type FollowEntry } from './following';
import type { SearchResultItem, SourceConfig, VideoDetail } from './types';
const source: SourceConfig = { key:'a',name:'A',url:'https://cms.example/api' };
const candidate: SearchResultItem = { sourceKey:'a',sourceName:'A',vodId:'1',name:'剧集 第一季',year:'2026' };
const follow: FollowEntry = { id:'test',title:candidate.name,titleKey:'剧集第一季',year:'2026',kind:'tv',addedAt:1,newUpdate:false,availability:waitingAvailability() };
const detail = (labels:string[], year='2026'):VideoDetail => ({episodes:labels.map((_,index)=>`https://cdn.example/${index}.m3u8`),episodeLabels:labels,videoInfo:{title:candidate.name,year,typeName:'国产剧',sourceKey:'a',sourceName:'A'}});
it('uses the latest actual episode, bounds detail concurrency, and detects new episodes', async()=>{
 let active=0,max=0;
 const dependencies={search:vi.fn().mockResolvedValue({list:Array.from({length:6},(_,index)=>({...candidate,vodId:String(index)})),failures:[]}),detail:vi.fn().mockImplementation(async(item:SearchResultItem)=>{active++;max=Math.max(active,max);await new Promise(resolve=>setTimeout(resolve,3));active--;return detail(['第01集',`第0${Number(item.vodId)+2}集`,'第12集预告']);})};
 const result=await inspectFollow(follow,[source],dependencies);expect(result.availability.latestEpisode).toBe(7);expect(max).toBe(2);expect(result.newUpdate).toBe(true);
});
it('rejects another year, season, and unverified yearless result',async()=>{
 const dependencies={search:vi.fn().mockResolvedValue({list:[{...candidate,year:'1994'},{...candidate,name:'剧集 第二季'},{...candidate,vodId:'yearless',year:undefined}],failures:[]}),detail:vi.fn().mockResolvedValue(detail(['第01集'],''))};
 expect((await inspectFollow(follow,[source],dependencies)).availability.state).toBe('waiting');expect(dependencies.detail).toHaveBeenCalledTimes(1);
});
it('preserves known updates when all sources are temporarily unavailable',async()=>{
 const dependencies={search:vi.fn().mockResolvedValue({list:[],failures:[{sourceKey:'a',error:'offline'}]}),detail:vi.fn()};
 await expect(inspectFollow(follow,[source],dependencies)).rejects.toThrow('已保留上次更新结果');
});
it('keeps higher known episode progress when a healthy source regresses or removes the item',async()=>{
 const previous={...follow,availability:{...waitingAvailability(),state:'episodes' as const,latestEpisode:12,episodeCount:12}};
 const dependencies={search:vi.fn().mockResolvedValue({list:[candidate],failures:[]}),detail:vi.fn().mockResolvedValue(detail(['第01集']))};
 const result=await inspectFollow(previous,[source],dependencies);expect(result.availability.latestEpisode).toBe(12);expect(result.newUpdate).toBe(false);
});
it('keeps healthy updates when another candidate fails',async()=>{
 const dependencies={search:vi.fn().mockResolvedValue({list:[candidate,{...candidate,vodId:'broken'}],failures:[]}),detail:vi.fn().mockImplementation(async(item:SearchResultItem)=>{if(item.vodId==='broken')throw new Error('offline');return detail(['第01集']);})};
 const result=await inspectFollow(follow,[source],dependencies);expect(result.availability.latestEpisode).toBe(1);expect(result.checkError).toBeTruthy();
});
it('cancels promptly and does not report a successful check',async()=>{
 const controller=new AbortController();controller.abort();
 await expect(inspectFollow(follow,[source],{search:vi.fn().mockResolvedValue({list:[],failures:[]}),detail:vi.fn()},controller.signal)).rejects.toMatchObject({name:'AbortError'});
});
it('does not claim no-resource status when no selected sources exist',async()=>{await expect(inspectFollow(follow,[],{search:vi.fn(),detail:vi.fn()})).rejects.toThrow('没有已启用');});
it('combines actual source updates with verified season totals and detects completion as a new update',async()=>{
 const dependencies={search:vi.fn().mockResolvedValue({list:[candidate],failures:[]}),detail:vi.fn().mockResolvedValue(detail(['第12集'])),episodes:vi.fn().mockResolvedValue({totalEpisodes:24,totalSource:'douban'})};
 const first=await inspectFollow(follow,[source],dependencies);expect(first.availability).toMatchObject({latestEpisode:12,totalEpisodes:24,totalSource:'douban'});expect(first.availability.completed).toBeUndefined();
 dependencies.detail.mockResolvedValue(detail(['第24集']));const result=await inspectFollow({...follow,availability:first.availability,newUpdate:false},[source],dependencies);expect(result.availability.completed).toBe(true);expect(result.newUpdate).toBe(true);
});
it('checks movie/TV follows only against the general source group and keeps general anime backups', async () => {
  const anime: SourceConfig = { key: 'anime', name: '樱花动漫', url: 'https://anime.example/api' };
  for (const kind of ['movie', 'tv', 'anime'] as const) {
    const search = vi.fn().mockResolvedValue({ list: [], failures: [] });
    await inspectFollow({ ...follow, kind }, [source, anime], { search, detail: vi.fn() });
    expect(search.mock.calls[0][1]).toEqual(kind === 'anime' ? [source, anime] : [source]);
  }
});

it('uses an anime reference retained by a legacy follow and verifies its season and year', async () => {
  const ref = { ...candidate, name: '別名 第一季' };
  const entry = { ...follow, kind:'anime' as const, availability:{ ...waitingAvailability(), reference:ref } };
  const search = vi.fn(async (title:string) => ({ list:title===ref.name ? [ref] : [], failures:[] }));
  const info = detail(['第1话','第2话']);
  info.videoInfo.title = ref.name;
  const found = await inspectFollow(entry,[source],{search, detail:async()=>info});
  expect(search.mock.calls.map(args=>args[0])).toEqual([entry.title,ref.name]);
  expect(found.availability.latestEpisode).toBe(2);
  expect(found.newUpdate).toBe(true);
  info.videoInfo.year='2020';
  expect((await inspectFollow(entry,[source],{search,detail:async()=>info})).availability.state).toBe('waiting');
});

it('checks the confirmed anime source even if the primary name only finds an outdated mirror', async () => {
  const reference = { ...candidate, name: '別名 第一季', vodId: '2' };
  const entry = { ...follow, kind: 'anime' as const, availability: { ...waitingAvailability(), reference } };
  const result = await inspectFollow(entry, [source], {
    search: async () => ({ list: [candidate], failures: [] }),
    detail: async item => detail(item.vodId === '2' ? ['第1集', '第2集'] : ['第1集']),
  });
  expect(result.availability.latestEpisode).toBe(2);
});
