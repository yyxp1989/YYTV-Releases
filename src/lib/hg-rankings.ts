import type { SearchResultItem } from './types';

export const HG_RANKINGS = [
  { id: 'hot', name: '热榜', metric: '热力指数' },
  { id: 'recommend', name: '推荐榜', metric: '推荐指数' },
  { id: 'potential', name: '潜力榜', metric: '潜力指数' },
] as const;

export type HgRankingKind = typeof HG_RANKINGS[number]['id'];

export function isHgRankingKind(value: unknown): value is HgRankingKind {
  return HG_RANKINGS.some(ranking => ranking.id === value);
}

export interface HgRankEntry {
  item: SearchResultItem;
  position: number;
  metricValue?: number;
}
