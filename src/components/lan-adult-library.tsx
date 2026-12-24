'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { adultItemId, adultItemSource, adultLibrary, listAdultMetadataBindings, toggleAdultFavorite } from '@/lib/adult-library';
import { readAnimePlaybackLinks } from '@/lib/adult-anime-links';
import { belongsToHSection, sourceSupportsHSection } from '@/lib/adult-source-policy';
import { api } from '@/lib/client-api';
import { desktopReadingLibrary } from '@/lib/books/lan-reading-desktop';
import type { LanAdultFavoriteChange, LanAdultHistoryChange, LanAdultLibrary, LanAdultRequest, LanAdultResponse } from '@/lib/lan-server';
import { sourceSupportsKind } from '@/lib/source-policy';
import { selectedVodSources, useAppStore } from '@/lib/store';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { useAuth } from './auth';
import { mergeLanSources, useLocalVodSources, useVodSources } from './use-vod-sources';

export const LAN_ADULT_LIBRARY_KEY = ['lan-h-library'] as const;

function validHItem(item: SearchResultItem | undefined): item is SearchResultItem {
  if (!item) return false;
  const text = [item.pic, item.typeName, item.typeId, item.year, item.area, item.remarks, item.desc, item.actor, item.sourceUrl,
    item.cmsMetadata?.alternateTitle, item.cmsMetadata?.alternateCover, item.cmsMetadata?.catalogNumber,
    item.cmsMetadata?.productionCompany, item.cmsMetadata?.releaseDate, item.cmsMetadata?.series];
  const numbers = [item.totalEpisodes, item.hgMetadata?.availableEpisodes, item.hgMetadata?.score, item.cmsMetadata?.score];
  const tags = [item.hgMetadata?.tags, item.cmsMetadata?.tags];
  return item.isAdult === true && typeof item.name === 'string' && !!item.name.trim() && item.name.length <= 512 &&
    typeof item.vodId === 'string' && !!item.vodId && item.vodId.length <= 512 && typeof item.sourceKey === 'string' &&
    text.every(value => value === undefined || typeof value === 'string') &&
    numbers.every(value => value === undefined || Number.isFinite(value)) &&
    tags.every(value => value === undefined || Array.isArray(value) && value.every(tag => typeof tag === 'string'));
}

