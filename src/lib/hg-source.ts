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

/** 校验并规范化插件包；返回 null 表示不是可导入的 hg.json。 */
export function parseHgPackage(raw: unknown): { pkg: HgPackage; meta: HgSourceMeta } | null {
  if (!isHgPackage(raw)) return null;
  const manifest = raw.manifest;
  const id = text(manifest.id, 128);
  const name = text(manifest.name, 80);
  const version = text(manifest.version, 32);
  const apiVersion = text(manifest.apiVersion, 16);
  const origins = (manifest.network as Record<string, unknown>)?.origins;
  const origin = Array.isArray(origins) ? origins.map(isHttpsOrigin).find(Boolean) : null;
  if (!id || !/^[A-Za-z0-9._-]{2,128}$/.test(id) || !name || !version || !origin) return null;
  const codeBytes = Buffer.byteLength(raw.code, 'utf8');
  if (codeBytes > MAX_CODE_BYTES) return null;
  const channels = readChannels((manifest.catalog as Record<string, unknown> | undefined)?.channels);
  const decryptRaw = (manifest.media as Record<string, unknown> | undefined)?.imageDecrypt;
  let imageDecrypt: HgSourceMeta['imageDecrypt'];
  if (decryptRaw && typeof decryptRaw === 'object') {
    const d = decryptRaw as Record<string, unknown>;
    const algorithm = text(d.algorithm, 32).toLowerCase();
    const key = text(d.key, 64);
    const iv = text(d.iv, 64);
    if (algorithm === 'aes-128-cbc' && key && iv) imageDecrypt = { algorithm, key, iv };
  }
  const pattern = text((manifest.links as Record<string, unknown> | undefined)?.videoIdPathPattern, 120);
  return {
    pkg: raw,
    meta: {
      id, version, apiVersion: apiVersion || '1', origin, name, channels,
      ...(imageDecrypt ? { imageDecrypt } : {}),
      ...(pattern ? { videoIdPattern: pattern } : {}),
      ...(manifest.capabilities && typeof manifest.capabilities === 'object' ? { capabilities: manifest.capabilities as Record<string, unknown> } : {}),
    },
  };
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

/** This package also labels some adult videos as “原创”. Its post channel is separate from VOD. */
export function isAdultHgCatalog(meta?: HgSourceMeta): boolean {
  return meta?.id === 'com.hghubx.huangguo' && Array.isArray(meta.channels) &&
    meta.channels.some(channel => channel?.kind === 'video' && typeof channel.label === 'string' && isExplicitAdultCategory(channel.label));
}

export function hgChannelsToCategories(meta: HgSourceMeta): VodSourceCategory[] {
  const adult = isAdultHgCatalog(meta);
  return meta.channels.flatMap(channel => channel.kind === 'post' ? [] : [{
    name: channel.label,
    typeId: channel.id,
    kind: adult || isExplicitAdultCategory(channel.label) ? 'adult' : 'tv',
  }]);
}
