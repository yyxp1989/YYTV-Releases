import { beforeEach, it, expect, vi } from 'vitest';
import { fetchRecommendationCatalog } from './recommend-providers';
import { DEFAULT_CATALOG_FILTERS } from './recommend-catalog';
import { fetchUpstream } from './fetch-utils';
import { fetchHotList } from './douban-weekly';
import { BEFORE_1990 } from './recommend-filters';
vi.mock('./fetch-utils',()=>({fetchUpstream:vi.fn(),getCache:vi.fn(),setCache:vi.fn()}));
vi.mock('./douban-weekly',()=>({fetchHotList:vi.fn()}));
beforeEach(()=>vi.clearAllMocks());
it.each(['movie', 'tv', 'anime'] as const)('unions native pre-1990 decades for %s, preserving pagination and excluding leaks', async (kind) => {
 const queried: { type: string; tag: string; start: string }[] = [];
 let active = 0, max = 0;
 const years: Record<string, string> = { '80年代': '1989', '70年代': '1975', '60年代': '1965', '更早': '1939' };
 vi.mocked(fetchUpstream).mockImplementation(async (input) => {
  const url = new URL(input), tag = url.searchParams.get('tags')!.split(',').at(-1)!;
  const type = url.pathname.includes('/tv/') ? 'tv' : 'movie';
  queried.push({ type, tag, start: url.searchParams.get('start')! });
  active++; max = Math.max(max, active); await new Promise(resolve => setTimeout(resolve, 2)); active--;
  const items = Array.from({ length: 20 }, (_, i) => ({ id: i === 0 ? '999' : String(+years[tag] * 100 + i), title: i === 0 ? '共享老片' : `${tag} ${i}`, year: i === 19 ? '1990' : years[tag], card_subtitle: `${years[tag]} / 日本 / ${kind === 'anime' ? '动画' : '剧情'}`, type }));
  return new Response(JSON.stringify({ items, total: 60 }));
 });
 const filters = { ...DEFAULT_CATALOG_FILTERS, kind, tvType: kind === 'tv' ? 'series' as const : '' as const, source: 'douban' as const, year: BEFORE_1990 };
 for (const start of [0, 20]) {
  const result = await fetchRecommendationCatalog(filters, start);
  expect(result.nextStart).toBe(start + 20);
  expect(new Set(result.items.map(item => item.year))).toEqual(new Set(['1989', '1975', '1965', '1939']));
  expect(result.items.every(item => item.kind === kind && +item.year! < 1990)).toBe(true);
  expect(result.items.filter(item => item.id === 'douban:999')).toHaveLength(1);
 }
 expect(queried.map(query => query.tag)).not.toContain(BEFORE_1990);
 for (const type of kind === 'anime' ? ['tv', 'movie'] : [kind]) for (const start of ['0', '20']) {
  expect(queried.filter(query => query.type === type && query.start === start).map(query => query.tag)).toEqual(Object.keys(years));
 }
 expect(max).toBeLessThanOrEqual(kind === 'anime' ? 6 : 3);
});
it('retains healthy decades when one decade fails and reports the failed query', async () => {
 vi.mocked(fetchUpstream).mockImplementation(async (input) => {
  const tag = new URL(input).searchParams.get('tags');
  if (tag === '70年代') throw new Error('temporary outage');
  return new Response(JSON.stringify({ items: [{ id: '12', title: '老电影', year: '1989', card_subtitle: '1989 / 日本 / 剧情' }], total: 1 }));
 });
 const result = await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, source: 'douban', year: BEFORE_1990 }, 0);
 expect(result.items).toHaveLength(1);
 expect(result.feeds[0].error).toContain('70年代：temporary outage');
});
it('queries the early Bangumi date range and excludes boundary/unknown-year responses', async () => {
 vi.mocked(fetchUpstream).mockImplementation(async (_url, options) => {
  expect(JSON.parse(options!.body as string).filter.air_date).toEqual(['>=1895-01-01', '<1990-01-01']);
  return new Response(JSON.stringify({ data: [{ id: 1, name: '老动画', date: '1989-12-31' }, { id: 2, name: '1990动画', date: '1990-01-01' }, { id: 3, name: '未知年份' }], total: 3 }));
 });
 const result = await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind: 'anime', source: 'bangumi', year: BEFORE_1990 }, 0);
 expect(result.items.map(item => item.id)).toEqual(['bangumi:1']);
});
it('keeps a healthy chart visible when native Douban fails and reports the actual failed boundary',async()=>{
 vi.mocked(fetchUpstream).mockRejectedValue(new Error('Douban unavailable'));
 vi.mocked(fetchHotList).mockResolvedValue([{id:'7',title:'仍可浏览',cover:'',rating:'8',category:'2026 / 中国大陆 / 剧情 / a'}]);
 const result=await fetchRecommendationCatalog({...DEFAULT_CATALOG_FILTERS},0);
 expect(result.items).toHaveLength(1);expect(result.items[0]).toMatchObject({year:'2026',doubanRating:8,providers:['hot-list']});
 expect(result.feeds.find(x=>x.id==='douban-movie')).toMatchObject({error:'Douban unavailable'});
});
it('does not pretend a total upstream failure is an empty successful catalog',async()=>{
 vi.mocked(fetchUpstream).mockRejectedValue(new Error('offline'));vi.mocked(fetchHotList).mockRejectedValue(new Error('offline'));
 await expect(fetchRecommendationCatalog({...DEFAULT_CATALOG_FILTERS},0)).rejects.toThrow('offline');
});
it('limits quarter/format filters to the provider that actually supplies them',async()=>{
 vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({data:[{id:1,name_cn:'历史新番',date:'2024-04-02',platform:'TV',meta_tags:['TV','日本','恋爱'],rating:{score:7.2}}],total:1})));
 const result=await fetchRecommendationCatalog({...DEFAULT_CATALOG_FILTERS,kind:'anime',year:'2024',quarter:'2',format:'TV'},0);
 expect(result.items).toHaveLength(1);expect(result.feeds.map(x=>x.id)).toEqual(['bangumi']);expect(fetchHotList).not.toHaveBeenCalled();
});
it('unions grouped Bangumi countries with at most three simultaneous requests and removes duplicates',async()=>{
 let active=0,max=0;const queried:string[][]=[];
 vi.mocked(fetchUpstream).mockImplementation(async(_url,options)=>{
  active++;max=Math.max(max,active);
  const body=JSON.parse(options!.body as string);const tags=body.filter.meta_tags||[];queried.push(tags);
  await new Promise(resolve=>setTimeout(resolve,5));active--;
  const data=tags.includes('美国')?[{id:1,name:'American anime',date:'2024-01-01',meta_tags:['美国','TV']}]:tags.includes('法国')?[{id:2,name:'French anime',date:'2024-01-01',meta_tags:['法国','TV']}]:[];
  return new Response(JSON.stringify({data,total:data.length}));
 });
 const result=await fetchRecommendationCatalog({...DEFAULT_CATALOG_FILTERS,kind:'anime',source:'bangumi',region:'欧美',year:'2024'},0);
 expect(result.items.map(x=>x.id)).toEqual(['bangumi:1','bangumi:2']);expect(max).toBeLessThanOrEqual(3);
 expect(queried.every(tags=>tags.length===1)).toBe(true);expect(queried).toContainEqual(['美国']);expect(queried).toContainEqual(['法国']);
});
it('queries the real country filters for Other and includes additional countries from a broad page',async()=>{
 const queried:string[]=[];
 vi.mocked(fetchUpstream).mockImplementation(async(url)=>{
  const region=JSON.parse(new URL(url).searchParams.get('selected_categories')!).地区;queried.push(region);
  const countries=region==='韩国'?['韩国']:region==='澳大利亚'?['澳大利亚']:region===''?['伊朗','美国']:[];
  return new Response(JSON.stringify({items:countries.map(country=>({id:String(country.split('').reduce((sum,c)=>sum+c.charCodeAt(0),0)),title:country,year:'2024',card_subtitle:`2024 / ${country} / 剧情 / a`})),total:countries.length}));
 });
 const result=await fetchRecommendationCatalog({...DEFAULT_CATALOG_FILTERS,source:'douban',region:'其他',year:'2024'},0);
 expect(result.items.map(x=>x.regions[0])).toEqual(['澳大利亚','伊朗']);expect(queried).not.toContain('其他');
});

