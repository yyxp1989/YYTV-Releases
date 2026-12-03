import { adultItemTags, adultTagKey } from './adult-catalog';
import type { SearchResultItem } from './types';

export interface AdultContentFilters { keywords: string[]; tags: string[] }
export const ADULT_FILTER_PRESET_VERSION = 2;
const addedDefaultTags = ['轮乱', '乱伦'];

export function defaultAdultContentFilters(): AdultContentFilters {
  return { keywords: [], tags: ['母子', '父女', ...addedDefaultTags] };
}

function filterTerms(values: unknown, limit: number): string[] {
  if (!Array.isArray(values)) return [];
  const terms = new Map<string, string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const term = value.trim().slice(0, 80);
    const key = adultTagKey(term);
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
  const saved = value && typeof value === 'object' ? value as { presetVersion?: unknown; presetApplied?: unknown } : undefined;
  if (saved?.presetVersion === ADULT_FILTER_PRESET_VERSION) return filters;
  if (saved?.presetApplied !== true && !filters.keywords.length && !filters.tags.length) return defaultAdultContentFilters();
  return { ...filters, tags: filterTerms([...addedDefaultTags, ...filters.tags], 500) };
}

export function adultContentMatcher(filters: AdultContentFilters) {
  const keywords = filters.keywords.map(adultTagKey);
  const blockedTags = new Set(filters.tags.map(adultTagKey));
  return (item: SearchResultItem): boolean => {
    const tags = adultItemTags(item).map(adultTagKey);
    if (blockedTags.size && tags.some(tag => blockedTags.has(tag))) return true;
    if (!keywords.length) return false;
    const fields = [adultTagKey(item.name), ...tags];
    return keywords.some(keyword => fields.some(text => text.includes(keyword)));
  };
}
