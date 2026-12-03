import { isHgSource, normalizeHgSourceMeta } from './hg-source';
import { hostnameOf, normalizeUrl, optionalString, sourceGroupLabel } from './source-list';
import { sourceIdentity } from './source-policy';
import type { SourceConfig, SourceListPayload } from './types';

export const VOD_COLLECTION_FORMAT = 'yytv-vod-sources';
const MAX_ROWS = 1000;
export type VodCollectionKind = 'standalone' | 'collection' | 'hg';
export interface VodCollectionMembership { name: string; kind: VodCollectionKind; urls: string[] }
export interface VodCollection { id: string; name: string; kind: VodCollectionKind; rows: SourceConfig[] }

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const label = (value: unknown) => optionalString(value)?.slice(0, 160);

export function writeVodCollections(collections: VodCollection[]) {
  const seen = new Set<string>();
  return {
    format: VOD_COLLECTION_FORMAT, version: 1, name: 'YYTV 点播源',
    collections: collections.flatMap(({ kind, name, rows }) => {
      const groups = new Map<string, Omit<SourceConfig, 'key'>[]>();
      for (const source of rows) {
        const url = normalizeUrl(source.url, true);
        if (!url || seen.has(sourceIdentity(url))) continue;
        if (seen.size >= MAX_ROWS) throw new Error('一次最多导出 1000 个点播源，请减少所选集合。');
        const hg = normalizeHgSourceMeta(source.hg);
        if (source.hg && !hg) continue;
        const group = sourceGroupLabel(source) ?? '';
        const current = groups.get(group) ?? [];
        const { scope, isAdult, preferred } = source;
        current.push({ name: label(source.name) ?? hostnameOf(url), url, detail: normalizeUrl(source.detail, true), scope, isAdult, preferred,
          ...(hg && { hg: { ...hg, capabilities: { catalog: { rankings: isHgSource(source) &&
            object(hg.capabilities?.catalog)?.rankings === true } } } }) });
        groups.set(group, current);
        seen.add(sourceIdentity(url));
      }
      return groups.size ? [{ kind, name: label(name) ?? '点播源集合', groups: [...groups].map(([name, sources]) => ({ ...(name && { name }), sources })) }] : [];
    }),
  };
}

/** Parse the portable format explicitly so external collection formats keep their original rules. */
export function readVodCollections(value: unknown): SourceListPayload | undefined {
  const root = object(value);
  if (root?.format !== VOD_COLLECTION_FORMAT) return;
  if (root.version !== 1 || !Array.isArray(root.collections)) throw new Error('不支持此 YYTV 点播源文件版本。');
  const sources: SourceListPayload['sources'] = [], vodCollections: VodCollectionMembership[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const entry of root.collections) {
    const collection = object(entry);
    const kind = collection?.kind;
    if ((kind !== 'standalone' && kind !== 'collection' && kind !== 'hg') || !Array.isArray(collection?.groups)) continue;
    const urls: string[] = [];
    for (const value of collection.groups) {
      const group = object(value);
      if (!Array.isArray(group?.sources)) continue;
      for (const item of group.sources) {
        const row = object(item);
        const url = normalizeUrl(row?.url, true);
        if (!row || !url) continue;
        const identity = sourceIdentity(url);
        if (seen.has(identity)) { duplicates++; continue; }
        const hg = normalizeHgSourceMeta(row.hg);
        if (row.hg != null && !hg || kind === 'hg' && !hg) continue;
        if (sources.length >= MAX_ROWS) throw new Error('YYTV 点播源文件最多支持 1000 个点播源。');
        sources.push({ name: label(row.name) ?? hostnameOf(url), url, detail: normalizeUrl(row.detail, true),
          ...(row.scope === 'anime' && { scope: 'anime' }), ...(row.isAdult === true && { isAdult: true }),
          ...(typeof row.preferred === 'boolean' && { preferred: row.preferred }),
          ...(label(group.name) && { vodGroup: label(group.name) }), ...(hg && { hg }) });
        urls.push(identity);
        seen.add(identity);
      }
    }
    if (urls.length) vodCollections.push({ kind, name: label(collection.name) ?? '点播源集合', urls });
  }
  if (!sources.length) throw new Error('YYTV 点播源文件中没有可导入的源。');
  return { name: label(root.name) ?? 'YYTV 点播源', sources, liveSources: [], vodCollections, duplicates };
}
