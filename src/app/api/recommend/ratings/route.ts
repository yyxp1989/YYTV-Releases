import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { cachedRecommendationRatings, enrichRecommendationRatings } from '@/lib/recommend-ratings';
import type { RecommendItem } from '@/lib/recommend-catalog';

export const runtime = 'nodejs';
export async function POST(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  let body;
  try { body = await req.json(); } catch { return NextResponse.json({ error: '请求格式无效' }, { status: 400 }); }
  if (!body || !Array.isArray(body.items) || body.items.length > 60 || typeof body.includeImdb !== 'boolean') return NextResponse.json({ error: '每次最多补全 60 部影片' }, { status: 400 });
  if (body.cacheOnly !== undefined && typeof body.cacheOnly !== 'boolean') return NextResponse.json({ error: '缓存模式无效' }, { status: 400 });
  const items: RecommendItem[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw.id !== 'string' || raw.id.length > 100 || typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 200 || (raw.originalTitle !== undefined && (typeof raw.originalTitle !== 'string' || raw.originalTitle.length > 200)) || (raw.year !== undefined && (typeof raw.year !== 'string' || !/^(?:18|19|20)\d{2}$/.test(raw.year))) || (raw.doubanId !== undefined && (typeof raw.doubanId !== 'string' || !/^\d{1,12}$/.test(raw.doubanId))) || (raw.bangumiId !== undefined && (typeof raw.bangumiId !== 'string' || !/^\d{1,12}$/.test(raw.bangumiId)))) return NextResponse.json({ error: '影片身份信息无效' }, { status: 400 });
    items.push({ id: raw.id, title: raw.title, originalTitle: raw.originalTitle, year: raw.year, doubanId: raw.doubanId, bangumiId: raw.bangumiId, kind: 'movie', cover: '', regions: [], genres: [], providers: [] });
  }
  try { return NextResponse.json(body.cacheOnly ? await cachedRecommendationRatings(items) : await enrichRecommendationRatings(items, body.includeImdb, req.signal), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '评分暂不可用' }, { status: 502 }); }
}
