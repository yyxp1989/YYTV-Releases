import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstream } from '@/lib/fetch-utils';
import { hgChannelsToCategories, normalizeHgSourceMeta, parseHgPackageText, type HgSourceMeta } from '@/lib/hg-source';
import { hgDetail, hgHome, hgPlayback, type HgDetail, type HgVideo } from '@/lib/hg-edge';
import { hgItemToSearchResult, hgPlaybackResult } from '@/lib/hg-mapping';
import { hgMetadata, hgPositiveInteger } from '@/lib/hg-metadata';
import { plainSynopsis } from '@/lib/synopsis';
import { adultSectionOf, hasAdultCatalogMetadata } from '@/lib/adult-catalog';
import { readSourceListText } from '@/lib/source-list-input';
import { withHostLimit } from '@/lib/host-gate';
import { isSupplement } from '@/lib/actor-identity';
import { checkSourceSamples, checkVodSource, isSampleEpisode } from '@/lib/source-check';
import { hasSourceSynopsis, MAX_H_METADATA_SAMPLES, summarizeHMetadata, type HMetadataFields } from '@/lib/source-check-quality';
import { normalizeUrl } from '@/lib/source-list';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SourceCheckResult } from '@/lib/types';

export const runtime = 'nodejs';

function isJsonUrl(url: string) {
  try { return /\.json$/i.test(new URL(url).pathname); } catch { return false; }
}

function hgMetadataFields(video: HgVideo, title: string): HMetadataFields {
  const metadata = hgMetadata(video);
  return {
    synopsis: hasSourceSynopsis(plainSynopsis(video.description), title),
    date: !!(metadata.createdDate || metadata.lastEpisodeDate),
    duration: !!metadata.durationSeconds,
  };
}

async function checkHgSource(meta: HgSourceMeta, requestSignal: AbortSignal): Promise<SourceCheckResult> {
  const started = Date.now();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(14000)]);
  const categories = hgChannelsToCategories(meta);
  const result = (status: SourceCheckResult['status'], details: Partial<SourceCheckResult> = {}): SourceCheckResult =>
    ({ hg: meta, categories, categoryEvidence: 'sample', ms: Date.now() - started, status, ...details });
  const originVerdict = await checkUpstreamAllowed(meta.origin);
  if (!originVerdict.ok) return result('restricted', { error: originVerdict.reason });

  let count: number | undefined;
  try {
    const withOrigin = <T,>(request: AbortSignal, task: () => Promise<T>) => withHostLimit(meta.origin, () => { request.throwIfAborted(); return task(); });
    const home = await withOrigin(signal, () => hgHome(meta.origin, { page: 1, size: MAX_H_METADATA_SAMPLES, signal }));
    count = home.items.length;
    const samples = home.items.filter(row => row && /^[\w-]{1,128}$/.test(String(row.id)) && !isSupplement(row.title ?? '')).slice(0, 2);
    if (!samples.length) return result('no-sample', { count, error: '首页暂无可测样本' });

    const source = { key: 'source-check', url: meta.origin, name: meta.name, hg: meta };
    const details = new Map<string, HgDetail | undefined>();
    const checkMetadata = async () => {
      const candidates = home.items.filter(video => {
        const item = hgItemToSearchResult(video, source);
        return item?.isAdult && !isSupplement(item.name) && hasAdultCatalogMetadata(adultSectionOf(item));
      });
      const checked: HMetadataFields[] = [];
      const qualitySignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
      for (const video of [...new Map(candidates.map(row => [String(row.id), row])).values()].slice(0, MAX_H_METADATA_SAMPLES)) {
        const id = String(video.id);
        const title = video.title ?? '';
        const list = hgMetadataFields(video, title);
        if (list.synopsis && list.date && list.duration) { checked.push(list); continue; }
        try {
          qualitySignal.throwIfAborted();
          const detail = details.has(id) ? details.get(id) : await withOrigin(qualitySignal, () => hgDetail(meta.origin, id, qualitySignal));
          if (!detail || String(detail.id) !== id) continue;
          const fields = hgMetadataFields(detail, title);
          checked.push({ synopsis: list.synopsis || fields.synopsis, date: list.date || fields.date, duration: list.duration || fields.duration });
        } catch { /* 样本详情未确认。 */ }
      }
      return summarizeHMetadata(checked);
    };

    const { status, ...checked } = await checkSourceSamples<number>(samples.map(sample => {
      const id = String(sample.id);
      return {
        title: sample.title,
        episodes: async detailSignal => {
          const detail = await withOrigin(detailSignal, () => hgDetail(meta.origin, id, detailSignal))
            .catch(() => { signal.throwIfAborted(); return undefined; });
          details.set(id, detail);
          if (!detail?.episodes?.length) return [1];
          return [...new Set(detail.episodes.flatMap(episode => {
            const number = hgPositiveInteger(episode?.ep_num);
            return number && isSampleEpisode(episode?.title ?? '') ? [number] : [];
          }))];
        },
        playback: async (episode, episodeSignal) => hgPlaybackResult(
          await withOrigin(episodeSignal, () => hgPlayback(meta.origin, id, episode, episodeSignal)),
        ),
      };
    }), signal);
    const hMetadata = status === 'playable' ? await checkMetadata().catch(() => undefined) : undefined;
    requestSignal.throwIfAborted();
    return result(status, { ...checked, count, hMetadata });
  } catch (failure) {
    requestSignal.throwIfAborted();
    const message = failure instanceof Error ? failure.message : '';
    const error = signal.aborted ? '检测超时' : '无法读取 HG 源接口';
    if (/HTTP (?:401|403|429|451)|拒绝请求/.test(message)) return result('restricted', { count, error });
    return result(count === undefined ? 'unreachable' : 'media-unavailable', { count, error });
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
  let body: { url?: unknown; name?: unknown; scope?: unknown; detail?: unknown; hg?: unknown; isAdult?: unknown };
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
    scope: body.scope === 'anime' ? 'anime' : undefined, detail: normalizeUrl(body.detail, true), isAdult: body.isAdult === true || undefined,
  }, req.signal);
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
