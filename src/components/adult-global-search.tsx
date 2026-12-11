'use client';

import { useMemo, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { adultSectionOf, type AdultMediaSection, type AdultSection } from '@/lib/adult-catalog';
import { adultAnimeAlias } from '@/lib/adult-anime-aliases';
import { ADULT_RANK_TTL_MS, readAdultAnimeRankForSearch, searchAdultSources } from '@/lib/adult-catalog-queries';
import { adultItemId, adultRankBindingId, listAdultMetadataBindings } from '@/lib/adult-library';
import { adultMetadataCover, type AdultMetadataCandidate } from '@/lib/adult-metadata';
import { itemMovieNumber } from '@/lib/adult-movie-number';
import type { ProfessionalRankEntry } from '@/lib/adult-professional-rankings';
import { ADULT_SEARCH_ORIGINS, adultAnimeSearchMatcher, adultSearchItemMatches, adultSearchMatcher, adultSearchSourceDate, mergeAdultSearchHits, type AdultSearchOrigin } from '@/lib/adult-search';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { AdultFavoriteButton } from './adult-favorite-button';
import { AdultMasonry } from './adult-masonry';
import { useLanAdultCatalog, useLanAdultLibrary } from './lan-adult-library';
import { prepareAdultSavedCatalog, SavedCatalogCard, type SavedEntry } from './adult-saved-catalog';
import { EmptyState, LoadingState } from './states';
import { AggregatedCard } from './video-card';

const KINDS = [{ id: 'short', label: '短剧' }, { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' }] as const;
const ALL_KIND = { id: 'all', label: '全部' } as const;
type SearchHit = {
  key: string;
  ids: string[];
  section: AdultSection;
  title: string;
  number?: string;
  date?: string;
  origin: AdultSearchOrigin;
  item?: SearchResultItem;
  saved?: SavedEntry;
  poster?: string;
};

type Selection = {
  item: SearchResultItem;
  candidates?: SearchResultItem[];
  manual?: boolean;
  section: AdultSection;
  savedEntryKey?: string;
  verifiedTags?: string[];
  boundEpisode?: number;
  boundMetadata?: AdultMetadataCandidate;
};

export function AdultGlobalSearch({ query, sources, matchSources, hidden, chain, filmRanks, animeRanks, shortRanks, catalogs,
  rankingItems, ranksLoading, ranksIncomplete, blocked, onOpen }: {
  query: string;
  sources: Record<AdultSection, SourceConfig[]>;
  matchSources: Record<AdultMediaSection, SourceConfig[]>;
  hidden: AdultSection[];
  chain: 'web' | 'app';
  filmRanks: ProfessionalRankEntry[];
  animeRanks: ProfessionalRankEntry[];
  shortRanks: SearchResultItem[];
  catalogs: Record<AdultMediaSection, SearchResultItem[]>;
  rankingItems: Record<AdultMediaSection, SearchResultItem[]>;
  ranksLoading: boolean;
  ranksIncomplete: boolean;
  blocked: (item: Pick<SearchResultItem, 'name' | 'hgMetadata' | 'cmsMetadata' | 'typeName'>) => boolean;
  onOpen: (selection: Selection) => void;
}) {
  const [kindFilter, setKindFilter] = useState<AdultSection | 'all'>('all');
  const [originFilter, setOriginFilter] = useState<AdultSearchOrigin>();
  const kinds = KINDS.filter(({ id }) => !hidden.includes(id));
  const activeKind = kindFilter === 'all' || hidden.includes(kindFilter) ? 'all' : kindFilter;
  const movieEnabled = !hidden.includes('movie');
  const animeEnabled = !hidden.includes('anime');
  const { active: shared } = useLanAdultLibrary();
  const sharedCatalog = useLanAdultCatalog(movieEnabled || animeEnabled);
  const localCatalog = useLiveQuery(async () => {
    if (shared) return;
    const load = (kind: AdultMediaSection, enabled: boolean) => enabled
      ? listAdultMetadataBindings(kind).catch(() => null)
      : Promise.resolve([]);
    const [movie, anime] = await Promise.all([load('movie', movieEnabled), load('anime', animeEnabled)]);
    return { movie, anime };
  }, [movieEnabled, animeEnabled, shared]);
  const stored = shared ? sharedCatalog.data : localCatalog;
  const client = useQueryClient();
  const fullAnimeRank = useQuery({
    queryKey: ['adult-anime-rank-search-index', chain],
    queryFn: ({ signal }) => readAdultAnimeRankForSearch(client, chain, signal),
    enabled: animeEnabled,
    staleTime: query => query.state.data?.incomplete ? 60_000 : ADULT_RANK_TTL_MS,
    retry: false,
  });
  const titleMatcher = useMemo(() => adultSearchMatcher(query), [query]);
  const animeMatcher = useMemo(() => adultAnimeSearchMatcher(query), [query]);
  const animeAlias = useMemo(() => adultAnimeAlias(query, true), [query]);
  const verifiedAnimeAliases = useMemo(() => (stored?.anime ?? []).flatMap(({ item, match }) => {
    const titles = [item.name, item.cmsMetadata?.alternateTitle, match.title, ...(match.aliases ?? [])];
    return titleMatcher(titles) && !blocked(item) ? titles.filter((name): name is string => !!name) : [];
  }), [blocked, stored?.anime, titleMatcher]);
  const sourceSearches = useQueries({
    queries: kinds.map(({ id }) => ({
      queryKey: ['adult-unified-source-search', id, sources[id], query, id === 'anime' ? verifiedAnimeAliases : undefined],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        searchAdultSources(query, sources[id], id, signal, id === 'anime' ? verifiedAnimeAliases : undefined),
      enabled: !!sources[id].length && (id !== 'anime' || !!stored || sharedCatalog.error),
      staleTime: 60_000,
      retry: false,
    })),
  });
  const sourceLoading = sourceSearches.some(result => result.isFetching);
  const failures = new Set(sourceSearches.flatMap(result => result.data?.failures.map(failure => failure.sourceKey) ?? [])).size;
  const library = useMemo(() => ({
    movie: movieEnabled ? prepareAdultSavedCatalog(stored?.movie, 'movie', '', blocked) : undefined,
    anime: animeEnabled ? prepareAdultSavedCatalog(stored?.anime, 'anime', '', blocked) : undefined,
  }), [animeEnabled, blocked, movieEnabled, stored]);
  const visible = kinds.flatMap(({ id: section, label }, index) => {
    if (activeKind !== 'all' && activeKind !== section) return [];
    const hits: SearchHit[] = [];
    const match = section === 'anime' ? animeMatcher : titleMatcher;
    const appendItem = (item: SearchResultItem, origin: AdultSearchOrigin) => {
      if (!item.isAdult || adultSectionOf(item) !== section || blocked(item)) return;
      const id = adultItemId(section, item);
      hits.push({ key: `${origin}:${id}`, ids: [id], section, title: item.name,
        origin, number: itemMovieNumber(item), date: adultSearchSourceDate(item), item });
    };
    for (const item of sourceSearches[index].data?.list ?? []) {
      if (section !== 'anime' || !animeAlias || adultSearchItemMatches(item, match)) appendItem(item, '源库');
    }
    if (section === 'short') {
      for (const item of shortRanks) if (adultSearchItemMatches(item, match)) appendItem(item, '榜单');
    } else {
      for (const entry of library[section] ?? []) {
        const { match: metadata } = entry.row;
        if (!match([entry.display.name, metadata.title, ...(metadata.aliases ?? []), ...(metadata.cast ?? []),
          ...entry.group.flatMap(({ item }) => [item.name, item.cmsMetadata?.alternateTitle])], metadata.number)) continue;
        const hit: SearchHit = { key: `library:${section}:${entry.key}`, ids: entry.group.map(row => row.id),
          section, title: metadata.title, number: metadata.number, date: entry.releaseDate, origin: '片库', saved: entry };
        hits.push(hit);
        if (entry.group.some(row => row.rankOnly)) hits.push({ ...hit, origin: '榜单' });
      }
      for (const item of catalogs[section]) if (adultSearchItemMatches(item, match)) appendItem(item, '源库');
      for (const item of rankingItems[section]) if (adultSearchItemMatches(item, match)) appendItem(item, '榜单');
      const completeAnimeRanks = fullAnimeRank.data?.entries;
      const ranked = section === 'movie' ? filmRanks
        : completeAnimeRanks && completeAnimeRanks.length >= animeRanks.length ? completeAnimeRanks : animeRanks;
      const bindings = new Map((stored?.[section] ?? []).filter(row => row.rankOnly).map(row => [row.id, row.match]));
      for (const entry of ranked) {
        const id = adultRankBindingId(entry, section);
        const details = bindings.get(id);
        const cmsMetadata = { tags: details?.tags };
        if (blocked({ name: entry.title, cmsMetadata }) ||
          (details && blocked({ name: details.title, cmsMetadata })) ||
          !match([entry.title, details?.title, ...(details?.aliases ?? [])], details?.number || entry.number)) continue;
        hits.push({ key: `rank:${id}`, ids: [id], section, title: details?.title || entry.title, number: details?.number || entry.number,
          date: details?.date || entry.date, origin: '榜单', poster: adultMetadataCover(section, details?.cover || entry.cover) });
      }
    }
    const groups = mergeAdultSearchHits(originFilter ? hits.filter(hit => hit.origin === originFilter) : hits);
    return [{ section, label, groups }];
  });
  const pending = sourceLoading || ranksLoading || (animeEnabled && fullAnimeRank.isFetching) || (!stored && !sharedCatalog.error && (movieEnabled || animeEnabled));
  const incomplete = sourceSearches.some(result => result.isError) || ranksIncomplete || fullAnimeRank.data?.incomplete || sharedCatalog.error || stored?.movie === null || stored?.anime === null;
  const total = visible.reduce((sum, section) => sum + section.groups.length, 0);
  return <div>
    <div className="mb-5 flex flex-wrap items-start gap-x-6 gap-y-2">
      <div className="adult-search-filter flex items-start gap-3" role="group" aria-label="搜索内容分类">
        <span className="shrink-0 py-2 text-sm text-muted">分类</span>
        <div className="flex flex-wrap gap-1.5">
          {[ALL_KIND, ...kinds].map(({ id, label }) => <button type="button"
            key={id} className="btn-ghost" aria-pressed={activeKind === id}
            onClick={() => setKindFilter(id)}>{label}</button>)}
        </div>
      </div>
      <div className="adult-search-filter flex items-start gap-3" role="group" aria-label="搜索结果来源">
        <span className="shrink-0 py-2 text-sm text-muted">来源</span>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn-ghost" aria-pressed={!originFilter}
            onClick={() => setOriginFilter(undefined)}>全部来源</button>
          {ADULT_SEARCH_ORIGINS.map(origin => <button type="button" key={origin} className="btn-ghost"
            aria-pressed={originFilter === origin} onClick={() => setOriginFilter(origin)}>{origin}</button>)}
        </div>
      </div>
    </div>
    {total === 0 && (pending ? <LoadingState label="正在搜索 H…" /> :
      <EmptyState variant="plain" title={incomplete || failures ? '暂无已确认的匹配结果' : '未找到匹配片目'} />)}
    {total > 0 && pending && <p role="status" className="mb-3 text-sm text-muted">正在补查榜单和点播源…</p>}
    {(incomplete || failures > 0) && <p role="status" className="mb-3 text-sm text-muted">
      {failures > 0 ? `${failures} 个点播源暂未响应` : '部分搜索来源暂不可用'}
      {failures > 0 && incomplete ? ' · 部分榜单或片库未能读取' : ''}
    </p>}
    {visible.filter(section => section.groups.length > 0).map(({ section, label, groups }) => <section key={section} className="mb-6">
      <h2 className="mb-2 text-lg font-semibold">
        {originFilter ? `${label} · ${originFilter}` : label} <span className="text-sm text-muted">{groups.length}</span>
      </h2>
      <AdultMasonry>{groups.map(({ key, hits, origins }) => {
        const saved = hits.find(hit => hit.saved)?.saved;
        const candidates = [...new Map(hits.flatMap(({ item }) => item ? [[adultItemId(section, item), item] as const] : [])).values()];
        const badges = <div className="mb-1 flex flex-wrap gap-1">{ADULT_SEARCH_ORIGINS.filter(origin => origins.has(origin))
          .map(origin => <span key={origin} className="tag bg-chip text-content">{origin}</span>)}</div>;
        if (saved && section !== 'short') return <SavedCatalogCard key={key} section={section} entry={saved}
          badges={badges} sources={sources[section]} matchSources={matchSources[section]} additionalSources={candidates}
          onOpen={(item, found, savedEntryKey, preferred) => onOpen({ item, candidates: found, section, savedEntryKey,
            verifiedTags: saved.verifiedTags, manual: preferred?.manual, boundEpisode: preferred?.episode, boundMetadata: preferred?.match })} />;
        const head = hits[0];
        const best = candidates[0];
        const catalogSection = section !== 'short' ? section : undefined;
        return <AggregatedCard key={key} catalogSection={catalogSection}
          group={{ key, name: head.title, pic: best?.pic || hits.find(hit => hit.poster)?.poster, year: head.date,
            typeName: best?.typeName, items: candidates }}
          showQuality={false} showAdultBadge={false}
          status={<>{badges}{!best && <p className="text-sm text-muted">尚未确认片源</p>}</>}
          showSourceFooter={!!best}
          coverAction={best && <AdultFavoriteButton item={best} candidates={candidates} section={section} variant="cover" />}
          onOpen={(item, found, manual) => onOpen({ item, candidates: found, manual, section })} />;
      })}</AdultMasonry>
    </section>)}
  </div>;
}
