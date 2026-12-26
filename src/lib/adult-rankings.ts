import { adultSectionOf, type AdultMediaSection } from './adult-catalog';
import type { SearchResultItem } from './types';

export const ADULT_VIEW_RANK_PAGE_LIMIT = 2;
const BOARD_LIMIT = 50;

type ViewCandidate = { item: SearchResultItem; metricValue: number };

export function adultViewRankings(items: SearchResultItem[], section: AdultMediaSection) {
  const bySource = new Map<string, Map<string, ViewCandidate>>();
  for (const item of items) {
    const metricValue = item.cmsMetadata?.views;
    if (!item.isAdult || !item.name.trim() || !item.vodId || adultSectionOf(item) !== section ||
        metricValue === undefined || !Number.isSafeInteger(metricValue) || metricValue <= 0) continue;
    const candidates = bySource.get(item.sourceKey) ?? new Map<string, ViewCandidate>();
    if (!candidates.has(item.vodId)) candidates.set(item.vodId, { item, metricValue });
    bySource.set(item.sourceKey, candidates);
  }
  return new Map([...bySource].map(([key, candidates]) => {
    const sorted = [...candidates.values()].sort((a, b) => b.metricValue - a.metricValue);
    let position = 0;
    return [key, sorted.slice(0, BOARD_LIMIT).map((row, index) => {
      if (row.metricValue !== sorted[index - 1]?.metricValue) position = index + 1;
      return { ...row, position };
    })];
  }));
}
