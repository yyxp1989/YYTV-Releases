import { guardRequest } from '@/lib/api-guard';
import { followEpisodeMetadata } from '@/lib/recommend-ratings';
export const runtime = 'nodejs';
export async function POST(request: Request) {
  const guarded = guardRequest(request); if (guarded) return guarded;
  try {
    const body = await request.json();
    if (!body || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 512 || typeof body.year !== 'string' || !/^\d{4}$/.test(body.year) || !['tv', 'anime', 'unknown'].includes(body.kind || 'unknown') || (body.doubanId !== undefined && (typeof body.doubanId !== 'string' || !/^\d{1,12}$/.test(body.doubanId)))) return Response.json({ error: '影片信息无效' }, { status: 400 });
    return Response.json(await followEpisodeMetadata({ title: body.title, year: body.year, kind: body.kind, doubanId: body.doubanId }), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch { return Response.json({ error: '集数信息暂不可用' }, { status: 400 }); }
}
