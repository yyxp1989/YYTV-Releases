import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchScreenDiscovery } from '@/lib/recommend-discovery';
import { SCREEN_DISCOVERY_MAX_OFFSET, screenDiscoverySelection, type ScreenKind } from '@/lib/screen-discovery';
import { rememberCatalogRatings } from '@/lib/recommend-ratings';

export const runtime = 'nodejs';
export async function GET(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  const params = new URL(req.url).searchParams, kind = params.get('kind') as ScreenKind;
  let selection, start;
  try {
    if (kind !== 'movie' && kind !== 'tv') throw new Error('栏目分类无效');
    selection = screenDiscoverySelection(kind, params.get('section'), params.get('chart'), true);
    const raw = params.get('start') || '0'; start = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isInteger(start) || start < 0 || start >= SCREEN_DISCOVERY_MAX_OFFSET || (selection.section === 'ranking' && start !== 0)) throw new Error('栏目位置无效');
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '栏目条件无效' }, { status: 400 }); }
  try {
    const result = await fetchScreenDiscovery(kind, selection.section, selection.chart, start);
    try { await rememberCatalogRatings(result.entries.map(entry => entry.item)); } catch { /* Persisting ratings must not hide an available collection. */ }
    return NextResponse.json(result);
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '推荐栏目暂不可用' }, { status: 502 }); }
}
