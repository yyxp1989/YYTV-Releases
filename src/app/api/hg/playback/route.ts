import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { HgPlaybackError, resolveHgPlayback } from '@/lib/hg-playback';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const reference = '/api/hg/playback' + new URL(req.url).search;
  try {
    const resolved = await resolveHgPlayback(reference, req.signal);
    return NextResponse.json(resolved, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : '播放地址解析失败';
    return NextResponse.json({ error: message }, { status: error instanceof HgPlaybackError ? error.status : 502 });
  }
}
