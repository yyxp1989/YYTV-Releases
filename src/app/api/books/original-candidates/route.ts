import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchDramaNovelCandidates } from '@/lib/books/catalog-provider';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const seriesId = params.get('series') || '';
  const title = params.get('q')?.trim() || '';
  if (!/^\d{1,30}$/.test(seriesId) || !title || title.length > 120) {
    return NextResponse.json({ error: '短剧编号或剧名无效' }, { status: 400 });
  }
  try {
    const candidates = await fetchDramaNovelCandidates(seriesId, title);
    req.signal.throwIfAborted();
    return NextResponse.json(candidates);
  } catch {
    return NextResponse.json({ error: '原著目录暂不可用' }, { status: 502 });
  }
}
