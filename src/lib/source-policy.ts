import type { SourceCheckTarget, SourceConfig } from './types';
import { isAdultHgCatalog } from './hg-source';

export type SourceMediaKind = 'movie' | 'tv' | 'anime' | 'adult';
export type AnimeAdapter = 'xifan-next' | '2k-anime';
/** A removed source's key must never be reassigned to a different URL stored in playback history. */
export function newImportedSourceKey(prefix = 'custom_import'): string {
  return `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')}`;
}
/** 地址作为偏好身份，避免订阅刷新、改名或重排 key 后丢失用户选择。 */
export function sourcePreferenceKey(url: string): string {
  try { return new URL(url.trim()).toString().replace(/\/+$/, ''); }
  catch { return url.trim().replace(/\/+$/, ''); }
}

export function sourceIdentity(url: string): string {
  try {
    const address = new URL(url);
    address.hash = '';
    address.pathname = address.pathname.replace(/\/+$/, '');
    return address.href.replace(/\/$/, address.search ? '/' : '');
  } catch { return sourcePreferenceKey(url); }
}

export function sourceCheckFingerprint(source: SourceCheckTarget): string {
  const { hg } = source;
  const endpoint = [sourcePreferenceKey(source.url), source.detail ? sourcePreferenceKey(source.detail) : '', source.scope];
  return JSON.stringify(hg
    ? [...endpoint, hg.id, hg.origin, hg.version, hg.apiVersion, hg.channels, hg.imageDecrypt, hg.videoIdPattern, hg.capabilities]
    : endpoint);
}
export function withSourcePreference(source: SourceConfig, preferences?: Record<string, boolean>): SourceConfig {
  const override = preferences?.[sourcePreferenceKey(source.url)];
  return typeof override === 'boolean' ? { ...source, preferred: override } : source;
}
const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
export function animeAdapter(source: Pick<SourceConfig, 'url'>): AnimeAdapter | undefined {
  const host = hostOf(source.url);
  if (['api.xifanacg.com', 'next.xifanacg.com'].includes(host)) return 'xifan-next';
  if (['www.2kdm.com', '2kdm.com'].includes(host)) return '2k-anime';
}
/** Old imports are scoped by known site/name as well; renaming a built-in cannot broaden its scope. */
export function isAnimeOnlySource(source: Pick<SourceConfig, 'url' | 'name' | 'scope'>): boolean {
  return source.scope === 'anime' || !!animeAdapter(source) || /樱花动漫|櫻花動漫|稀饭动漫|稀飯動漫|2k\s*动漫|girigiri|番茄动漫|森之屋动漫|叽哔动漫|海星动漫/i.test(source.name) || ['www.yinhuadm.cc', 'yinhuadm.cc', 'dm1.xfdm.pro'].includes(hostOf(source.url));
}
export function isFixedAdultSource(source: SourceConfig): boolean {
  return source.isAdult === true || isAdultHgCatalog(source.hg);
}
export function sourceSupportsKind(source: SourceConfig, kind?: string): boolean {
  const fixedAdult = isFixedAdultSource(source);
  if (kind === 'adult') return source.hasAdultCatalog ??
    Boolean(fixedAdult || source.adultOnly || source.adultCatalog?.ids?.length || source.adultCatalog?.names?.length);
  if (fixedAdult || source.adultOnly || source.hasGeneralCatalog === false) return false;
  if (kind !== 'anime' && isAnimeOnlySource(source)) return false;
  const bound = Array.isArray(source.vodKinds) ? source.vodKinds : undefined;
  if (!bound) return true;
  if (kind === 'movie' || kind === 'tv' || kind === 'anime') return bound.includes(kind);
  return true;
}
export function sourcesForKind(sources: SourceConfig[], kind?: string): SourceConfig[] {
  const eligible = sources.filter(source => sourceSupportsKind(source, kind));
  return eligible.sort((a, b) => Number(b.preferred === true) - Number(a.preferred === true));
}
export function isAnimeEpisodeReference(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.search && !u.hash && (
      u.hostname === 'next.xifanacg.com' && /^\/anime\/\d+(?:-[\w-]+)?\/play\/\d+$/.test(u.pathname) ||
      u.hostname === 'www.2kdm.com' && /^\/vodplay\/\d+-\d+-\d+\.html$/.test(u.pathname)
    );
  } catch { return false; }
}
