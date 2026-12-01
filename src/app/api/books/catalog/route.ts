import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { readBookBoardOptions, validBookCatalog } from '@/lib/books/catalog-model';
import { fetchBookBoard, fetchBookCatalogDetail } from '@/lib/books/catalog-provider';
export const runtime = 'nodejs';
export async function GET(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  let options; try { options = readBookBoardOptions(new URL(req.url).searchParams); } catch { return NextResponse.json({ error: '图书榜单参数无效' }, { status: 400 }); }
  try { const result = await fetchBookBoard(options); req.signal.throwIfAborted(); return NextResponse.json(result, { headers: { 'Cache-Control': 'private, max-age=60' } }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '榜单暂不可用' }, { status: 502 }); }
}
export async function POST(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  let ref; try {
    const reader = req.body?.getReader(); if (!reader) throw new Error(); let size = 0; const chunks: Uint8Array[] = [];
    try { while (true) { const r = await reader.read(); if (r.done) break; size += r.value.length; if (size > 12000) throw new Error(); chunks.push(r.value); } } finally { await reader.cancel().catch(() => {}); }
    ref = JSON.parse(Buffer.concat(chunks).toString()); if (!validBookCatalog(ref)) throw new Error();
  } catch { return NextResponse.json({ error: '书籍条目无效' }, { status: 400 }); }
  try { const result = await fetchBookCatalogDetail(ref); req.signal.throwIfAborted(); return NextResponse.json(result, { headers: { 'Cache-Control': 'private, max-age=60' } }); }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '书籍资料暂不可用' }, { status: 502 }); }
}
