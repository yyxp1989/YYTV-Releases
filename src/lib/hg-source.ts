import type { SourceConfig, SourceListPayload, VodSourceCategory } from './types';
import { isExplicitAdultCategory } from './vod-source-categories';

/** HGhub 插件包（hg.json）的静态描述。只保留导入、展示与取源需要的字段。 */
export interface HgChannel {
  id: string;
  label: string;
  kind?: string;
}

export interface HgSourceMeta {
  /** manifest.id，例如 com.hghubx.huangguo */
  id: string;
  version: string;
  apiVersion: string;
  /** manifest.network.origins[0]，所有接口都在这个源上 */
  origin: string;
  name: string;
  channels: HgChannel[];
  /** manifest.media.imageDecrypt，仅用于封面等图片解密 */
  imageDecrypt?: { algorithm: string; key: string; iv: string };
  /** manifest.links.videoIdPathPattern，用于识别站内视频链接 */
  videoIdPattern?: string;
  capabilities?: Record<string, unknown>;
}

export interface HgPackage {
  schemaVersion: number;
  manifest: {
    id: string;
    name: string;
    version: string;
    apiVersion: string;
    network?: { origins?: unknown; mediaOrigins?: unknown };
    catalog?: { channels?: unknown; shortcuts?: unknown };
    media?: { imageDecrypt?: unknown };
    links?: { videoIdPathPattern?: unknown };
    capabilities?: unknown;
  };
  code: string;
  updateUrls?: unknown;
}

const MAX_CODE_BYTES = 2 * 1024 * 1024;
const HTTP_URL = /^https?:\/\//i;

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function isHttpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function readChannels(raw: unknown): HgChannel[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), channels: HgChannel[] = [];
  for (const value of raw) {
    if (!value || typeof value !== 'object') continue;
    const row = value as Record<string, unknown>;
    const id = text(row.id, 64);
    const label = text(row.label, 48);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const kind = text(row.kind, 24);
    channels.push({ id, label, ...(kind ? { kind } : {}) });
    if (channels.length >= 40) break;
  }
  return channels;
}

/** 判断载荷是否是一个 HGhub 插件包；只做结构识别，不执行 code。 */
export function isHgPackage(value: unknown): value is HgPackage {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  if (row.schemaVersion !== 1 || typeof row.code !== 'string' || !row.code.trim()) return false;
  const manifest = row.manifest;
  if (!manifest || typeof manifest !== 'object') return false;
  const m = manifest as Record<string, unknown>;
  return typeof m.id === 'string' && typeof m.name === 'string' && typeof m.version === 'string'
    && Boolean(m.network && typeof m.network === 'object');
}

export function normalizeHgSourceMeta(raw: unknown): HgSourceMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const id = text(value.id, 128), name = text(value.name, 80), version = text(value.version, 32);
  const origin = isHttpsOrigin(value.origin);
  if (!/^[A-Za-z0-9._-]{2,128}$/.test(id) || !name || !version || !origin) return null;
  const channels = readChannels(value.channels);
  const pattern = text(value.videoIdPattern, 120);
  const decrypt = value.imageDecrypt as Record<string, unknown> | undefined;
  const algorithm = text(decrypt?.algorithm, 32).toLowerCase(), key = text(decrypt?.key, 64), iv = text(decrypt?.iv, 64);
  return {
    id, version, apiVersion: text(value.apiVersion, 16) || '1', origin, name, channels,
    ...(algorithm === 'aes-128-cbc' && key && iv ? { imageDecrypt: { algorithm, key, iv } } : {}),
    ...(pattern ? { videoIdPattern: pattern } : {}),
    ...(value.capabilities && typeof value.capabilities === 'object' && !Array.isArray(value.capabilities)
      ? { capabilities: value.capabilities as Record<string, unknown> } : {}),
  };
}

/** 校验并规范化插件包；返回 null 表示不是可导入的 hg.json。 */
export function parseHgPackage(raw: unknown): { pkg: HgPackage; meta: HgSourceMeta } | null {
  if (!isHgPackage(raw) || Buffer.byteLength(raw.code, 'utf8') > MAX_CODE_BYTES) return null;
  const manifest = raw.manifest;
  const origins = manifest.network?.origins;
  const meta = normalizeHgSourceMeta({
    id: manifest.id, name: manifest.name, version: manifest.version, apiVersion: manifest.apiVersion,
    origin: Array.isArray(origins) ? origins.map(isHttpsOrigin).find(Boolean) : undefined,
    channels: manifest.catalog?.channels, imageDecrypt: manifest.media?.imageDecrypt,
    videoIdPattern: manifest.links?.videoIdPathPattern, capabilities: manifest.capabilities,
  });
  return meta ? { pkg: raw, meta } : null;
}

/** 从纯文本解析；供导入流程复用。非 JSON 或非 hg.json 返回 null。 */
export function parseHgPackageText(textValue: string): { pkg: HgPackage; meta: HgSourceMeta } | null {
  const trimmed = textValue.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return parseHgPackage(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

/** 插件包转成一条导入候选（点播源）。 */
export function hgPayloadFromPackage(textValue: string, sourceUrl?: string): SourceListPayload | null {
  const parsed = parseHgPackageText(textValue);
  if (!parsed) return null;
  const { pkg, meta } = parsed;
  const declared = Array.isArray(pkg.updateUrls) ? pkg.updateUrls.map(value => text(value, 2048)).find(value => HTTP_URL.test(value)) : '';
  const url = (sourceUrl && HTTP_URL.test(sourceUrl) ? sourceUrl : declared || `https://${new URL(meta.origin).hostname}/hg.json`).replace(/\/+$/, '');
  const payload: SourceListPayload = {
    name: meta.name,
    sources: [{ name: meta.name, url, hg: meta }],
    liveSources: [],
  };
  return payload;
}

export function isHgSource(source: SourceConfig | null | undefined): source is SourceConfig & { hg: HgSourceMeta } {
  return Boolean(source && source.hg && typeof source.hg.origin === 'string' && /^https:\/\//i.test(source.hg.origin));
}

/** 该源同时用「原创」标记 H 分页视频，帖子频道独立于点播。 */
export function isAdultHgCatalog(meta?: HgSourceMeta): boolean {
  return meta?.id === 'com.hghubx.huangguo' && Array.isArray(meta.channels) &&
    meta.channels.some(channel => channel?.kind === 'video' && typeof channel.label === 'string' && isExplicitAdultCategory(channel.label));
}

export function hgSourceHasRankings(meta: HgSourceMeta): boolean {
  const catalog = meta.capabilities?.catalog;
  return isAdultHgCatalog(meta) || Boolean(catalog && typeof catalog === 'object' && 'rankings' in catalog && catalog.rankings === true);
}

export function hgChannelsToCategories(meta: HgSourceMeta): VodSourceCategory[] {
  const adult = isAdultHgCatalog(meta);
  return meta.channels.flatMap(channel => channel.kind === 'post' ? [] : [{
    name: channel.label,
    typeId: channel.id,
    kind: adult || isExplicitAdultCategory(channel.label) ? 'adult' : 'tv',
  }]);
}
