import type { SourceListPayload } from './types';
import { sourceIdentity } from './source-policy';

/**
 * 数据源订阅（LibreTV-SourceList JSON）的纯解析层：只做字段裁剪、去重与上限，
 * 不涉及网络与 SSRF 判定（点播/直播的地址放行策略不同，由调用方按类型分别校验）。
 *
 * 支持三种形态：
 * 1. 完整格式：{ name?, sources: [...点播源], liveSources: [...直播源] }
 * 2. 老格式：只有 sources（或裸数组），直播源为空 —— 保持向后兼容
 * 3. 纯直播订阅：只有 liveSources
 */

export const MAX_VOD_SOURCES = 100;
export const MAX_LIVE_SOURCES = 50;
export const MAX_PORTABLE_LIVE_SOURCES = 1000;
const LIVE_SOURCE_FORMAT = 'yytv-live-sources';

export function isPortableLiveSourceList(value: { format?: unknown } | undefined): boolean {
  return value?.format === LIVE_SOURCE_FORMAT;
}
export function liveSourceIdentity(url: string): string {
  try {
    const address = new URL(url);
    address.hash = '';
    return address.href;
  } catch { return url; }
}

/**
 * 订阅地址统一形态：trim 并去掉尾部斜杠。
 * 手动输入与预置订阅（DEFAULT_SUBSCRIPTIONS）都必须走这一步——
 * 否则同一地址带不带尾斜杠会被存成两条订阅（不同 key 前缀、重复同步、重复拉取）。
 */
export function normalizeSubscriptionUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

interface RawItem {
  name?: unknown;
  url?: unknown;
  detail?: unknown;
  isAdult?: unknown;
  scope?: unknown;
  preferred?: unknown;
  enabled?: unknown;
  epg?: unknown;
  group?: unknown;
  groupName?: unknown;
  vodGroup?: unknown;
}

/**
 * 规范化为 http(s) 地址；trimTrailingSlash 控制是否去掉尾部斜杠（点播去、直播保留）。
 * 导出供 tvbox-parser 复用，保证两种订阅格式的归一化规则完全一致。
 */
export function normalizeUrl(raw: unknown, trimTrailingSlash: boolean): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.username || url.password || trimmed.length > 2048) return undefined;
  } catch {
    return undefined;
  }
  return trimTrailingSlash ? trimmed.replace(/\/+$/, '') : trimmed;
}

export function optionalString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export function sourceGroupLabel(item: { vodGroup?: unknown; group?: unknown; groupName?: unknown }): string | undefined {
  return (optionalString(item.vodGroup) ?? optionalString(item.group) ?? optionalString(item.groupName))?.slice(0, 160);
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * 解析订阅 JSON。
 * @throws 内容既无点播源也无直播源时抛错（提示格式问题）
 */
export function parseSourceListPayload(json: unknown): SourceListPayload {
  const asArray = Array.isArray(json) ? json : null;
  const asObject = asArray ? null : (json as { name?: unknown; sources?: unknown; liveSources?: unknown; format?: unknown; version?: unknown } | null);

  const portableLive = asObject?.format === LIVE_SOURCE_FORMAT;
  if (portableLive && (asObject?.version !== 1 || !Array.isArray(asObject.liveSources) || asObject.sources !== undefined)) {
    throw new Error('不支持此 YYTV 直播源格式');
  }
  const rawVod: RawItem[] = asArray
    ? asArray
    : Array.isArray(asObject?.sources)
      ? (asObject?.sources as RawItem[])
      : [];
  const rawLive: RawItem[] = Array.isArray(asObject?.liveSources) ? (asObject?.liveSources as RawItem[]) : [];

  if (rawVod.length === 0 && rawLive.length === 0) {
    throw new Error('订阅内容格式不正确（缺少 sources / liveSources 数组）');
  }

  // 先去重再截断：上限按去重后的有效条目计，前段重复不挤占名额
  const seenVod = new Set<string>();
  const sources: SourceListPayload['sources'] = [];
  let duplicates = 0, truncated = 0;
  for (const s of rawVod) {
    const url = normalizeUrl(s?.url, true);
    if (!url) continue;
    const identity = sourceIdentity(url);
    if (seenVod.has(identity)) { duplicates++; continue; }
    seenVod.add(identity);
    if (sources.length >= MAX_VOD_SOURCES) { truncated++; continue; }
    const vodGroup = sourceGroupLabel(s);
    sources.push({
      name: optionalString(s?.name) || hostnameOf(url),
      url,
      detail: optionalString(s?.detail),
      isAdult: s?.isAdult === true,
      ...(s?.scope === 'anime' ? { scope: 'anime' as const } : {}),
      ...(typeof s?.preferred === 'boolean' ? { preferred: s.preferred } : {}),
      ...(typeof s?.enabled === 'boolean' ? { enabled: s.enabled } : {}),
      ...(vodGroup ? { vodGroup } : {}),
    });
  }

  const seenLive = new Set<string>();
  const liveSources: SourceListPayload['liveSources'] = [];
  for (const s of rawLive) {
    const url = normalizeUrl(s?.url, false);
    if (!url) continue;
    const identity = liveSourceIdentity(url);
    if (seenLive.has(identity)) { duplicates++; continue; }
    seenLive.add(identity);
    if (portableLive && liveSources.length >= MAX_PORTABLE_LIVE_SOURCES) throw new Error('YYTV 直播源文件最多支持 1000 个源');
    if (!portableLive && liveSources.length >= MAX_LIVE_SOURCES) { truncated++; continue; }
    const epg = normalizeUrl(s?.epg, false);
    liveSources.push({
      name: optionalString(s?.name) || hostnameOf(url),
      url,
      epg,
      ...(typeof s?.enabled === 'boolean' && { enabled: s.enabled }),
    });
  }

  const name = asObject ? optionalString(asObject.name) : undefined;

  return {
    name, sources, liveSources, ...(portableLive && { liveSourceFile: true }), ...(duplicates ? { duplicates } : {}),
    ...(truncated ? { stats: { format: 'libretv', skipped: 0, skippedByReason: {}, truncated } } : {}),
  };
}

export function writeLiveSourceList(rows: SourceListPayload['liveSources']) {
  return {
    format: LIVE_SOURCE_FORMAT,
    version: 1,
    name: 'YYTV 直播源',
    liveSources: rows,
  };
}
