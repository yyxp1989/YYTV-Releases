import { isAnimeOnlySource, isFixedAdultSource, sourceCheckFingerprint, sourceIdentity, type SourceMediaKind } from './source-policy';
import { adultVodCatalog, isEthicsCategory, reclassifyEthicsCategories } from './vod-source-categories';
import type { SourceCheckRecord, SourceConfig, VodSourceCategory } from './types';
import { assignHCatalogs } from './adult-source-policy';
import type { AdultMediaSection } from './adult-catalog';

type BuiltInTag = NonNullable<VodSourceCategory['kind']>;
export type VodSourceTagId = BuiltInTag | `custom:${string}`;
export type VodSourceFilter = VodSourceTagId | 'all' | 'unknown';
export type VodSourceTag = { id: VodSourceTagId; name: string };
export type VodSourceTagEdits = Partial<Record<VodSourceTagId, boolean>>;
export interface VodSourceTags {
  names: string[];
  assignments: Record<string, VodSourceTagId>;
  additionalAssignments?: Record<string, VodSourceTagId[]>;
  excludedAssignments?: Record<string, VodSourceTagId[]>;
  disabledCategories?: Record<string, VodBindingTag[]>;
  hCategoryOverrides?: Record<string, Record<string, AdultMediaSection>>;
}

export type VodBindingTag = Exclude<VodSourceFilter, 'all'>;
export type VodCategoryUsageEdits = Partial<Record<VodBindingTag, boolean>>;
export type VodSourceBindings = Record<Exclude<SourceMediaKind, 'adult'>, VodBindingTag[]>;

export const VOD_BINDING_TYPES = [
  { id: 'movie', name: '电影' }, { id: 'anime', name: '动漫' }, { id: 'tv', name: '剧集' },
] as const;
export const DEFAULT_VOD_SOURCE_BINDINGS: VodSourceBindings = { movie: ['movie'], anime: ['anime'], tv: ['tv'] };
export const NO_MATCHING_VOD_SOURCES = '没有符合分类绑定的已启用点播源，请到「设置 → 点播源」检查分类和启用状态。';

export const BUILT_IN_VOD_TAGS: ReadonlyArray<{ id: BuiltInTag; name: string }> = [
  { id: 'movie', name: '电影' }, { id: 'tv', name: '剧集' },
  { id: 'anime', name: '动漫' }, { id: 'adult', name: 'H' },
];
const reserved = new Set(['电影', '剧集', '动漫', '成人', '全部', '待分类', '自动分类']);
export const MAX_VOD_TAG_LENGTH = 40;

export function normalizeVodTagName(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

export function vodTagDisplayName({ id, name }: { id: VodBindingTag; name: string }): string {
  return id === 'custom:h' ? `${name}（自定义）` : name;
}

export function vodTagOptions(names: string[], additions: string[] = []): VodSourceTag[] {
  const seen = new Set<string>();
  const newNames = additions.filter(name => typeof name === 'string' && normalizeVodTagName(name).toLowerCase() !== 'h');
  const custom = [...(Array.isArray(names) ? names : []), ...newNames].flatMap((value): VodSourceTag[] => {
    if (typeof value !== 'string') return [];
    const name = normalizeVodTagName(value);
    const key = name.toLowerCase();
    if (!name || name.length > MAX_VOD_TAG_LENGTH || reserved.has(key) || seen.has(key)) return [];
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
  if (check?.fingerprint !== sourceCheckFingerprint(source)) return;
  if (isFixedAdultSource(source) || !check.categories?.some(row => row.kind === 'adult' && isEthicsCategory(row.name))) return check;
  return {
    ...check,
    categories: reclassifyEthicsCategories(check.categories),
    catalogSamples: check.catalogSamples?.map(sample => sample.adult && sample.category && isEthicsCategory(sample.category)
      ? { ...sample, adult: undefined } : sample),
  };
}

export function sourceVodTags(source: SourceConfig, check?: SourceCheckRecord, tags?: VodSourceTags): ReadonlySet<Exclude<VodSourceFilter, 'all'>> {
  const categories = matchingSourceCheck(source, check)?.categories ?? [];
  const address = tags ? sourceIdentity(source.url) : '';
  const kinds = new Set<Exclude<VodSourceFilter, 'all'>>(tags ? manualVodTags(tags, address) : []);
  const fixedAdult = isFixedAdultSource(source);
  if (fixedAdult) {
    kinds.add('adult');
  } else if (isAnimeOnlySource(source)) {
    if (!categories.length || categories.some(category => category.kind !== 'adult')) kinds.add('anime');
    if (categories.some(category => category.kind === 'adult')) kinds.add('adult');
  } else {
    for (const category of categories) if (category.kind) kinds.add(category.kind);
  }
  for (const excluded of tags?.excludedAssignments?.[address] ?? []) {
    if (excluded !== 'adult' || !fixedAdult) kinds.delete(excluded);
  }
  if (!kinds.size) kinds.add('unknown');
  return kinds;
}

export function isVodCategoryEnabled(tags: VodSourceTags, address: string, category: VodBindingTag): boolean {
  return !tags.disabledCategories?.[address]?.includes(category);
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
  const categories = sourceVodTags(source, check, tags);
  const address = sourceIdentity(source.url);
  const enabledCategories = new Set([...categories].filter(category => isVodCategoryEnabled(tags, address, category)));
  const vodKinds = VOD_BINDING_TYPES.flatMap(({ id }) => bindings[id].some(category => enabledCategories.has(category)) ? [id] : []);
  const report = matchingSourceCheck(source, check);
  const overrides = tags.hCategoryOverrides?.[address];
  const evidence = report?.categories?.map(row => row.typeId && overrides?.[row.typeId] && !isEthicsCategory(row.name)
    ? { ...row, kind: 'adult' as const } : row);
  const adultCatalog = adultVodCatalog(evidence);
  const disabledVodKinds = VOD_BINDING_TYPES.flatMap(({ id }) => !isVodCategoryEnabled(tags, address, id) ? [id] : []);
  const disabledClassIds = new Set<string>();
  const availableClassIds = new Set<string>();
  for (const category of evidence ?? []) {
    if (!category.typeId || !category.kind || category.kind === 'adult') continue;
    (disabledVodKinds.includes(category.kind) ? disabledClassIds : availableClassIds).add(category.typeId);
  }
  const disabledVodClassIds = [...disabledClassIds].filter(id => !availableClassIds.has(id)).sort();
  const adultOnly = isFixedAdultSource(source) || Boolean(report?.categoryEvidence === 'catalog' &&
    evidence?.length && evidence.every(category => category.kind === 'adult'));
  return {
    ...source, vodKinds, adultOnly,
    hasAdultCatalog: enabledCategories.has('adult'),
    hasGeneralCatalog: [...enabledCategories].some(category => category !== 'adult'),
    disabledVodKinds: disabledVodKinds.length ? disabledVodKinds : undefined,
    disabledVodClassIds: disabledVodClassIds.length ? disabledVodClassIds : undefined,
    adultCatalog: adultCatalog.ids.length || adultCatalog.names.length ? adultCatalog : undefined,
    hCatalogs: enabledCategories.has('adult') && evidence?.length ? assignHCatalogs(evidence, adultOnly, overrides) : undefined,
  };
}
