import { detailAnimeSource, resolveAnimeEpisode, searchAnimeSource } from './anime-provider';
import { isSupplement } from './actor-identity';
import { cmsApiUrl, cmsRequestHeaders, isAdultContent, parseDetail } from './cms-parser';
import { fetchUpstream } from './fetch-utils';
import { withHostLimit } from './host-gate';
import { probePlayback } from './playback-probe';
import { readSourceListText } from './source-list-input';
import { plainSynopsis } from './synopsis';
import { animeAdapter, isAnimeEpisodeReference } from './source-policy';
import { resolveCmsDetail } from './vod-detail';
import { adultVodCatalog, matchesAdultVodCatalog, parseVodSourceCategories, readVodSourceCategories } from './vod-source-categories';
import type { SourceCheckResult, SourceCheckStatus, SourceConfig, VideoDetail, VodCatalogSample, VodSourceCategory } from './types';

class CheckFailure extends Error {
  constructor(readonly status: SourceCheckStatus, message: string) { super(message); }
}

const restricted = (status: number) => [401, 403, 429, 451].includes(status);
const MAX_TITLES = 2;
const MAX_CATALOG_SAMPLES = 8;

function catalogPreview(rows: VodCatalogSample[]) {
  const seen = new Set<string>();
  const categoryNames = new Set<string>();
  const varied: VodCatalogSample[] = [], others: VodCatalogSample[] = [];
  for (const sample of rows) {
    if (!sample.title || seen.has(sample.title)) continue;
    seen.add(sample.title);
    const category = sample.category ?? '';
    if (categoryNames.has(category)) others.push(sample);
    else {
      varied.push(sample);
      categoryNames.add(category);
    }
  }
  return [...varied, ...others].slice(0, MAX_CATALOG_SAMPLES);
}


