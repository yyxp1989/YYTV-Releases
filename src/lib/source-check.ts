import { detailAnimeSource, resolveAnimeEpisode, searchAnimeSource } from './anime-provider';
import { isSupplement } from './actor-identity';
import { adultSectionOf, hasAdultCatalogMetadata } from './adult-catalog';
import { cmsApiUrl, cmsCatalogFingerprint, cmsRequestHeaders, isAdultContent, parseDetail, parseSearchList } from './cms-parser';
import { fetchUpstream } from './fetch-utils';
import { isPreviewLabel } from './following';
import { withHostLimit } from './host-gate';
import { probePlayback } from './playback-probe';
import { readSourceListText } from './source-list-input';
import { plainSynopsis } from './synopsis';
import { animeAdapter, isAnimeEpisodeReference } from './source-policy';
import { resolveCmsDetail, requestCmsDetail } from './vod-detail';
import { hasSourceSynopsis, MAX_H_METADATA_SAMPLES, summarizeHMetadata, type HMetadataFields } from './source-check-quality';
import { adultVodCatalog, matchesAdultVodCatalog, parseVodSourceCategories, readVodSourceCategories } from './vod-source-categories';
import type { SearchResultItem, SourceCheckResult, SourceCheckStatus, SourceConfig, VideoDetail, VodCatalogSample, VodSourceCategory } from './types';

class CheckFailure extends Error {
  constructor(readonly status: SourceCheckStatus, message: string) { super(message); }
}

const restricted = (status: number) => [401, 403, 429, 451].includes(status);
const MAX_TITLES = 2;
const MAX_CATALOG_SAMPLES = 8;
const MAX_EPISODES_PER_SAMPLE = 2;

interface PlaybackSample<Episode> {
  title?: string;
  episodes: (signal: AbortSignal) => Promise<Episode[]>;
  playback: (episode: Episode, signal: AbortSignal) => Promise<{ url: string; headers?: Record<string, string> } | null>;
}

type SampleFailure = { error: string; restricted?: boolean };
type SampleResult = Pick<SourceCheckResult, 'status' | 'sampleTitle' | 'height' | 'error'>;

const MEDIA_ERRORS = new Set([
  '空响应', '播放地址未返回有效 HLS 视频', '没有可播放的清晰度档位',
  '播放列表没有视频分片', '不支持的加密视频', '视频密钥无效',
  '视频分片无效', '分片不是可识别的视频数据', '播放列表嵌套过深',
]);

function sampleFailure(reason: unknown, fallback: string): SampleFailure {
  const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '';
  const code = message.match(/(?:^|\s)HTTP (\d{3})(?!\d)/i)?.[1];
  if (code) return { error: `${fallback}（HTTP ${code}）`, restricted: restricted(Number(code)) };
  if (/timeout|超时/i.test(message) || (reason instanceof Error && reason.name === 'TimeoutError')) {
    return { error: `${fallback.replace(/失败$/, '')}超时` };
  }
  if (/拒绝请求|需要登录|未授权|access denied|login required/i.test(message)) {
    return { error: `${fallback}（上游限制访问）`, restricted: true };
  }
  if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND/i.test(message)) {
    return { error: `${fallback}（网络连接异常）` };
  }
  if (MEDIA_ERRORS.has(message)) return { error: message };
  return { error: fallback };
}

export function isSampleEpisode(label: string) {
  return !isPreviewLabel(label) && !isSupplement(label, '', label) && !/花絮|\bpreview\b/i.test(label);
}