it.each(['douban','bangumi'] as const)('queries Japan and Korea independently for %s',async(provider)=>{
 const queried:string[]=[];
 vi.mocked(fetchUpstream).mockImplementation(async(url,options)=>{
  const region=provider==='douban'?JSON.parse(new URL(url).searchParams.get('selected_categories')!).地区:JSON.parse(options!.body as string).filter.meta_tags[0];queried.push(region);
  return new Response(JSON.stringify(provider==='douban'?{items:[{id:region==='日本'?'1001':'1002',title:region,year:'2024',card_subtitle:`2024 / ${region} / 剧情 / a`}],total:1}:{data:[{id:region==='日本'?1:2,name:region,date:'2024-01-01',meta_tags:[region]}],total:1}));
 });
 for (const region of ['日本','韩国']) {
  const result=await fetchRecommendationCatalog({...DEFAULT_CATALOG_FILTERS,kind:provider==='douban'?'movie':'anime',source:provider,region,year:'2024'},0);
  expect(result.items.map(x=>x.regions[0])).toEqual([region]);
 }
 expect(queried).toEqual(['日本','韩国']);
});

it.each(['anime', 'movie', 'tv'] as const)('fetches only charts that can contain the requested %s category', async (kind) => {
 vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({ items: [], data: [], total: 0 })));
 vi.mocked(fetchHotList).mockResolvedValue([]);
 await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind, source: 'hot-list' }, 0);
 expect(vi.mocked(fetchHotList).mock.calls.map(([id])=>id)).toEqual(kind==='tv'?['douban_tv_chinese','douban_tv_global','douban_show_chinese','douban_show_global','baidu_teleplay']:['douban_movie_weekly']);
 expect(fetchUpstream).not.toHaveBeenCalled();
});
it('uses only Bangumi for a native anime genre, without fetching unusable Douban or charts', async () => {
 vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 1, name: '机战动画', date: '2024-04-01', meta_tags: ['机战'] }], total: 1 })));
 const result = await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind: 'anime', genre: '机战' }, 0);
 expect(result.feeds.map(feed=>feed.id)).toEqual(['bangumi']); expect(result.items).toHaveLength(1);
 expect(fetchUpstream).toHaveBeenCalledTimes(1); expect(fetchHotList).not.toHaveBeenCalled();
});
it('uses the matching calendar day before deduplication and ignores invalid weekday buckets', async () => {
 const subject = { id: 9, name: '一周两次播出', air_date: '2024-04-01', rating: { score: 8 } };
 vi.mocked(fetchUpstream).mockResolvedValue(new Response(JSON.stringify([{ weekday:{id:1}, items:[subject] }, { weekday:{id:5}, items:[subject] }, { weekday:{id:8}, items:[{...subject,id:10}] }])));
 const result = await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind:'anime', mode:'calendar', weekday:'5' }, 0);
 expect(result.feeds.map(feed=>feed.id)).toEqual(['bangumi']); expect(result.items).toHaveLength(1);
 expect(result.items[0]).toMatchObject({ id:'bangumi:9', weekday:5 }); expect(fetchHotList).not.toHaveBeenCalled();
 expect(vi.mocked(fetchUpstream).mock.calls[0][0]).toBe('https://api.bgm.tv/calendar');
});
it('does not make upstream calls for a source/category conflict even through a direct provider call', async () => {
 await expect(fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind:'tv', tvType:'series', source:'hot-list', hotList:'douban_show_chinese' }, 0)).rejects.toThrow('不匹配');
 expect(fetchUpstream).not.toHaveBeenCalled(); expect(fetchHotList).not.toHaveBeenCalled();
});
it('uses regional Bangumi heat charts before Douban, merging scores and preserving the cursor', async () => {
  const regions: string[] = [];
  vi.mocked(fetchUpstream).mockImplementation(async (input, init) => {
    const url = new URL(input);
    if (url.hostname !== 'api.bgm.tv') return Response.json({ items: [
      { id: '888', title: '其他国漫', card_subtitle: '2026 / 中国大陆 / 动画' },
      { id: '999', title: '日本作品0', card_subtitle: '2026 / 日本 / 动画', rating: { value: 8.8 } },
    ] });
    const body = JSON.parse(String(init?.body));
    const region = body.filter.meta_tags?.[0] || '法国';
    regions.push(region);
    expect(body.sort).toBe('heat');
    expect(url.searchParams.get('offset')).toBe('20');
    return Response.json({ total: 60, data: Array.from({ length: 20 }, (_, i) => ({
      id: (region === '日本' ? 100 : region === '中国' ? 200 : 300) + i, name_cn: region + '作品' + i, date: '2026-01-01', meta_tags: [region],
    })) });
  });
  const response = await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind: 'anime' }, 20);
  expect(regions.sort()).toEqual(['中国', '日本', '法国'].sort());
  expect(response.items[0]).toMatchObject({ id: 'bangumi:100', doubanRating: 8.8 });
  expect(response.items.every(item => item.bangumiId)).toBe(true);
  expect(response.nextStart).toBe(40);
  expect(fetchHotList).not.toHaveBeenCalled();
});
it('retries a transport failure once for the affected Bangumi heat chart', async () => {
  let attempts = 0;
  vi.mocked(fetchUpstream).mockImplementation(async (input, init) => {
    if (!input.includes('api.bgm.tv')) return Response.json({ items: [] });
    const { filter } = JSON.parse(String(init?.body));
    if (filter.meta_tags?.[0] !== '中国') return Response.json({ data: [] });
    if (++attempts === 1) throw new Error('timeout');
    return Response.json({ data: [{ id: 9, name_cn: '新作', meta_tags: ['中国'] }] });
  });
  const response = await fetchRecommendationCatalog({ ...DEFAULT_CATALOG_FILTERS, kind: 'anime' }, 0);
  expect(attempts).toBe(2);
  expect(response.items.map(item => item.id)).toEqual(['bangumi:9']);
});