async function changeDesktopHistory(change: LanAdultHistoryChange, sources: SourceConfig[]) {
  if ('remove' in change) {
    await adultLibrary.history.delete(change.remove);
    return {};
  }
  const entry = change.entry;
  const { item, origin, section } = entry;
  if (!['short', 'movie', 'anime'].includes(section) || !validHItem(item) || !validHItem(origin) ||
      entry.id !== adultItemId(section, origin) || !Number.isSafeInteger(entry.index) || entry.index < 0 ||
      !Number.isSafeInteger(entry.episodeCount) || entry.episodeCount <= entry.index ||
      !Number.isFinite(entry.duration) || entry.duration <= 0 ||
      !Number.isFinite(entry.position) || entry.position < 0 ||
      !Number.isFinite(entry.watchedAt) || entry.watchedAt < 0 || typeof entry.completed !== 'boolean' ||
      entry.episodeLabel !== undefined && typeof entry.episodeLabel !== 'string') {
    throw new Error('观看进度无效');
  }
  const source = adultItemSource(sources, item);
  if (!source || !sourceSupportsHSection(source, section) || !belongsToHSection(item, source, section)) {
    throw new Error('该片源已停用');
  }
  const viewing = { ...entry, item: { ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
    position: entry.completed ? entry.duration : Math.min(entry.position, entry.duration), watchedAt: Math.min(entry.watchedAt, Date.now()) };
  return adultLibrary.transaction('rw', adultLibrary.history, async () => {
    const existing = await adultLibrary.history.get(viewing.id);
    if (existing && existing.watchedAt > viewing.watchedAt) return { entry: existing };
    await adultLibrary.history.put(viewing);
    return { entry: viewing };
  });
}

async function desktopLibrary(request: LanAdultRequest): Promise<LanAdultResponse> {
  if (request.part === 'catalog') {
    const [movie, anime] = await Promise.all([listAdultMetadataBindings('movie'), listAdultMetadataBindings('anime')]);
    return { movie, anime };
  }
  if (!useAppStore.persist.hasHydrated()) throw new Error('片源尚未就绪');
  const enabled = selectedVodSources({ ...useAppStore.getState(), adultPageEnabled: true });
  if (request.part === 'vod-sources') return {
    sources: enabled.filter(source => ['movie', 'tv', 'anime'].some(kind => sourceSupportsKind(source, kind)))
      .map(({ key, name, url, detail, preferred, scope, vodKinds, disabledVodKinds, disabledVodClassIds, adultCatalog }) =>
        ({ key, name, url, detail, preferred, scope, vodKinds, disabledVodKinds, disabledVodClassIds, adultCatalog })),
  };
  const sources = enabled.filter(source => (['short', 'movie', 'anime'] as const).some(section => sourceSupportsHSection(source, section)));
  if (request.part === 'history') return changeDesktopHistory(request.change, sources);
  const { change } = request;
  if (change) {
    const { item, section, ids, selected } = change;
    if (!validHItem(item) || ids.some(id => JSON.parse(id)?.[0] !== section) || !ids.includes(adultItemId(section, item))) {
      throw new Error('收藏请求无效');
    }
    const source = adultItemSource(sources, item);
    if (selected && (!source || !sourceSupportsHSection(source, section) || !belongsToHSection(item, source, section))) {
      throw new Error('该片源已停用');
    }
    const saved = source ? { ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url } : item;
    await toggleAdultFavorite(saved, section, ids, selected);
  }
  const [favorites, history] = await Promise.all([
    adultLibrary.favorites.toArray(),
    adultLibrary.history.orderBy('watchedAt').reverse().toArray(),
  ]);
  const anime = new Set(favorites.filter(row => row.section === 'anime').map(row => row.id));
  const links = anime.size ? await readAnimePlaybackLinks().catch(() => undefined) : undefined;
  const animeLinks = [...links ?? []].filter(([id]) => anime.has(id));
  return { sources, favorites, animeLinks, history };
}

const LanAdultLibraryContext = createContext<{
  active: boolean;
  data?: LanAdultLibrary;
  error: boolean;
  refresh: () => Promise<boolean>;
  saveFavorite: (change: LanAdultFavoriteChange) => Promise<void>;
  changeHistory: (change: LanAdultHistoryChange) => Promise<void>;
}>({
  active: false, error: false, refresh: async () => false, saveFavorite: async () => {}, changeHistory: async () => {},
});

export function LanAdultLibraryProvider({ children }: { children: ReactNode }) {
  const { lanAdultPageEnabled, verified } = useAuth();
  const pathname = usePathname();
  const active = lanAdultPageEnabled === true && verified;
  const onAdultPage = pathname === '/adult' || pathname === '/watch' && typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('kind') === 'adult';
  const client = useQueryClient();
  const query = useQuery({
    queryKey: LAN_ADULT_LIBRARY_KEY,
    queryFn: ({ signal }) => api.lanAdultLibrary(signal),
    enabled: active && onAdultPage,
    staleTime: 5000,
    refetchInterval: 12_000,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop?.onLanDataRequest) return;
    return desktop.onLanDataRequest(async (nonce, request) => {
      if (request.part === 'local-bookshelf') {
        const result = await import('@/lib/books/local-bookshelf').then(module => module.readBookshelf(request)).catch(() => ({ status: 503 }));
        await desktop.lanDataReply(nonce, result).catch(() => {});
        return;
      }
      const needsReading = request.part === 'reading' || request.part === 'reading-source' || request.part === 'reading-change';
      const library = await (needsReading ? desktopReadingLibrary(request) : desktopLibrary(request)).catch(() => undefined);
      await desktop.lanDataReply(nonce, library).catch(() => {});
    });
  }, []);

  const saveFavorite = async (change: LanAdultFavoriteChange) => {
    const data = await api.lanAdultLibrary(AbortSignal.timeout(7000), change);
    await client.cancelQueries({ queryKey: LAN_ADULT_LIBRARY_KEY });
    client.setQueryData(LAN_ADULT_LIBRARY_KEY, data);
  };
  const changeHistory = useCallback(async (change: LanAdultHistoryChange) => {
    const { entry } = await api.changeLanAdultHistory(change);
    await client.cancelQueries({ queryKey: LAN_ADULT_LIBRARY_KEY });
    client.setQueryData<LanAdultLibrary>(LAN_ADULT_LIBRARY_KEY, data => {
      if (!data) return data;
      const id = 'entry' in change ? change.entry.id : change.remove;
      const history = (data.history ?? []).filter(row => row.id !== id);
      const cached = data.history?.find(row => row.id === id);
      if (entry) history.unshift(cached && cached.watchedAt > entry.watchedAt ? cached : entry);
      return { ...data, history };
    });
  }, [client]);
  return <LanAdultLibraryContext.Provider value={{
    active, data: active ? query.data : undefined, error: query.isError && !query.data,
    refresh: async () => (await query.refetch()).isSuccess, saveFavorite, changeHistory,
  }}>{children}</LanAdultLibraryContext.Provider>;
}

export const useLanAdultLibrary = () => useContext(LanAdultLibraryContext);

export function useLanAdultCatalog(enabled: boolean) {
  const { active } = useLanAdultLibrary();
  const query = useQuery({
    queryKey: ['lan-h-catalog'],
    queryFn: ({ signal }) => api.lanAdultCatalog(signal),
    enabled: active && enabled,
    staleTime: 60_000,
    refetchInterval: active && enabled ? 60_000 : false,
  });
  return { data: active ? query.data : undefined, error: active && query.isError && !query.data, retry: query.refetch };
}

export function usePlaybackVodSources(adult: boolean, includeCooling = false): SourceConfig[] {
  const local = useLocalVodSources(includeCooling);
  const ordinary = useVodSources(includeCooling, undefined, !adult);
  const { data } = useLanAdultLibrary();
  return useMemo(() => adult ? mergeLanSources(local, data?.sources) : ordinary, [adult, data?.sources, local, ordinary]);
}
