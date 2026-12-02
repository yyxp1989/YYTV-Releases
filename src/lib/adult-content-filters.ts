import type { SearchResultItem } from './types';

export interface AdultContentFilters { keywords: string[]; tags: string[] }

export function defaultAdultContentFilters(): AdultContentFilters {
  return { keywords: [], tags: ['母子', '父女'] };
}

const identity = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

function filterTerms(values: unknown, limit: number): string[] {
  if (!Array.isArray(values)) return [];
  const terms = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const term = value.trim().slice(0, 80);
    const key = identity(term);
    if (!key || terms.has(key)) continue;
    terms.set(key, term);
    if (terms.size >= limit) break;
  }
  return [...terms.values()];
}

export function normalizeAdultContentFilters(value: unknown): AdultContentFilters {
  const filters = value && typeof value === 'object' ? value as Partial<AdultContentFilters> : {};
  return { keywords: filterTerms(filters.keywords, 100), tags: filterTerms(filters.tags, 500) };
}

export function restoreAdultContentFilters(value: unknown): AdultContentFilters {
  const filters = normalizeAdultContentFilters(value);
  const presetApplied = value && typeof value === 'object' && 'presetApplied' in value && value.presetApplied === true;
  // 旧版即使未打开 H 分页的屏蔽设置，也会保存空列表。
  return presetApplied || filters.keywords.length || filters.tags.length ? filters : defaultAdultContentFilters();
}

export function adultContentMatcher(filters: AdultContentFilters) {
  const keywords = filters.keywords.map(identity);
  const blockedTags = new Set(filters.tags.map(identity));
  return (item: SearchResultItem): boolean => {
    const tags = item.hgMetadata?.tags ?? [];
    if (blockedTags.size && tags.some(tag => blockedTags.has(identity(tag)))) return true;
    if (!keywords.length) return false;
    const fields = [item.name, ...tags].map(identity);
    return keywords.some(keyword => fields.some(text => text.includes(keyword)));
  };
}
