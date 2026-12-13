import { createHash } from 'node:crypto';
import type { CmsEpisodes, CmsVideo } from './cms-service';
import type { CmsCatalogMetadata, SearchResultItem, SourceConfig, VideoDetail, VodSourceCategory } from './types';
import { uniqueAdultTags } from './adult-catalog';
import { artworkUrl } from './artwork-url';
import { actorInCast, isSupplement } from './actor-identity';
import { plainSynopsis } from './synopsis';
import { catalogYear, normalizeTitle, titleIdentity } from './catalog';
import { categoryKinds, isEthicsCategory, isExplicitAdultCategory, matchesAdultVodCatalog, mergeAdultVodCatalog, parseVodSourceCategories } from './vod-source-categories';

export { normalizeTitle } from './catalog';

/**
 * Apple CMS（苹果CMS）资源站响应解析
 * 与旧版 js/api.js 逻辑对齐，迁移为纯函数以便单元测试。
 */

const M3U8_PATTERN = /\$https?:\/\/[^"'\s]+?\.m3u8/g;

const UA_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

export function cmsRequestHeaders(): Record<string, string> {
  return { ...UA_HEADERS };
}

export function cmsApiUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const key of ['ac', 'wd', 'pg', 'ids']) url.searchParams.delete(key);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/** 搜索响应 → 统一结果列表 */
export function parseSearchList(
  data: unknown,
  source: Pick<SourceConfig, 'key' | 'name' | 'url' | 'isAdult' | 'adultOnly' | 'adultCatalog' | 'disabledVodKinds' | 'disabledVodClassIds'>,
  videos?: CmsVideo[]
): SearchResultItem[] {
  if (!data || typeof data !== 'object') throw new Error('API返回的数据格式无效');
  const { list, class: upstreamClasses } = data as { list?: unknown; class?: unknown };
  // 部分源站无结果时返回 list: null（而非 []），视为空结果而非格式错误
  if (list !== null && list !== undefined && !Array.isArray(list)) {
    throw new Error('API返回的数据格式无效');
  }
  const categories = parseVodSourceCategories(upstreamClasses);
  const adultCatalog = mergeAdultVodCatalog(categories, source.adultCatalog);
  const disabled = source.disabledVodKinds;
  const byId = new Map<string, NonNullable<(typeof categories)[number]['kind']>[]>();
  if (Array.isArray(disabled) && disabled.length) {
    for (const category of categories) {
      if (category.typeId && category.kind) {
        const kinds = byId.get(category.typeId) ?? [];
        kinds.push(category.kind);
        byId.set(category.typeId, kinds);
      }
    }
  }
  return (Array.isArray(list) ? list : []).flatMap((item, index) => {
    const native = videos?.[index];
    const vod = item as Record<string, unknown>;
    const typeName = typeof vod.type_name === 'string' ? vod.type_name : undefined;
    const isAdult = matchesAdultVodCatalog(vod, adultCatalog) || source.isAdult || source.adultOnly || isAdultContent(typeName) || undefined;
    if (!isAdult && Array.isArray(disabled) && disabled.length) {
      const id = String(vod.type_id ?? '').trim();
      const declared = byId.get(id);
      if (declared ? declared.every(kind => kind !== 'adult' && disabled.includes(kind)) :
        (Array.isArray(source.disabledVodClassIds) && source.disabledVodClassIds.includes(id))) return [];
      if (!declared && typeName) {
        const kinds = categoryKinds(typeName);
        if (kinds.length && kinds.every(kind => kind !== 'adult' && disabled.includes(kind))) return [];
      }
    }
    return [{
      sourceKey: source.key,
      sourceName: source.name,
      vodId: native?.vodId ?? String(vod.vod_id ?? ''),
      name: native?.name ?? String(vod.vod_name ?? ''),
      pic: artworkUrl(vod.vod_pic, source.url),
      typeName,
      year: isAdult ? cmsYear(vod.vod_year) : typeof vod.vod_year === 'string' ? vod.vod_year : undefined,
      area: typeof vod.vod_area === 'string' ? vod.vod_area : undefined,
      remarks: typeof vod.vod_remarks === 'string' ? vod.vod_remarks : undefined,
      desc: (plainSynopsis(vod.vod_content) || plainSynopsis(vod.vod_blurb))?.slice(0, 1000),
      actor: typeof vod.vod_actor === 'string' ? vod.vod_actor.slice(0, 20000) : undefined,
      ...(native ? { totalEpisodes: native.totalEpisodes, isEnd: native.isEnd } : episodeMetadata(vod)),
      sourceUrl: source.url,
      isAdult,
      ...(isAdult && { typeId: String(vod.type_id ?? '').trim() || undefined }),
      ...(isAdult && { cmsMetadata: cmsCatalogMetadata(vod, source.url) }),
      ...(isAdult && typeof vod.vod_play_url === 'string' && { playbackFingerprint: cmsPlaybackFingerprint(vod.vod_play_url) }),
    }];
  });
}

