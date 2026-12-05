import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { recommendationBackdrop } from '@/lib/recommend-artwork';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  const id = new URL(req.url).searchParams.get('id') || '';
  if (!/^\d{1,12}$/.test(id)) return NextResponse.json({ error: '影片编号无效' }, { status: 400 });
  return NextResponse.json(await recommendationBackdrop(id), { headers: { 'Cache-Control': 'private, max-age=300' } });
}
