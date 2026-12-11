import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { ANIME_RANKING_LIMIT, fetchAnimeRanking } from '@/lib/anime-ranking';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const params = new URL(req.url).searchParams, raw = params.get('offset') || '0', offset = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(offset) || offset < 0 || offset >= ANIME_RANKING_LIMIT) return NextResponse.json({ error: '排行榜位置无效' }, { status: 400 });
  try { return NextResponse.json(await fetchAnimeRanking(offset, params.get('filterAdult') !== 'false')); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '热度排行榜暂不可用' }, { status: 502 }); }
}