/**
 * 从 vod_play_url 中提取分集地址：格式 源1$$$源2，集1$URL1#集2$URL2。
 * 部分源（如量子 lziapi、非凡 ffzy）第一条线路是网页中转页（…/share/xxx，不可播），
 * 真实 m3u8 在后面的线路里，因此优先取包含 m3u8 直链的线路；均无 m3u8 时回退第一条。
 */
export function extractEpisodesFromPlayUrl(playUrl: string): string[] {
  return extractEpisodeList(playUrl).map((ep) => ep.url);
}

function cmsPlaybackFingerprint(playUrl: string): string | undefined {
  if (!playUrl || playUrl.length > 262144) return;
  const groups = extractEpisodeGroups(playUrl).map(group => group.map(episode => episode.url));
  if (groups.length) return createHash('sha256').update(JSON.stringify(groups)).digest('hex');
}

export function cmsCatalogFingerprint(rows: Record<string, unknown>[], total: unknown, categories: VodSourceCategory[]): string | undefined {
  if (typeof total !== 'number' && !(typeof total === 'string' && /^\d+$/.test(total))) return;
  const count = Number(total);
  if (!Number.isSafeInteger(count) || count < rows.length || rows.length < 3 || !categories.length) return;
  const ids = new Set<string>();
  const playback = new Set<string>();
  const samples: string[] = [];
  for (const row of rows.slice(0, 40)) {
    const id = String(row?.vod_id ?? '');
    const title = typeof row?.vod_name === 'string' ? titleIdentity(row.vod_name) : '';
    const urls = typeof row?.vod_play_url === 'string' ? cmsPlaybackFingerprint(row.vod_play_url) : undefined;
    if (!/^[\w-]{1,128}$/.test(id) || !title || !urls || ids.has(id)) return;
    const year = catalogYear(String(row.vod_year ?? ''));
    ids.add(id);
    playback.add(urls);
    samples.push(JSON.stringify([id, title, year, urls]));
  }
  if (playback.size < 3) return;
  const classes = categories.map(({ name, typeId, kind }) => JSON.stringify([name.normalize('NFKC').trim(), typeId, kind])).sort();
  return createHash('sha256').update(JSON.stringify([count, samples.sort(), classes])).digest('hex');
}

function extractEpisodeGroups(playUrl: string): { url: string; label: string }[][] {
  if (!playUrl) return [];
  return playUrl
    .split('$$$')
    .map((group) =>
      group
        .split('#')
        .map((ep) => {
          const parts = ep.split('$');
          return { url: parts.length > 1 ? parts[1] : '', label: parts[0]?.trim() || '' };
        })
        .filter(({ url }) => url.startsWith('http://') || url.startsWith('https://'))
    )
    .filter((eps) => eps.length > 0);
}

export function extractEpisodeList(playUrl: string): { url: string; label: string }[] {
  const groups = extractEpisodeGroups(playUrl);
  if (groups.length === 0) return [];
  return groups.find((eps) => eps.some(({ url }) => url.includes('.m3u8'))) ?? groups[0];
}

/** 从简介文本中兜底提取 m3u8 链接 */
export function extractM3u8FromText(text: string): string[] {
  if (!text) return [];
  const matches = text.match(M3U8_PATTERN) || [];
  return matches.map((link) => link.replace(/^\$/, ''));
}

