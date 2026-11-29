import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { readCatalogFilters } from '@/lib/recommend-catalog';
import { pageOffset } from '@/lib/recommend-filters';
import { fetchRecommendationCatalog } from '@/lib/recommend-providers';
import { rememberCatalogRatings } from '@/lib/recommend-ratings';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  let filters, start;
  try { const sp = new URL(req.url).searchParams; filters = readCatalogFilters(sp); start = pageOffset(sp); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '筛选条件无效' }, { status: 400 }); }
  try {
    const result = await fetchRecommendationCatalog(filters, start);
    try { await rememberCatalogRatings(result.items); } catch { /* A full disk must not hide an otherwise available catalog. */ }
    return NextResponse.json(result);
  }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '推荐内容暂不可用' }, { status: 502 }); }
}
