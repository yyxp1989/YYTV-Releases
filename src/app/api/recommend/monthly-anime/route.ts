import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchMonthlyAnime } from '@/lib/monthly-anime';
import { localCalendarDate, premiereMonth } from '@/lib/premiere-calendar';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const date = new URL(req.url).searchParams.get('date') || localCalendarDate();
  try { premiereMonth(date); }
  catch { return NextResponse.json({ error: '首播日期无效' }, { status: 400 }); }
  try { return NextResponse.json(await fetchMonthlyAnime(date)); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '本月新番暂不可用' }, { status: 502 }); }
}
