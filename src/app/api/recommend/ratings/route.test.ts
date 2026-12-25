import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { POST } from './route';
import { guardRequest } from '@/lib/api-guard';
import { cachedRecommendationRatings, enrichRecommendationRatings } from '@/lib/recommend-ratings';
vi.mock('@/lib/api-guard', () => ({guardRequest:vi.fn(() => null)}));
vi.mock('@/lib/recommend-ratings', () => ({cachedRecommendationRatings:vi.fn(async () => ({items:[],warnings:[]})),enrichRecommendationRatings:vi.fn(async () => ({items:[],warnings:[]}))}));
const request=(body:unknown) => new Request('https://app.test/api/recommend/ratings',{method:'POST',body:JSON.stringify(body)});
beforeEach(() => vi.clearAllMocks());
it('authenticates before metadata or dataset requests', async () => {
  vi.mocked(guardRequest).mockReturnValueOnce(new NextResponse('Unauthorized',{status:401}));
  expect((await POST(request({}))).status).toBe(401); expect(enrichRecommendationRatings).not.toHaveBeenCalled();
});
it('rejects null, oversized batches, arbitrary network targets and invalid identities', async () => {
  const valid={id:'douban:1292052',title:'肖申克的救赎',year:'1994',doubanId:'1292052'};
  for(const body of [null,{items:Array(61).fill(valid),includeImdb:true},{items:[{...valid,doubanId:'http://localhost'}],includeImdb:true},{items:[{...valid,year:{}}],includeImdb:true}]) expect((await POST(request(body))).status).toBe(400);
  expect(enrichRecommendationRatings).not.toHaveBeenCalled();
});
it('returns actual independent score fields for a valid batch', async () => {
  vi.mocked(enrichRecommendationRatings).mockResolvedValueOnce({items:[{id:'douban:1292052',doubanRating:9.7,imdbId:'tt0111161',imdbRating:9.3}],warnings:[]});
  const response=await POST(request({items:[{id:'douban:1292052',title:'肖申克的救赎',year:'1994',doubanId:'1292052'}],includeImdb:true}));
  expect(await response.json()).toMatchObject({items:[{doubanRating:9.7,imdbRating:9.3,imdbId:'tt0111161'}]});
});

it('serves persisted scores without any enrichment or outbound lookup', async () => {
  vi.mocked(cachedRecommendationRatings).mockResolvedValueOnce({items:[{id:'bangumi:1',imdbRating:8.3,imdbState:'ready'}],warnings:[]});
  const response=await POST(request({items:[{id:'bangumi:1',title:'动画',year:'2024',bangumiId:'1'}],includeImdb:true,cacheOnly:true}));
  expect(response.status).toBe(200); expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toMatchObject({items:[{imdbRating:8.3}]});
  expect(enrichRecommendationRatings).not.toHaveBeenCalled();
  expect(cachedRecommendationRatings).toHaveBeenCalledWith([expect.objectContaining({bangumiId:'1'})]);
});
it('rejects invalid cache mode and Bangumi identity', async () => {
  for (const extra of [{cacheOnly:'true'},{bangumiId:'https://localhost'}]) {
    const {cacheOnly,...identity}=extra;
    expect((await POST(request({items:[{id:'x',title:'x',...identity}],includeImdb:true,...(cacheOnly ? {cacheOnly} : {})}))).status).toBe(400);
  }
});
