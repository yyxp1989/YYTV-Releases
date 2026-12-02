import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstream } from '@/lib/fetch-utils';
import { hgChannelsToCategories, normalizeHgSourceMeta, parseHgPackageText, type HgSourceMeta } from '@/lib/hg-source';
import { hgDetail, hgHome, hgPlayback } from '@/lib/hg-edge';
import { hgPlaybackResult } from '@/lib/hg-mapping';
import { probePlayback } from '@/lib/playback-probe';
import { readSourceListText } from '@/lib/source-list-input';
import { withHostLimit } from '@/lib/host-gate';
import { isSupplement } from '@/lib/actor-identity';
import { checkVodSource } from '@/lib/source-check';
import { normalizeUrl } from '@/lib/source-list';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SourceCheckResult } from '@/lib/types';

export const runtime = 'nodejs';

function isJsonUrl(url: string) {
  try { return /\.json$/i.test(new URL(url).pathname); } catch { return false; }
}

async function checkHgSource(meta: HgSourceMeta, requestSignal: AbortSignal): Promise<SourceCheckResult> {
  const started = Date.now();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(14000)]);
  const categories = hgChannelsToCategories(meta);
  const result = (status: SourceCheckResult['status'], details: Partial<SourceCheckResult> = {}): SourceCheckResult =>
    ({ hg: meta, categories, categoryEvidence: 'sample', ms: Date.now() - started, status, ...details });
  const originVerdict = await checkUpstreamAllowed(meta.origin);
  if (!originVerdict.ok) return result('restricted', { error: originVerdict.reason });

  let count: number | undefined, sampleTitle: string | undefined;
  try {
    const withOrigin = <T,>(task: () => Promise<T>) => withHostLimit(meta.origin, () => { signal.throwIfAborted(); return task(); });
    const home = await withOrigin(() => hgHome(meta.origin, { page: 1, size: 3, signal }));
    count = home.items.length;
    const samples = home.items.filter(row => row && /^[\w-]{1,128}$/.test(String(row.id)) && !isSupplement(row.title ?? '')).slice(0, 2);
    if (!samples.length) return result('no-sample', { count, error: '首页暂无可测样本' });

    let blocked = false;
    let error = '样本未提供可用分集地址';
    for (const sample of samples) {
      sampleTitle = sample.title;
      const id = String(sample.id);
      try {
        const detail = await withOrigin(() => hgDetail(meta.origin, id, signal))
          .catch(() => { signal.throwIfAborted(); return undefined; });
        const episode = detail?.episodes?.find(row => Number.isSafeInteger(row?.ep_num) && row.ep_num! > 0 && !isSupplement(row.title ?? ''));
        const playback = await withOrigin(() => hgPlayback(meta.origin, id, episode?.ep_num ?? 1, signal));
        const resolved = hgPlaybackResult(playback);
        if (!resolved) continue;
        const media = await withHostLimit(resolved.url, () => { signal.throwIfAborted(); return probePlayback(resolved.url, signal); });
        if (media.playable) return result('playable', { count, sampleTitle, height: media.height });
        error = media.error?.match(/^HTTP \d{3}$/)?.[0] ?? '媒体样本未通过';
        blocked ||= /HTTP (?:401|403|429|451)|拒绝请求/.test(media.error ?? '');
      } catch (failure) {
        signal.throwIfAborted();
        blocked ||= failure instanceof Error && /HTTP (?:401|403|429|451)|拒绝请求/.test(failure.message);
        error = '无法读取样本分集';
      }
    }
    return result(blocked ? 'restricted' : 'media-unavailable', { count, sampleTitle, error });
  } catch (failure) {
    requestSignal.throwIfAborted();
    const message = failure instanceof Error ? failure.message : '';
    const error = signal.aborted ? '检测超时' : '无法读取 HG 源接口';
    if (/HTTP (?:401|403|429|451)|拒绝请求/.test(message)) return result('restricted', { count, sampleTitle, error });
    return result(count === undefined ? 'unreachable' : 'media-unavailable', { count, sampleTitle, error });
  }
}

async function readHgMeta(url: string, signal: AbortSignal) {
  const response = await fetchUpstream(url, { timeoutMs: 8000, headers: { Accept: 'application/json' }, signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }
  return parseHgPackageText(await readSourceListText(response))?.meta;
}

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  let body: { url?: unknown; name?: unknown; scope?: unknown; detail?: unknown; hg?: unknown };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: '请求格式错误' }, { status: 400 }); }
  const url = normalizeUrl(body?.url, true);
  if (!url) return NextResponse.json<SourceCheckResult>({ status: 'invalid', ms: 0, error: '无效的源地址' });
  const verdict = await checkUpstreamAllowed(url);
  if (!verdict.ok) return NextResponse.json<SourceCheckResult>({ status: 'invalid', ms: 0, error: verdict.reason });

  let hg = normalizeHgSourceMeta(body?.hg);
  if (body?.hg != null && !hg) {
    return NextResponse.json<SourceCheckResult>({ status: 'invalid', ms: 0, error: 'HG 源资料无效' });
  }
  if (!hg && isJsonUrl(url)) {
    try { hg = (await readHgMeta(url, req.signal)) ?? null; }
    catch (failure) {
      req.signal.throwIfAborted();
      const code = failure instanceof Error ? failure.message.match(/^HTTP \d{3}$/)?.[0] : undefined;
      return NextResponse.json<SourceCheckResult>({
        status: code && /^HTTP (?:401|403|429|451)$/.test(code) ? 'restricted' : 'unreachable',
        ms: 0, error: code ?? '无法读取源配置',
      }, { headers: { 'Cache-Control': 'no-store' } });
    }
  }
  if (hg) return NextResponse.json(await checkHgSource(hg, req.signal), { headers: { 'Cache-Control': 'no-store' } });

  const result = await checkVodSource({
    key: 'source-check', url, name: typeof body.name === 'string' ? body.name.slice(0, 120) : '点播源',
    scope: body.scope === 'anime' ? 'anime' : undefined, detail: normalizeUrl(body.detail, true),
  }, req.signal);
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