/** 详情 JSON 响应 → 统一详情 */
export function parseDetail(
  data: unknown,
  source: Pick<SourceConfig, 'key' | 'name' | 'url' | 'isAdult' | 'adultOnly' | 'adultCatalog'>,
  native?: CmsEpisodes
): VideoDetail {
  const d = data as { list?: Record<string, unknown>[]; class?: unknown };
  if (!d || !Array.isArray(d.list) || d.list.length === 0) {
    throw new Error('获取到的详情内容无效');
  }
  const vod = d.list[0];
  const categories = parseVodSourceCategories(d.class);
  const evidence = mergeAdultVodCatalog(categories, source.adultCatalog);
  const adult = source.isAdult || source.adultOnly || isAdultContent(str(vod.type_name)) || matchesAdultVodCatalog(vod, evidence);
  const labeled = native ? [] : extractEpisodeList(String(vod.vod_play_url ?? ''));
  const episodes = native?.episodes ?? (labeled.length ? labeled.map(ep => ep.url) : extractM3u8FromText(String(vod.vod_content ?? '')));
  const labels = native?.episodeLabels ?? (labeled.length ? labeled.map(ep => ep.label) : undefined);
  return {
    episodes,
    ...(labels && { episodeLabels: labels }),
    videoInfo: {
      ...(adult && { isAdult: true }),
      ...(adult && { typeId: String(vod.type_id ?? '').trim() || undefined }),
      title: str(vod.vod_name),
      cover: artworkUrl(vod.vod_pic, source.url),
      desc: plainSynopsis(vod.vod_content) || plainSynopsis(vod.vod_blurb),
      typeName: str(vod.type_name),
      year: adult ? cmsYear(vod.vod_year) : str(vod.vod_year),
      area: str(vod.vod_area),
      director: str(vod.vod_director),
      actor: str(vod.vod_actor),
      remarks: str(vod.vod_remarks),
      ...episodeMetadata(vod),
      sourceKey: source.key,
      sourceName: source.name,
      sourceUrl: source.url,
      ...(adult && { cmsMetadata: cmsCatalogMetadata(vod, source.url) }),
    },
  };
}

function str(v: unknown): string | undefined {
  const s = typeof v === 'string' ? v.trim() : '';
  return s || undefined;
}

function cmsLabel(value: unknown, limit = 120): string | undefined {
  const label = plainSynopsis(value)?.replace(/\s+/g, ' ').trim().slice(0, limit);
  if (label && !/^(?:-+|0+(?:[.:]0+)*|暂无|未知|无|null|none|n\/a)$/i.test(label)) return label;
}

function cmsYear(value: unknown): string | undefined {
  const year = typeof value === 'number' ? String(value) : str(value);
  if (year && /^(?:19|20)\d{2}$/.test(year)) return year;
}

function cmsDate(value: unknown): string | undefined {
  const parts = typeof value === 'string' ? value.trim().match(/^((?:19|20)\d{2})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})日?(?=$|[ T（(])/) : undefined;
  if (!parts) return;
  const date = `${parts[1]}-${parts[2].padStart(2, '0')}-${parts[3].padStart(2, '0')}`;
  if (date === '1970-01-01') return;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(date)) return date;
}

function positiveNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER) return n;
}

function cmsProductionCompany(vod: Record<string, unknown>): string | undefined {
  for (const field of ['vod_production_company', 'vod_company', 'vod_studio', 'production_company',
    'production_companies', 'productionCompany', 'productionCompanies', 'studio']) {
    const value = vod[field];
    if (!value) continue;
    const entries = Array.isArray(value) ? value.slice(0, 8) : [value];
    const names = uniqueAdultTags(entries.flatMap(entry =>
      cmsLabel(entry && typeof entry === 'object' && 'name' in entry ? entry.name : entry, 80) ?? []));
    if (names.length) return names.join('、');
  }
}

