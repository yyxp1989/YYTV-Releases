import type { AdultMediaSection } from './adult-catalog';
import { isHgSource, normalizeHgSourceMeta } from './hg-source';
import { hostnameOf, normalizeUrl, optionalString, sourceGroupLabel } from './source-list';
import { sourceIdentity } from './source-policy';
import { manualVodTags, vodTagOptions, type VodBindingTag, type VodSourceTagId, type VodSourceTags } from './vod-source-tags';
import type { SourceConfig, SourceListPayload } from './types';

export const VOD_COLLECTION_FORMAT = 'yytv-vod-sources';
const MAX_ROWS = 1000;
export type VodCollectionKind = 'standalone' | 'collection' | 'hg';
export interface VodCollectionMembership { name: string; kind: VodCollectionKind; urls: string[] }
export interface VodCollection { id: string; name: string; kind: VodCollectionKind; rows: (SourceConfig & { enabled?: boolean })[] }

export interface PortableVodTags {
  names: string[];
  assignments: VodSourceTagId[];
  excluded: VodSourceTagId[];
  disabled: VodBindingTag[];
  hCategories?: Record<string, AdultMediaSection>;
}

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const label = (value: unknown) => optionalString(value)?.slice(0, 160);

export function writeVodCollections(collections: VodCollection[], tags?: VodSourceTags) {
  const seen = new Set<string>();
  const customNames = new Map(vodTagOptions(tags?.names ?? []).map(({ id, name }) => [id, name]));
  return {
    format: VOD_COLLECTION_FORMAT, version: 1, name: 'YYTV 点播源',
    collections: collections.flatMap(({ kind, name, rows }) => {
      const groups = new Map<string, (SourceListPayload['sources'][number] & { classification?: PortableVodTags })[]>();
      for (const source of rows) {
        const url = normalizeUrl(source.url, true);
        if (!url || seen.has(sourceIdentity(url))) continue;
        if (seen.size >= MAX_ROWS) throw new Error('一次最多导出 1000 个点播源，请减少所选集合。');
        const hg = normalizeHgSourceMeta(source.hg);
        if (source.hg && !hg) continue;
        const group = sourceGroupLabel(source) ?? '';
        const current = groups.get(group) ?? [];
        const { scope, isAdult, preferred, enabled } = source;
        const address = sourceIdentity(url);
        const assignments = tags ? manualVodTags(tags, address) : [];
        const excluded = tags?.excludedAssignments?.[address] ?? [];
        const disabled = tags?.disabledCategories?.[address] ?? [];
        const names = [...new Set([...assignments, ...disabled])].flatMap(id => {
          const name = id.startsWith('custom:') ? customNames.get(id as VodSourceTagId) : undefined;
          return name ? [name] : [];
        });
        const hCategories = tags?.hCategoryOverrides?.[address];
        const classification = assignments.length || excluded.length || disabled.length || hCategories
          ? { names, assignments, excluded, disabled, hCategories } : undefined;
        current.push({ name: label(source.name) ?? hostnameOf(url), url, detail: normalizeUrl(source.detail, true), scope, isAdult, preferred, ...(enabled === false && { enabled }), ...(classification && { classification }),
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
  const vodTags: Record<string, PortableVodTags> = Object.create(null);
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
          ...(row.enabled === false && { enabled: false }),
          ...(label(group.name) && { vodGroup: label(group.name) }), ...(hg && { hg }) });
        const classification = object(row.classification);
        if (classification) {
          const names = Array.isArray(classification.names)
            ? classification.names.slice(0, 1000).filter((name): name is string => typeof name === 'string') : [];
          const options = vodTagOptions(names);
          const readIds = (value: unknown) => new Set(Array.isArray(value) ? value : []);
          const assignments = readIds(classification.assignments);
          const excluded = readIds(classification.excluded);
          const disabled = readIds(classification.disabled);
          const hCategories = Object.entries(object(classification.hCategories) ?? {}).slice(0, 1000)
            .filter((entry): entry is [string, AdultMediaSection] => /^\d{1,16}$/.test(entry[0]) && (entry[1] === 'movie' || entry[1] === 'anime'));
          vodTags[identity] = {
            names: options.filter(({ id }) => id.startsWith('custom:')).map(({ name }) => name),
            assignments: options.filter(({ id }) => assignments.has(id)).map(({ id }) => id),
            excluded: options.filter(({ id }) => !id.startsWith('custom:') && excluded.has(id)).map(({ id }) => id),
            disabled: [...options.map(({ id }) => id), 'unknown' as const].filter(id => disabled.has(id)),
            ...(hCategories.length && { hCategories: Object.fromEntries(hCategories) }),
          };
        }
        urls.push(identity);
        seen.add(identity);
      }
    }
    if (urls.length) vodCollections.push({ kind, name: label(collection.name) ?? '点播源集合', urls });
  }
  if (!sources.length) throw new Error('YYTV 点播源文件中没有可导入的源。');
  return { name: label(root.name) ?? 'YYTV 点播源', sources, liveSources: [], vodCollections, duplicates, ...(Object.keys(vodTags).length && { vodTags }) };
}

export function vodCollectionsJson(collections: VodCollection[], maxBytes: number, tags?: VodSourceTags) {
  const payload = writeVodCollections(collections, tags);
  const count = payload.collections.reduce((sum, collection) =>
    sum + collection.groups.reduce((total, group) => total + group.sources.length, 0), 0);
  if (!count) throw new Error('所选集合中没有可导出的点播源。');
  const file = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
  if (file.size > maxBytes) throw new Error('点播源 JSON 超过 2 MB，请减少所选集合。');
  return { file, count };
}
