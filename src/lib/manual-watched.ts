import { catalogYear, titleIdentity } from './catalog';
import { followEpisodeNumber, isExtraLabel, isPreviewLabel, type FollowIdentity } from './following';
import type { SearchResultItem, VideoDetail } from './types';

export interface ManualWatchIdentity extends Pick<FollowIdentity, 'title' | 'year' | 'kind' | 'doubanId' | 'bangumiId'> {
  titleAliases?: readonly string[];
  sourceKey?: string;
  vodId?: string;
}

export interface ManualWatchDetails extends ManualWatchIdentity {
  cover?: string;
  reference?: SearchResultItem;
}

export interface ManualWatch extends ManualWatchDetails {
  /** A mark without a loaded directory applies to the work as a whole. */
  episodes?: number[];
}

export function manualWatchKey(item: ManualWatchIdentity): string {
  if (item.doubanId) return `douban:${item.doubanId}`;
  if (item.bangumiId) return `bangumi:${item.bangumiId}`;
  return JSON.stringify([item.kind || 'unknown', titleIdentity(item.title), item.year || '', item.sourceKey, item.vodId]);
}

function titleKeys(item: ManualWatchIdentity) {
  return [item.title, ...(item.titleAliases ?? [])].map(titleIdentity).filter(Boolean);
}

export function sameManualWatch(a: ManualWatchIdentity, b: ManualWatchIdentity): boolean {
  if (a.doubanId && b.doubanId) return a.doubanId === b.doubanId;
  if (a.bangumiId && b.bangumiId) return a.bangumiId === b.bangumiId;
  if (a.kind && b.kind && a.kind !== 'unknown' && b.kind !== 'unknown' && a.kind !== b.kind) return false;
  const titles = titleKeys(b);
  if (!titleKeys(a).some(title => titles.includes(title))) return false;
  const year = catalogYear(a.year), otherYear = catalogYear(b.year);
  if (year && otherYear) return year === otherYear;
  if (a.sourceKey && a.vodId && a.sourceKey === b.sourceKey && a.vodId === b.vodId) return true;
  return !year && !otherYear && !a.vodId && !b.vodId;
}

export function indexManualWatches(watches: readonly ManualWatch[]) {
  const keys = (item: ManualWatchIdentity) => [
    ...(item.doubanId ? ['douban:' + item.doubanId] : []),
    ...(item.bangumiId ? ['bangumi:' + item.bangumiId] : []),
    ...titleKeys(item).map(title => 'title:' + title),
  ];
  const index = new Map<string, ManualWatch[]>();
  for (const watch of watches) {
    for (const key of new Set(keys(watch))) {
      const rows = index.get(key);
      if (rows) rows.push(watch);
      else index.set(key, [watch]);
    }
  }
  return (item: ManualWatchIdentity) => keys(item).some(key => index.get(key)?.some(watch => sameManualWatch(watch, item)));
}

export function manualWatchEpisodeNumbers(detail: VideoDetail): (number | undefined)[] {
  return detail.episodes.map((_, index) => {
    const label = detail.episodeLabels?.[index] || '';
    if (isPreviewLabel(label) || isExtraLabel(label)) return undefined;
    return followEpisodeNumber(label) ?? index + 1;
  });
}