function cmsCatalogMetadata(vod: Record<string, unknown>, sourceUrl: string): CmsCatalogMetadata {
  const tags = uniqueAdultTags([vod.vod_class, vod.vod_tag].flatMap(value => {
    const terms = Array.isArray(value) ? value.slice(0, 40) : [value];
    return terms.flatMap(term => plainSynopsis(term)?.split(/[、，,|｜/／;；\n]+/).slice(0, 40)
      .flatMap(part => cmsLabel(part, 40) ?? []) ?? []);
  })).slice(0, 24);
  const alternateTitle = cmsLabel(vod.vod_sub) ?? cmsLabel(vod.vod_en);
  const title = str(vod.vod_name);
  const duration = cmsLabel(typeof vod.vod_duration === 'number' ? String(vod.vod_duration) : vod.vod_duration, 32);
  const score = positiveNumber(vod.vod_score);
  return {
    tags: tags.length ? tags : undefined,
    catalogNumber: cmsLabel(vod.vod_number ?? vod.vod_sn ?? vod.vod_code, 48),
    alternateTitle: alternateTitle && alternateTitle !== title ? alternateTitle : undefined,
    alternateCover: artworkUrl(vod.vod_pic_thumb, sourceUrl),
    director: cmsLabel(vod.vod_director),
    productionCompany: cmsProductionCompany(vod),
    releaseDate: cmsDate(vod.vod_pubdate),
    updatedDate: cmsDate(vod.vod_time),
    language: cmsLabel(vod.vod_lang, 40),
    duration: duration && /^\d{1,3}$/.test(duration) ? `${duration} 分钟` : duration,
    score: score !== undefined && score <= 10 ? score : undefined,
    scoreVotes: positiveNumber(vod.vod_score_num),
    views: positiveNumber(vod.vod_hits),
  };
}

function episodeMetadata(vod: Record<string, unknown>): { isEnd?: boolean; totalEpisodes?: number } {
  const total = Number(vod.vod_total);
  return {
    ...(vod.vod_isend === 1 || vod.vod_isend === '1' ? { isEnd: true } : {}),
    ...(Number.isSafeInteger(total) && total > 0 && total <= 100000 ? { totalEpisodes: total } : {}),
  };
}

/**
 * 部分源的列表接口不返回播放地址，需要爬详情页 HTML 提取 m3u8。
 * 与旧版 handleSpecialSourceDetail 对齐。
 */
export function parseDetailPageHtml(
  html: string,
  source: { key: string; name: string; url: string },
  native?: CmsEpisodes
): VideoDetail {
  const episodes = native?.episodes ?? [...new Set(extractM3u8FromText(html))].map(url => url.split('(')[0]);

  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const descMatch = html.match(/<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/);

  return {
    episodes,
    videoInfo: {
      title: titleMatch ? titleMatch[1].trim() : undefined,
      desc: plainSynopsis(descMatch?.[1]),
      sourceKey: source.key,
      sourceName: source.name,
      sourceUrl: source.url,
    },
  };
}

/** 敏感分类过滤（成人内容过滤，关键词与旧版保持一致） */
const ADULT_KEYWORDS = [
  '福利', '擦边短剧', '擦边', '里番动漫', '门事件', '萝莉少女', '制服诱惑', '国产传媒',
  'cosplay', '黑丝诱惑', '无码', '日本无码', '有码', '日本有码', 'SWAG',
  '网红主播', '色情片', '同性片', '福利视频', '无码高清', '有码高清', '91视频', '自拍偷拍', 'mini传媒', '福利片',
];

export function isAdultContent(typeName: string | undefined): boolean {
  if (!typeName) return false;
  return typeName.split(/[、，,|｜/／;；]+/).some(part =>
    isExplicitAdultCategory(part) || (!isEthicsCategory(part) && ADULT_KEYWORDS.some(keyword => part.includes(keyword))));
}

export function filterAdultResults<T extends { typeName?: string; isAdult?: boolean }>(items: T[], enabled: boolean): T[] {
  if (!enabled) return items;
  return items.filter(item => !item.isAdult && !isAdultContent(item.typeName));
}

/**
 * 仅将独立数字或明确的「第 N 季」后缀作为季数别名。
 *
 * `bareNeedsSpace` 区分两侧：
 * - 查询侧传 false：用户习惯直接输入「庆余年2」，数字前没有空格也得认成季数
 * - 标题侧保持 true：必须有空格，避免把片名自带的数字（「电影2」）误判成第二季
 */
