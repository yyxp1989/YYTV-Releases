import { guardRequest } from '@/lib/api-guard';
import { prepareAdPlaylist } from '@/lib/hls-ad-service';
import { originalMediaUrl } from '@/lib/ad-rule-policy';
import { boundedText } from '@/lib/ad-rule-store';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  if (Number(req.headers.get('content-length') || 0) > 2 * 1024 * 1024) return Response.json({ error: '播放列表过大' }, { status: 413 });
  let body;
  try { body = JSON.parse(await boundedText(new Response(req.body), 2 * 1024 * 1024)); } catch { return Response.json({ error: '无效请求' }, { status: 400 }); }
  if (!body || typeof body.content !== 'string' || body.content.length > 1024 * 1024 || typeof body.url !== 'string' || body.url.length > 16384 || !originalMediaUrl(body.url) || body.source !== undefined && (typeof body.source !== 'string' || body.source.length > 200)) return Response.json({ error: '无效的播放列表' }, { status: 400 });
  return Response.json(await prepareAdPlaylist(body.content, body.url, body.source || ''), { headers: { 'Cache-Control': 'no-store' } });
}
