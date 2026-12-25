import type { AdultMediaSection } from './adult-catalog';
import { sourceIdentity } from './source-policy';
import type { SourceConfig } from './types';

export type AdultMatchSourceSelection = Partial<Record<AdultMediaSection, string[]>>;

export function normalizeAdultMatchSources(value: unknown): AdultMatchSourceSelection {
  if (!value || typeof value !== 'object') return {};
  const result: AdultMatchSourceSelection = {};
  for (const section of ['movie', 'anime'] as const) {
    const ids = (value as Record<string, unknown>)[section];
    if (Array.isArray(ids)) result[section] = [...new Set(ids.flatMap(id =>
      typeof id === 'string' && /^https?:\/\//i.test(id) ? [sourceIdentity(id)] : []))];
  }
  return result;
}

export function matchingAdultSources(sources: SourceConfig[], selection: string[] | undefined) {
  if (!selection) return sources;
  const ids = new Set(selection);
  return sources.filter(source => ids.has(sourceIdentity(source.url)));
}