async function loadSamples(source: SourceConfig, signal: AbortSignal) {
  if (animeAdapter(source)) {
    const results = await searchAnimeSource(source, '葬送的芙莉莲', signal);
    const preview = catalogPreview(results.map(row => ({
      title: plainSynopsis(row.name)?.slice(0, 120) ?? '', category: plainSynopsis(row.typeName)?.slice(0, 48),
      year: /^\d{4}$/.test(row.year ?? '') ? row.year : undefined,
      adult: isAdultContent(row.typeName) || undefined,
    })));
    return { count: results.length, categories: undefined, categoryEvidence: undefined, preview, samples: results.slice(0, MAX_TITLES).map(row => ({
      title: row.name, detail: () => detailAnimeSource(source, row.vodId, signal),
    })) };
  }
  const response = await fetchUpstream(cmsApiUrl(source.url, { ac: 'videolist', pg: '1' }), {
    headers: cmsRequestHeaders(), timeoutMs: 6000, signal,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new CheckFailure(restricted(response.status) ? 'restricted' : 'unreachable', `接口 HTTP ${response.status}`);
  }
  const raw = await readSourceListText(response);
  let record: { code?: unknown; msg?: unknown; message?: unknown; list?: unknown; class?: unknown };
  try { record = JSON.parse(raw); }
  catch { throw new CheckFailure('invalid', raw.trimStart().startsWith('<') ? '接口返回网页' : '接口返回的 JSON 无效'); }
  const code = Number(record?.code);
  const message = typeof (record?.msg ?? record?.message) === 'string' ? String(record.msg ?? record.message) : '';
  if (restricted(code) || /登录|验证码|未授权|access denied|login required|captcha/i.test(message)) {
    throw new CheckFailure('restricted', '接口要求登录、验证或暂时限制访问');
  }
  if (code >= 500 && code <= 599) throw new CheckFailure('unreachable', `接口返回错误 ${code}`);
  if (!record || !Object.hasOwn(record, 'list') || (record.list !== null && !Array.isArray(record.list))) {
    throw new CheckFailure('invalid', '接口未返回有效片目列表');
  }
  const rows = (record.list ?? []) as Record<string, unknown>[];
  const candidates = rows.flatMap(row => {
    const id = String(row?.vod_id ?? ''), title = typeof row?.vod_name === 'string' ? row.vod_name.trim() : '';
    return /^[\w-]{1,128}$/.test(id) && title && !isSupplement(title) ? [{ id, title: title.slice(0, 140), row }] : [];
  });
  const detailRoot = (source.detail || new URL(source.url).origin).replace(/\/+$/, '');
  let categoryEvidence: SourceCheckResult['categoryEvidence'] = 'sample';
  let categories = parseVodSourceCategories(record.class);
  try {
    const listing = await fetchUpstream(cmsApiUrl(source.url, { ac: 'list' }), { headers: cmsRequestHeaders(), timeoutMs: 2500, signal });
    if (listing.ok) {
      const catalog = readVodSourceCategories(JSON.parse(await readSourceListText(listing))?.class);
      if (catalog.categories.length) {
        categories = catalog.categories;
        if (catalog.complete) categoryEvidence = 'catalog';
      }
    } else await listing.body?.cancel().catch(() => {});
  } catch { signal.throwIfAborted(); }
  if (!categories.length) categories = parseVodSourceCategories(rows.slice(0, 40));
  const adultCatalog = adultVodCatalog(categories);
  const preview = catalogPreview(rows.map(row => {
    const category = plainSynopsis(row?.type_name)?.slice(0, 48);
    const year = String(row?.vod_year ?? '').trim();
    return { title: plainSynopsis(row?.vod_name)?.slice(0, 120) ?? '', category,
      year: /^\d{4}$/.test(year) ? year : undefined,
      adult: (isAdultContent(category) || matchesAdultVodCatalog(row, adultCatalog)) || undefined };
  }));
  return { count: candidates.length, categories: categories.length ? categories : undefined, categoryEvidence, preview, samples: candidates.slice(0, MAX_TITLES).map(({ id, title, row }) => ({
    title, detail: async () => {
      const parsed = parseDetail({ list: [row] }, source);
      return parsed.episodes.length ? parsed : resolveCmsDetail(source, id, detailRoot, signal);
    },
  })) };
}

function episodeSample(detail: VideoDetail | null) {
  return detail?.episodes.find((_url, index) => !isSupplement(detail.episodeLabels?.[index] ?? '') &&
    !/\b(?:pv|trailer|preview)\b/i.test(detail.episodeLabels?.[index] ?? ''));
}

export async function checkVodSource(source: SourceConfig, requestSignal: AbortSignal): Promise<SourceCheckResult> {
  const start = Date.now();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(14000)]);
  let categories: VodSourceCategory[] | undefined, categoryEvidence: SourceCheckResult['categoryEvidence'];
  let catalogSamples: VodCatalogSample[] | undefined;
  const result = (status: SourceCheckStatus, details: Omit<SourceCheckResult, 'status' | 'ms'> = {}): SourceCheckResult =>
    ({ ...details, categories, categoryEvidence, catalogSamples, status, ms: Date.now() - start });
  let count: number | undefined, sampleTitle: string | undefined;
  try {
    const catalog = await withHostLimit(source.url, () => { signal.throwIfAborted(); return loadSamples(source, signal); });
    count = catalog.count;
    categories = catalog.categories;
    categoryEvidence = catalog.categoryEvidence;
    catalogSamples = catalog.preview.length ? catalog.preview : undefined;
    if (!catalog.samples.length) return result('no-sample', { count, error: '接口正常，暂未找到可测影片' });
    let error = '样本未提供可用分集地址';
    let blocked = false;
    for (const sample of catalog.samples) {
      sampleTitle = sample.title;
      try {
        const detail = await withHostLimit(source.url, () => { signal.throwIfAborted(); return sample.detail(); });
        const episode = episodeSample(detail);
        if (!episode) continue;
        const media = isAnimeEpisodeReference(episode) ? await resolveAnimeEpisode(episode, signal, true) : episode;
        const probe = await withHostLimit(media, () => { signal.throwIfAborted(); return probePlayback(media, signal); });
        if (probe.playable) return result('playable', { count, sampleTitle, height: probe.height });
        error = probe.error?.match(/^HTTP \d{3}$/)?.[0] || '媒体样本未通过';
        blocked ||= /^HTTP (?:401|403|429|451)$/.test(error);
      } catch (failure) {
        signal.throwIfAborted();
        blocked ||= failure instanceof Error && /HTTP (?:401|403|429|451)|拒绝请求/.test(failure.message);
        error = '无法读取样本分集';
      }
    }
    return result(blocked ? 'restricted' : 'media-unavailable', { count, sampleTitle, error });
  } catch (error) {
    requestSignal.throwIfAborted();
    if (error instanceof CheckFailure) return result(error.status, { count, sampleTitle, error: error.message });
    const message = error instanceof Error ? error.message : '';
    if (/HTTP (?:401|403|429|451)|拒绝请求/.test(message)) return result('restricted', { error: '上游暂时限制访问' });
    if (signal.aborted || /timeout|超时/i.test(message)) return result(count === undefined ? 'unreachable' : 'media-unavailable', { count, sampleTitle, error: '检测超时' });
    return result(/格式|返回内容|过大|2 MB/.test(message) ? 'invalid' : 'unreachable', { error: '无法读取源接口' });
  }
}
