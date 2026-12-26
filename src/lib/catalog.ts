import { inferGroupRemarks } from './remarks';
import type { SearchResultItem } from './types';

export interface AggregatedGroup {
  key: string;
  name: string;
  year?: string;
  typeName?: string;
  pic?: string;
  remarks?: string;
  items: SearchResultItem[];
}

/** 归一化标题和关键词，忽略大小写、空白与标点差异。 */
export function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export const titleIdentity = (name: string) => normalizeTitle(name.normalize('NFKC'));
export const catalogYear = (year?: string) => year?.match(/(?:19|20)\d{2}/)?.[0];

export function sameTitle(a: string, b: string): boolean {
  return Boolean(titleIdentity(a)) && titleIdentity(a) === titleIdentity(b);
}

/** 标点不同属于同一片名；年份和季数仍区分翻拍与续集，缺失年份不另造一部。 */
export function aggregateResults(list: SearchResultItem[], options?: {
  separateSameSourceTitles?: boolean;
  titleKey?: (item: SearchResultItem) => string | undefined;
}): AggregatedGroup[] {
  const buckets = new Map<string, SearchResultItem[]>();
  const seen = new Set<string>();
  for (const item of list) {
    const title = options?.titleKey?.(item) ?? titleIdentity(item.name || '');
    const key = `${item.sourceKey}:${item.vodId}`;
    if (!title || seen.has(key)) continue;
    seen.add(key);
    const bucket = buckets.get(title) || [];
    bucket.push(item);
    buckets.set(title, bucket);
  }
  const groups: AggregatedGroup[] = [];
  for (const [title, items] of buckets) {
    const years = [...new Set(items.map((item) => catalogYear(item.year)).filter(Boolean))];
    const partitions = years.length > 1
      ? [...years.map((year) => items.filter((item) => catalogYear(item.year) === year)), items.filter((item) => !catalogYear(item.year))]
      : [items];
    for (const partition of partitions.filter(part => part.length > 0)) {
      const ambiguous = options?.separateSameSourceTitles && new Set(partition.map(item => item.sourceKey)).size < partition.length;
      for (const matches of ambiguous ? partition.map(item => [item]) : [partition]) {
        const year = matches.map((item) => catalogYear(item.year)).find(Boolean);
        groups.push({
          key: ambiguous ? JSON.stringify([title, year, matches[0].sourceKey, matches[0].vodId]) : `${title}|${year || ''}`,
          name: matches.find((item) => /[·：:]/.test(item.name))?.name || matches[0].name,
          year,
          typeName: matches.find((item) => item.typeName)?.typeName,
          pic: matches.find((item) => item.pic)?.pic,
          remarks: inferGroupRemarks(matches.map((item) => item.remarks)),
          items: matches,
        });
      }
    }
  }
  return groups;
}

export function matchingCandidates(list: SearchResultItem[], title: string, year?: string): SearchResultItem[] {
  const expectedYear = catalogYear(year);
  return list.filter((item) => sameTitle(item.name, title) && (!expectedYear || !catalogYear(item.year) || catalogYear(item.year) === expectedYear));
}
