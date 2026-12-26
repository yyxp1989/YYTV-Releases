import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { RECOMMEND_CATEGORIES } from '@/lib/recommend-catalog';
import { fetchFeaturedRecommendations } from '@/lib/recommend-featured';
import { rememberCatalogRatings } from '@/lib/recommend-ratings';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  const kind = new URL(req.url).searchParams.get('kind');
  const category = RECOMMEND_CATEGORIES.find((entry) => entry.id === kind);
  if (!category) return NextResponse.json({ error: '热门分类无效' }, { status: 400 });
  try {
    const result = await fetchFeaturedRecommendations(category.id);
    try { await rememberCatalogRatings(result.items); } catch { /* Cached scores must not prevent browsing. */ }
    return NextResponse.json(result);
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '热门内容暂不可用' }, { status: 502 }); }
}
