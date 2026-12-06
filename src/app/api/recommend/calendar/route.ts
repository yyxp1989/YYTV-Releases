import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchBangumiSchedule } from '@/lib/recommend-providers';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  try {
    return NextResponse.json(await fetchBangumiSchedule());
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '周更新暂不可用' }, { status: 502 });
  }
}