function parseSeasonSuffix(
  title: string,
  allowAnnotations = false,
  bareNeedsSpace = true
): { base: string; season: number; explicit: boolean } | undefined {
  // 标题侧允许「第二季」后跟任意附注：粤语、预告片、【影视解说】、无分隔符的「第二季粤语」都算
  const explicitPattern = allowAnnotations
    ? /^(.*?)\s*第\s*([1-9]\d?|[一二两三四五六七八九十]{1,3})\s*季.*$/u
    : /^(.*?)\s*第\s*([1-9]\d?|[一二两三四五六七八九十]{1,3})\s*季$/u;
  const explicit = title.trim().match(explicitPattern);
  const bare = title.trim().match(bareNeedsSpace ? /^(.*?)\s+([1-9]\d?)$/u : /^(.*?)\s*([1-9]\d?)$/u);
  const match = explicit ?? bare;
  if (!match || !normalizeTitle(match[1])) return undefined;
  const value = match[2];
  const digits = '零一二三四五六七八九';
  let season = Number(value);
  if (!Number.isFinite(season)) {
    const chinese = value.replace('两', '二');
    if (/^[一二三四五六七八九]$/u.test(chinese)) {
      season = digits.indexOf(chinese);
    } else if (/^[一二三四五六七八九]?十[一二三四五六七八九]?$/u.test(chinese)) {
      const [tens, units] = chinese.split('十');
      season = (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
    }
  }
  if (!Number.isFinite(season)) return undefined;
  return { base: match[1], season, explicit: Boolean(explicit) };
}

/** 数字必须完整命中，避免第 2 季误匹配 12 或 20。 */
function includesKeyword(title: string, keyword: string): boolean {
  if (!title || !keyword) return false;
  let index = title.indexOf(keyword);
  while (index >= 0) {
    const before = title[index - 1] ?? '';
    const after = title[index + keyword.length] ?? '';
    if ((!/^\d/u.test(keyword) || !/\d/u.test(before)) &&
        (!/\d$/u.test(keyword) || !/\d/u.test(after))) return true;
    index = title.indexOf(keyword, index + 1);
  }
  return false;
}

/**
 * 关键词只解析一次。
 * filterRelevantResults 会对同一个查询过滤几百上千条结果，
 * 关键词的归一化、季数解析、分词结果对每条都相同，没必要重复算。
 */
interface PreparedQuery {
  normalized: string;
  season?: { base: string; season: number; explicit: boolean };
  tokens: string[];
}

function prepareQuery(wd: string): PreparedQuery | undefined {
  const normalized = normalizeTitle(wd);
  if (!normalized) return undefined;
  return {
    normalized,
    // 查询侧允许「庆余年2」这种无空格写法
    season: parseSeasonSuffix(wd, false, false),
    tokens: wd.trim().split(/\s+/).map(normalizeTitle).filter(Boolean),
  };
}

function matchesPrepared(nName: string, query: PreparedQuery): boolean {
  if (includesKeyword(nName, query.normalized)) return true;
  return query.tokens.length > 1 && query.tokens.every((token) => includesKeyword(nName, token));
}

function isRelevantPrepared(name: string, query: PreparedQuery): boolean {
  const nName = normalizeTitle(name);
  if (!nName) return false;
  const titleSeason = parseSeasonSuffix(name, true);
  if (query.season && titleSeason) {
    if (query.season.season !== titleSeason.season) return false;
    if (query.season.explicit || titleSeason.explicit) {
      const baseQuery = prepareQuery(query.season.base);
      if (baseQuery) return matchesPrepared(normalizeTitle(titleSeason.base), baseQuery);
    }
  }
  return matchesPrepared(nName, query);
}

/**
 * 忽略标点和大小写，多词查询要求每个词都命中。
 * 独立的末尾数字也可匹配明确的中文季数后缀；
 * 标题内部的数字与四位年份不作为季数别名。
 */
export function isRelevant(name: string, wd: string): boolean {
  const query = prepareQuery(wd);
  if (!query) return true;
  return isRelevantPrepared(name, query);
}

/** 丢弃无关结果；即使全部不相关，也不能返回源站的原始目录。 */
export function filterRelevantResults<T extends { name?: string; actor?: string; typeName?: string; remarks?: string }>(items: T[], wd: string): T[] {
  const query = prepareQuery(wd);
  if (!query) return items;
  return items.filter((item) => isRelevantPrepared(item.name || '', query)
    || (actorInCast(wd, item.actor || '') && !isSupplement(item.name || '', item.typeName, item.remarks)));
}
