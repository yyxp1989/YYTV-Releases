import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
import { limitedText } from '@/lib/books/engine';
import { parseBookSources, publicBookUrl, BOOK_SOURCE_MAX_BYTES } from '@/lib/books/sources';
export const runtime = 'nodejs';
export async function POST(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  try {
    if (Number(req.headers.get('content-length')) > 12000) throw new Error('请求过大');
    const text = await limitedText(new Response(req.body), 12000);
    const body = JSON.parse(text), url = publicBookUrl(body.url); if (!url) throw new Error('请输入有效的 HTTP / HTTPS JSON 地址');
    const { res } = await fetchUpstreamWithMeta(url, { timeoutMs: 15000, signal: req.signal });
    const parsed = parseBookSources(await limitedText(res, BOOK_SOURCE_MAX_BYTES));
    return NextResponse.json({ result: parsed }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message.slice(0, 200) : '书源下载失败' }, { status: 400 }); }
}
