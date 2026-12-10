import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { withHostLimit } from '@/lib/host-gate';
import { probePlayback } from '@/lib/playback-probe';
import { isHgEpisodeReference } from '@/lib/hg-episode-reference';
import { HgPlaybackError, rememberProbedHgPlayback, resolveHgPlayback } from '@/lib/hg-playback';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  let body: { url?: unknown; requireDuration?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: '无效的请求' }, { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: '无效的请求' }, { status: 400 });
  if (typeof body.url !== 'string' || body.url.length > 16384) return NextResponse.json({ error: '无效的播放地址' }, { status: 400 });
  let url = body.url;
  let hgPlayback;
  if (isHgEpisodeReference(url)) {
    try {
      hgPlayback = await resolveHgPlayback(url, req.signal);
      url = hgPlayback.url;
    } catch (error) {
      const message = error instanceof Error ? error.message : '播放地址解析失败';
      return NextResponse.json({ error: message }, { status: error instanceof HgPlaybackError ? error.status : 502 });
    }
  }
  const verdict = await checkUpstreamAllowed(url);
  if (!verdict.ok) return NextResponse.json({ error: verdict.reason }, { status: 400 });
  const result = await withHostLimit(url, () => probePlayback(url, req.signal, body.requireDuration === true));
  if (hgPlayback && result.playable && !req.signal.aborted) rememberProbedHgPlayback(body.url, hgPlayback);
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
