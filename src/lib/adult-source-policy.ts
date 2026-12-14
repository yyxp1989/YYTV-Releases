import { adultSectionOf, hasAdultCatalogMetadata, hSectionOfCategory, type AdultMediaSection, type AdultSection } from './adult-catalog';
import { isAdultHgCatalog, isHgSource } from './hg-source';
import { animeAdapter, sourcesForKind, sourceSupportsKind } from './source-policy';
import { adultVodCatalog, isEthicsCategory } from './vod-source-categories';
import type { SearchResultItem, SourceConfig, VodSourceCategory } from './types';

export function assignHCatalogs(categories: VodSourceCategory[], fixed: boolean, overrides?: Record<string, AdultMediaSection>) {
  const marked = categories.flatMap(row => {
    if (isEthicsCategory(row.name)) return [];
    const manual = row.typeId && overrides?.[row.typeId];
    if (!manual && !fixed && row.kind !== 'adult') return [];
    const hSection = manual || hSectionOfCategory(row.name) || row.hSection;
    return hSection ? [{ ...row, kind: 'adult' as const, hSection }] : [];
  });
  const scoped = (section: AdultMediaSection) => {
    const matching = marked.filter(row => row.hSection === section);
    if (!matching.length) return;
    const other = categories.filter(row => !matching.some(category => category.typeId === row.typeId && category.name === row.name));
    return adultVodCatalog([...matching, ...other.map(row => ({ ...row, kind: undefined }))]);
  };
  return { movie: scoped('movie'), anime: scoped('anime') };
}

export function sourceSupportsHSection(source: SourceConfig, section?: AdultSection): boolean {
  if (!sourceSupportsKind(source, 'adult')) return false;
  if (!section) return true;
  if (section === 'short') return isAdultHgCatalog(source.hg);
  if (isHgSource(source) || animeAdapter(source)) return false;
  const catalog = source.hCatalogs?.[section];
  return Boolean(hCategoryIds(source, section).length || ((source.isAdult || source.adultOnly) && Array.isArray(catalog?.names) && catalog.names.length));
}

export function sourcesForHSection(sources: SourceConfig[], section: AdultSection) {
  return sourcesForKind(sources, 'adult').filter(source => sourceSupportsHSection(source, section));
}

export function hCategoryIds(source: SourceConfig, section: AdultMediaSection): string[] {
  const ids = source.hCatalogs?.[section]?.ids;
  return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string' && /^\d{1,16}$/.test(id)))].slice(0, 80) : [];
}

export function belongsToHSection(item: Pick<SearchResultItem, 'typeId' | 'typeName' | 'cmsMetadata' | 'isAdult' | 'totalEpisodes' | 'hSection'>,
  source: SourceConfig, section?: AdultSection): boolean {
  if (!item.isAdult) return false;
  if (!section) return true;
  if (!hasAdultCatalogMetadata(section)) return adultSectionOf(item) === 'short';
  if (item.typeName && isEthicsCategory(item.typeName)) return false;
  const catalog = source.hCatalogs?.[section];
  const ids = hCategoryIds(source, section);
  if (item.typeId && ids.length) return ids.includes(item.typeId);
  return Boolean(item.typeName && Array.isArray(catalog?.names) && catalog.names.includes(item.typeName.normalize('NFKC').trim().slice(0, 48)));
}
