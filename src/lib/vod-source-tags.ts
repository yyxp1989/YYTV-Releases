import { isAnimeOnlySource, sourceCheckFingerprint, sourceIdentity, type SourceMediaKind } from './source-policy';
import { isAdultHgCatalog } from './hg-source';
import { adultVodCatalog } from './vod-source-categories';
import type { SourceCheckRecord, SourceConfig, VodSourceCategory } from './types';

type BuiltInTag = NonNullable<VodSourceCategory['kind']>;
export type VodSourceTagId = BuiltInTag | `custom:${string}`;
export type VodSourceFilter = VodSourceTagId | 'all' | 'unknown';
export type VodSourceTag = { id: VodSourceTagId; name: string };
export interface VodSourceTags {
  names: string[];
  assignments: Record<string, VodSourceTagId>;
  additionalAssignments?: Record<string, VodSourceTagId[]>;
}

export type VodBindingTag = Exclude<VodSourceFilter, 'all'>;
export type VodSourceBindings = Record<Exclude<SourceMediaKind, 'adult'>, VodBindingTag[]>;

export const VOD_BINDING_TYPES = [
  { id: 'movie', name: '电影' }, { id: 'anime', name: '动漫' }, { id: 'tv', name: '剧集' },
] as const;
export const DEFAULT_VOD_SOURCE_BINDINGS: VodSourceBindings = { movie: ['movie'], anime: ['anime'], tv: ['tv'] };
export const NO_MATCHING_VOD_SOURCES = '没有符合分类绑定的已启用点播源，请到「设置 → 点播源」检查分类和启用状态。';

export const BUILT_IN_VOD_TAGS: ReadonlyArray<{ id: BuiltInTag; name: string }> = [
  { id: 'movie', name: '电影' }, { id: 'tv', name: '剧集' },
  { id: 'anime', name: '动漫' }, { id: 'adult', name: '成人' },
];
const reserved = new Set([...BUILT_IN_VOD_TAGS.map(tag => tag.name), '全部', '待分类', '自动分类']);
export const MAX_VOD_TAG_LENGTH = 40;

export function normalizeVodTagName(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

export function vodTagOptions(names: string[]): VodSourceTag[] {
  const seen = new Set<string>();
  const custom = (Array.isArray(names) ? names : []).flatMap((value): VodSourceTag[] => {
    if (typeof value !== 'string') return [];
    const name = normalizeVodTagName(value);
    const key = name.toLowerCase();
    if (!name || name.length > MAX_VOD_TAG_LENGTH || reserved.has(name) || seen.has(key)) return [];
    seen.add(key);
    return [{ id: `custom:${key}`, name }];
  });
  return [...BUILT_IN_VOD_TAGS, ...custom];
}

export function manualVodTags(state: VodSourceTags, address: string): VodSourceTagId[] {
  const first = state.assignments[address];
  return first ? [first, ...(state.additionalAssignments?.[address] ?? [])] : [];
}

export function matchingSourceCheck(source: SourceConfig, check?: SourceCheckRecord) {
  return check?.fingerprint === sourceCheckFingerprint(source) ? check : undefined;
}

export function sourceVodTags(source: SourceConfig, check?: SourceCheckRecord, manual: readonly VodSourceTagId[] = []): ReadonlySet<Exclude<VodSourceFilter, 'all'>> {
  const categories = matchingSourceCheck(source, check)?.categories ?? [];
  const kinds = new Set<Exclude<VodSourceFilter, 'all'>>(manual);
  if (source.isAdult || isAdultHgCatalog(source.hg)) {
    kinds.add('adult');
  } else if (isAnimeOnlySource(source)) {
    if (!categories.length || categories.some(category => category.kind !== 'adult')) kinds.add('anime');
    if (categories.some(category => category.kind === 'adult')) kinds.add('adult');
  } else {
    for (const category of categories) if (category.kind) kinds.add(category.kind);
  }
  if (!kinds.size) kinds.add('unknown');
  return kinds;
}

export function normalizeVodSourceBindings(value: unknown, names: string[]): VodSourceBindings {
  const saved = value && typeof value === 'object' ? value as Partial<VodSourceBindings> : {};
  const allowed = new Set<VodBindingTag>([...vodTagOptions(names).map(tag => tag.id), 'unknown']);
  const read = (kind: keyof VodSourceBindings) => Array.isArray(saved[kind])
    ? [...new Set(saved[kind].filter(tag => allowed.has(tag) && tag !== 'adult'))] : [...DEFAULT_VOD_SOURCE_BINDINGS[kind]];
  return { movie: read('movie'), anime: read('anime'), tv: read('tv') };
}

export function withVodSourceBindings(
  source: SourceConfig, bindings: VodSourceBindings, tags: VodSourceTags, check?: SourceCheckRecord,
): SourceConfig {
  const categories = sourceVodTags(source, check, manualVodTags(tags, sourceIdentity(source.url)));
  const vodKinds = VOD_BINDING_TYPES.flatMap(({ id }) => bindings[id].some(category => categories.has(category)) ? [id] : []);
  const evidence = matchingSourceCheck(source, check)?.categories;
  const adultCatalog = adultVodCatalog(evidence);
  const adultOnly = isAdultHgCatalog(source.hg) || (
    categories.has('adult') && !categories.has('movie') && !categories.has('tv') && !categories.has('anime') &&
    (!evidence?.length || evidence.every(category => category.kind === 'adult'))
  );
  return { ...source, vodKinds, adultOnly, hasAdultCatalog: categories.has('adult'), adultCatalog: adultCatalog.ids.length || adultCatalog.names.length ? adultCatalog : undefined };
}
