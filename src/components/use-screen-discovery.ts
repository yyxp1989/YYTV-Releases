'use client';

import { useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { uniqueScreenDiscoveryEntries, type ScreenDiscoverySelection, type ScreenKind } from '@/lib/screen-discovery';
import { useAuth } from './auth';

export function useScreenDiscovery(kind: ScreenKind, selection: ScreenDiscoverySelection, enabled = true) {
  const { verified } = useAuth();
  const query = useInfiniteQuery({
    queryKey: ['screen-discovery', kind, selection.section, selection.chart || ''], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.screenDiscovery(kind, selection, pageParam, signal),
    getNextPageParam: (last, pages, start) => {
      if (last.nextStart === undefined || last.nextStart <= start) return undefined;
      const seen = new Set(pages.slice(0, -1).flatMap(page => page.entries.map(entry => entry.item.doubanId || entry.item.id)));
      if (last.entries.length && last.entries.every(entry => seen.has(entry.item.doubanId || entry.item.id))) return undefined;
      return last.nextStart;
    }, staleTime: 600000, gcTime: 3600000, retry: 1, enabled: verified && enabled,
  });
  const entries = useMemo(() => uniqueScreenDiscoveryEntries(query.data?.pages.flatMap(page => page.entries) || []), [query.data]);
  const warnings = [...new Set(query.data?.pages.flatMap(page => page.feeds.filter(feed => feed.error).map(feed => `${feed.label}：${feed.error}`)) || [])];
  return { query, entries, warnings };
}