export async function checkSourceSamples<Episode>(samples: PlaybackSample<Episode>[], signal: AbortSignal): Promise<SampleResult> {
  const failures: SampleFailure[] = [];
  let sampleTitle: string | undefined;
  for (const sample of samples) {
    if (signal.aborted) break;
    sampleTitle = plainSynopsis(sample.title)?.slice(0, 140);
    const detailSignal = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
    let episodes: Episode[];
    try {
      episodes = (await sample.episodes(detailSignal)).slice(0, MAX_EPISODES_PER_SAMPLE);
    } catch (error) {
      failures.push(sampleFailure(detailSignal.aborted ? detailSignal.reason : error, '读取分集失败'));
      continue;
    }
    if (!episodes.length) failures.push({ error: '样本未提供可用分集地址' });
    for (const episode of episodes) {
      if (signal.aborted) break;
      const episodeSignal = AbortSignal.any([signal, AbortSignal.timeout(5500)]);
      let stage = '获取播放地址失败';
      try {
        const playback = await sample.playback(episode, episodeSignal);
        if (!playback) { failures.push({ error: '样本未返回播放地址' }); continue; }
        stage = '读取媒体失败';
        const probe = await withHostLimit(playback.url, () => {
          episodeSignal.throwIfAborted();
          return probePlayback(playback.url, episodeSignal, false, { fallbackVariant: true, mediaHeaders: playback.headers });
        });
        if (probe.playable) return { status: 'playable', sampleTitle, height: probe.height };
        failures.push(sampleFailure(probe.error, stage));
      } catch (error) {
        failures.push(sampleFailure(episodeSignal.aborted ? episodeSignal.reason : error, stage));
      }
    }
  }
  if (signal.aborted) failures.unshift({ error: '检测超时' });
  const errors = [...new Set(failures.map(failure => failure.error))].slice(0, 3);
  return { status: failures.some(failure => failure.restricted) ? 'restricted' : 'media-unavailable',
    sampleTitle: samples.length === 1 ? sampleTitle : undefined, error: errors.join(' · ') || '样本播放未验证' };
}

function cmsMetadataFields(item: { desc?: string; cmsMetadata?: VideoDetail['videoInfo']['cmsMetadata'] }, title: string): HMetadataFields {
  return {
    synopsis: hasSourceSynopsis(item.desc, title),
    date: !!item.cmsMetadata?.releaseDate,
    duration: /[1-9]/.test(item.cmsMetadata?.duration ?? ''),
  };
}

