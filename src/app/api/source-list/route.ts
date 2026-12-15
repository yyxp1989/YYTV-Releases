import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { fetchUpstream } from '@/lib/fetch-utils';
import { UnsupportedSourceFormatError } from '@/lib/tvbox-parser';
import { parseSourceListText, readSourceListText } from '@/lib/source-list-input';

export const runtime = 'nodejs';

function invalidSourceList(error: unknown, fallback: string) {
  const status = error instanceof UnsupportedSourceFormatError ? 422 : 400;
  return NextResponse.json({ error: error instanceof Error ? error.message : fallback }, { status });
}

/** Local files and online subscriptions share the same bounded parser and source policy. */
export async function POST(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  try { return NextResponse.json(await parseSourceListText(await readSourceListText(req))); }
  catch (error) { return invalidSourceList(error, '源文件无法读取'); }
}
export async function GET(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  const target = (new URL(req.url).searchParams.get('url') || '').trim();
  if (!/^https?:\/\//.test(target)) return NextResponse.json({ error: '无效的订阅地址' }, { status: 400 });
  const verdict = await checkUpstreamAllowed(target);
  if (!verdict.ok) return NextResponse.json({ error: verdict.reason }, { status: 403 });
  try {
    const response = await fetchUpstream(target, { timeoutMs: 8000, headers: { Accept: 'application/json' }, signal: req.signal });
    if (!response.ok) return NextResponse.json({ error: `订阅地址返回 HTTP ${response.status}` }, { status: 502 });
    const text = await readSourceListText(response);
    try { return NextResponse.json(await parseSourceListText(text, { sourceUrl: target })); }
    catch (error) { return invalidSourceList(error, '订阅内容格式不正确'); }
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : '订阅拉取失败' }, { status: 502 }); }
}
