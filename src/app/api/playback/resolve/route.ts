import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { resolveAnimeEpisode } from '@/lib/anime-provider';
import { isAnimeEpisodeReference } from '@/lib/source-policy';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  try {
    const body = await req.json();
    if (body?.kind !== 'anime' || typeof body?.url !== 'string' || !isAnimeEpisodeReference(body.url)) return NextResponse.json({ error: '此播放源仅用于动漫' }, { status: 400 });
    return NextResponse.json({ url: await resolveAnimeEpisode(body.url, req.signal, body.fresh === true) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '动漫播放地址解析失败' }, { status: 502 }); }
}
