'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useShallow } from 'zustand/react/shallow';
import { api } from '@/lib/client-api';
import { sourceIdentity, sourceSupportsKind } from '@/lib/source-policy';
import type { SourceConfig } from '@/lib/types';
import type { VodSourceBindings } from '@/lib/vod-source-tags';
import { selectedVodSources, useAppStore } from '@/lib/store';
import { useAdultPageEnabled, useAuth } from './auth';

export function useLocalVodSources(includeCooling = false, bindings?: VodSourceBindings) {
  const adultPageEnabled = useAdultPageEnabled();
  const selection = useAppStore(useShallow(state => ({
    customAPIs: state.customAPIs, envSources: state.envSources, selectedKeys: state.selectedKeys,
    subscriptions: state.subscriptions, sourceHealth: includeCooling ? undefined : state.sourceHealth,
    sourcePreferences: state.sourcePreferences, sourceChecks: state.sourceChecks,
    vodSourceTags: state.vodSourceTags, vodSourceBindings: bindings ?? state.vodSourceBindings, adultPageEnabled,
  })));
  return useMemo(() => selectedVodSources(selection), [selection]);
}

export function mergeLanSources(local: SourceConfig[], shared?: SourceConfig[]) {
  if (!shared?.length) return local;
  const sharedUrls = new Set(shared.map(source => sourceIdentity(source.url)));
  const sharedKeys = new Set(shared.map(source => source.key));
  return [...shared, ...local.filter(source => !sharedKeys.has(source.key) && !sharedUrls.has(sourceIdentity(source.url)))];
}

export function useLanVodSources(enabled = true) {
  const { verified, lanAdultPageEnabled } = useAuth();
  const active = verified && lanAdultPageEnabled !== undefined && enabled;
  const query = useQuery({
    queryKey: ['lan-vod-sources'],
    queryFn: ({ signal }) => api.lanVodSources(signal),
    enabled: active,
    staleTime: 15_000,
    refetchInterval: active ? 30_000 : false,
    refetchOnWindowFocus: true,
  });
  return {
    active,
    sources: active ? query.data?.sources : undefined,
    pending: active && query.isPending,
    error: active && query.isError && !query.data,
    retry: query.refetch,
  };
}

export function useVodSources(includeCooling = false, bindings?: VodSourceBindings, includeLan = true) {
  const local = useLocalVodSources(includeCooling, bindings);
  const { active, sources } = useLanVodSources(!bindings && includeLan);
  const { lanCategories } = useAuth();
  return useMemo(() => {
    if (!active || !lanCategories) return mergeLanSources(local, sources);
    const kinds = lanCategories.filter(kind => kind === 'movie' || kind === 'tv' || kind === 'anime');
    const scoped = local.flatMap(source => {
      const vodKinds = kinds.filter(kind => sourceSupportsKind(source, kind));
      return vodKinds.length ? [{ ...source, vodKinds }] : [];
    });
    return mergeLanSources(scoped, sources);
  }, [active, lanCategories, local, sources]);
}
