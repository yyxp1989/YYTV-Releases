import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstream } from '@/lib/fetch-utils';
import { hgChannelsToCategories, parseHgPackageText } from '@/lib/hg-source';
import { hgHome, hgPlayback } from '@/lib/hg-edge';
import { hgPlaybackResult } from '@/lib/hg-mapping';
import { checkVodSource } from '@/lib/source-check';
import { normalizeUrl } from '@/lib/source-list';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SourceCheckResult } from '@/lib/types';

export const runtime = 'nodejs';

function isJsonUrl(url: string) {
  try { return /\.json$/i.test(new URL(url).pathname); } catch { return false; }
}

/**
 * hg.json 专用测活：解析插件包（不执行 code），握手取首页，再解析首个样本的播放地址并校验清单。
 * 只有清单能读出来才返回 playable；任何一步失败都按具体层归因。
 */
async function checkHgSource(url: string, signal: AbortSignal): Promise<SourceCheckResult | null> {
  if (!isJsonUrl(url)) return null;
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const response = await fetchUpstream(url, { timeoutMs: 8000, headers: { Accept: 'application/json' }, signal });
  if (!response.ok) return { status: 'unreachable', ms: elapsed(), error: `HTTP ${response.status}` };
  const text = await response.text();
  const parsed = parseHgPackageText(text);
  if (!parsed) return null;
  const { meta } = parsed;
  const base = { hg: meta, categories: hgChannelsToCategories(meta) } as Partial<SourceCheckResult>;
  const originVerdict = await checkUpstreamAllowed(meta.origin);
  if (!originVerdict.ok) return { status: 'restricted', ms: elapsed(), error: originVerdict.reason, ...base };
  try {
    const home = await hgHome(meta.origin, { page: 1, size: 3, signal });
    const sample = home.items[0];
    if (!sample) return { status: 'no-sample', ms: elapsed(), count: 0, error: '首页没有样本，无法测活', ...base };
    const playback = await hgPlayback(meta.origin, String(sample.id), 1, signal);
    const resolved = hgPlaybackResult(playback);
    if (!resolved) return { status: 'no-sample', ms: elapsed(), count: home.items.length, sampleTitle: sample.title, error: '播放接口未返回地址', ...base };
    const verdict = await checkUpstreamAllowed(resolved.url);
    if (!verdict.ok) return { status: 'restricted', ms: elapsed(), count: home.items.length, sampleTitle: sample.title, error: verdict.reason, ...base };
    const media = await fetchUpstream(resolved.url, { timeoutMs: 8000, headers: resolved.headers, signal });
    if (!media.ok) return { status: 'media-unavailable', ms: elapsed(), count: home.items.length, sampleTitle: sample.title, error: `清单 HTTP ${media.status}`, ...base };
    const head = (await media.text()).slice(0, 2048);
    if (!/^#EXTM3U/.test(head)) {
      return { status: 'media-unavailable', ms: elapsed(), count: home.items.length, sampleTitle: sample.title, error: '播放地址不是 HLS 清单', ...base };
    }
    return { status: 'playable', ms: elapsed(), count: home.items.length, sampleTitle: sample.title, ...base };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'hg 源测活失败';
    const status = /超时|timeout|aborted/i.test(message) ? 'unreachable' : 'invalid';
    return { status, ms: elapsed(), error: message, ...base };
  }
}

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  let body: { url?: unknown; name?: unknown; scope?: unknown; detail?: unknown };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: '请求格式错误' }, { status: 400 }); }
  const url = normalizeUrl(body?.url, true);
  if (!url) return NextResponse.json<SourceCheckResult>({ status: 'invalid', ms: 0, error: '无效的源地址' });
  const verdict = await checkUpstreamAllowed(url);
  if (!verdict.ok) return NextResponse.json<SourceCheckResult>({ status: 'invalid', ms: 0, error: verdict.reason });

  // hg.json 走独立解码链路；其余仍按 CMS 采集接口测活。
  const hg = await checkHgSource(url, req.signal);
  if (hg) return NextResponse.json(hg, { headers: { 'Cache-Control': 'no-store' } });

  const result = await checkVodSource({
    key: 'source-check', url, name: typeof body.name === 'string' ? body.name.slice(0, 120) : '点播源',
    scope: body.scope === 'anime' ? 'anime' : undefined, detail: normalizeUrl(body.detail, true),
  }, req.signal);
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