async function checkCmsMetadata(source: SourceConfig, catalogRows: Record<string, unknown>[], categories: VodSourceCategory[], checkSignal: AbortSignal) {
  const signal = AbortSignal.any([checkSignal, AbortSignal.timeout(4500)]);
  const samples = new Map<string, SearchResultItem>();
  const addRows = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const item of parseSearchList({ list: rows.filter(row => row && typeof row === 'object') }, source)) {
      if (samples.size >= MAX_H_METADATA_SAMPLES) break;
      if (!item.isAdult || !/^[\w-]{1,128}$/.test(item.vodId) || !item.name.trim() || isSupplement(item.name) ||
        !hasAdultCatalogMetadata(adultSectionOf(item)) || samples.has(item.vodId)) continue;
      samples.set(item.vodId, item);
    }
  };
  addRows(catalogRows);
  // 综合源首页可能全是普通片目，用明确的 H 类目抽查。
  const ids = categories.filter(category => category.kind === 'adult' && category.typeId &&
    hasAdultCatalogMetadata(adultSectionOf({ typeName: category.name })))
    .flatMap(category => category.typeId && /^\d{1,16}$/.test(category.typeId) ? [category.typeId] : []);
  if (!samples.size) {
    for (const id of [...new Set(ids)].slice(0, 2)) {
      try {
        signal.throwIfAborted();
        const response = await fetchUpstream(cmsApiUrl(source.url, { ac: 'videolist', pg: '1', t: id }), {
          headers: cmsRequestHeaders(), timeoutMs: 1800, signal,
        });
        if (response.ok) addRows(JSON.parse(await readSourceListText(response))?.list);
        else await response.body?.cancel().catch(() => {});
      } catch { /* 未取得该类目的样本。 */ }
      if (samples.size || signal.aborted) break;
    }
  }
  const checked: HMetadataFields[] = [];
  for (const [id, item] of samples) {
    const list = cmsMetadataFields(item, item.name);
    if (list.synopsis && list.date && list.duration) {
      checked.push(list);
      continue;
    }
    try {
      signal.throwIfAborted();
      const response = await requestCmsDetail(source, id, signal, 1600);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        continue;
      }
      const payload = JSON.parse(await readSourceListText(response));
      const row = Array.isArray(payload?.list) ? (payload.list as Record<string, unknown>[]).find(value => String(value?.vod_id) === id) : undefined;
      if (!row) continue;
      const detail = cmsMetadataFields(parseDetail({ list: [row] }, { ...source, isAdult: true }).videoInfo, item.name);
      checked.push({ synopsis: list.synopsis || detail.synopsis, date: list.date || detail.date, duration: list.duration || detail.duration });
    } catch { /* 超时或详情不可读的样本不能确认资料缺失。 */ }
  }
  return summarizeHMetadata(checked);
}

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
    return { count: results.length, categories: undefined, categoryEvidence: undefined, preview, checkMetadata: undefined, catalogFingerprint: undefined, samples: results.slice(0, MAX_TITLES).map(row => ({
      title: row.name, detail: (detailSignal: AbortSignal) => detailAnimeSource(source, row.vodId, detailSignal),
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
  let record: { code?: unknown; msg?: unknown; message?: unknown; list?: unknown; class?: unknown; total?: unknown };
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
  const sampleSource = { ...source, adultCatalog };
  return { count: candidates.length, categories: categories.length ? categories : undefined, categoryEvidence, preview,
    catalogFingerprint: categoryEvidence === 'catalog' ? cmsCatalogFingerprint(rows, record.total, categories) : undefined,
    checkMetadata: source.isAdult || adultCatalog.ids.length || adultCatalog.names.length || preview.some(row => row.adult)
      ? () => checkCmsMetadata(sampleSource, rows, categories, signal) : undefined,
    samples: candidates.slice(0, MAX_TITLES).map(({ id, title, row }) => ({
      title, detail: async (detailSignal: AbortSignal) => {
        const parsed = parseDetail({ list: [row] }, sampleSource);
        return parsed.episodes.length ? parsed : resolveCmsDetail(sampleSource, id, detailRoot, detailSignal);
      },
    })),
  };
}

export async function checkVodSource(source: SourceConfig, requestSignal: AbortSignal): Promise<SourceCheckResult> {
  const start = Date.now();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(14000)]);
  let categories: VodSourceCategory[] | undefined, categoryEvidence: SourceCheckResult['categoryEvidence'];
  let catalogSamples: VodCatalogSample[] | undefined;
  let catalogFingerprint: string | undefined;
  const result = (status: SourceCheckStatus, details: Omit<SourceCheckResult, 'status' | 'ms'> = {}): SourceCheckResult =>
    ({ ...details, categories, categoryEvidence, catalogSamples, catalogFingerprint, status, ms: Date.now() - start });
  let count: number | undefined, sampleTitle: string | undefined;
  try {
    const catalog = await withHostLimit(source.url, () => { signal.throwIfAborted(); return loadSamples(source, signal); });
    count = catalog.count;
    categories = catalog.categories;
    categoryEvidence = catalog.categoryEvidence;
    catalogSamples = catalog.preview.length ? catalog.preview : undefined;
    catalogFingerprint = catalog.catalogFingerprint;
    if (!catalog.samples.length) return result('no-sample', { count, error: '接口正常，暂未找到可测影片' });
    const { status, ...checked } = await checkSourceSamples<string>(catalog.samples.map(sample => ({
      title: sample.title,
      episodes: async detailSignal => {
        const detail = await withHostLimit(source.url, () => { detailSignal.throwIfAborted(); return sample.detail(detailSignal); });
        return [...new Set(detail?.episodes.filter((_url, index) => isSampleEpisode(detail.episodeLabels?.[index] ?? '')))];
      },
      playback: async (episode, episodeSignal) => ({
        url: isAnimeEpisodeReference(episode) ? await resolveAnimeEpisode(episode, episodeSignal, true) : episode,
      }),
    })), signal);
    sampleTitle = checked.sampleTitle;
    const hMetadata = status === 'playable' && catalog.checkMetadata
      ? await withHostLimit(source.url, catalog.checkMetadata).catch(() => undefined) : undefined;
    requestSignal.throwIfAborted();
    return result(status, { ...checked, count, hMetadata });
  } catch (error) {
    requestSignal.throwIfAborted();
    if (error instanceof CheckFailure) return result(error.status, { count, sampleTitle, error: error.message });
    const message = error instanceof Error ? error.message : '';
    if (/HTTP (?:401|403|429|451)|拒绝请求/.test(message)) return result('restricted', { error: '上游暂时限制访问' });
    if (signal.aborted || /timeout|超时/i.test(message)) return result(count === undefined ? 'unreachable' : 'media-unavailable', { count, sampleTitle, error: '检测超时' });
    return result(/格式|返回内容|过大|2 MB/.test(message) ? 'invalid' : 'unreachable', { error: '无法读取源接口' });
  }
}
