'use client';

import { useEffect, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { adultItemSource, saveRankPlaybackSources, type listAdultMetadataBindings } from '@/lib/adult-library';
import { belongsToHSection } from '@/lib/adult-source-policy';
import { adultMetadataCover, applyAdultMetadata, numberedMovieMetadata } from '@/lib/adult-metadata';
import { movieNumber } from '@/lib/adult-movie-number';
import { restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { catalogYear, titleIdentity } from '@/lib/catalog';
import { adultItemTags, uniqueAdultPlaybacks, uniqueAdultTags, type AdultMediaSection } from '@/lib/adult-catalog';
import { searchProfessionalRankEntry } from '@/lib/adult-catalog-queries';
import { professionalRankMatches } from '@/lib/adult-professional-rank-matching';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { AdultMasonry } from './adult-masonry';
import { AdultFavoriteButton } from './adult-favorite-button';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { EmptyState, LoadingState } from './states';
import { AggregatedCard } from './video-card';

const PAGE_SIZE = 40;
type Binding = Awaited<ReturnType<typeof listAdultMetadataBindings>>[number];

function savedReleaseDate(group: Binding[]): string {
  const confirmedDate = group.find(({ match }) => match.date)?.match.date;
  if (confirmedDate) return confirmedDate;
  const confirmedYear = group.map(({ match }) => catalogYear(match.year)).find(Boolean);
  const source = group.find(({ item }) => {
    const metadata = item.cmsMetadata;
    const date = metadata?.releaseDate;
    return date && date !== metadata.updatedDate && (!confirmedYear || date.startsWith(confirmedYear));
  });
  return source?.item.cmsMetadata?.releaseDate || confirmedYear ||
    group.map(({ item }) => catalogYear(item.year)).find(Boolean) || '';
}

export function prepareAdultSavedCatalog(rows: Binding[] | null | undefined, section: AdultMediaSection, query: string, blocked: (item: SearchResultItem) => boolean) {
  if (!rows) return rows;
  const groups = new Map<string, Binding[]>();
  for (const row of rows) {
    const { match } = row;
    const key = section === 'movie' && numberedMovieMetadata(match)
      ? `movie:${movieNumber(match.number ?? '') || match.number}` : match.id;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const text = titleIdentity(query);
  const number = section === 'movie' && text ? movieNumber(query) : undefined;
  return [...groups].flatMap(([key, group]) => {
    group.sort((a, b) => Number(b.rankOnly === true) - Number(a.rankOnly === true) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const [row] = group;
    const { match } = row;
    const enriched = group.map(({ item, match }) => applyAdultMetadata(item, match, section));
    const [display] = enriched;
    if (group.some(({ item, match }, index) => blocked(item) || blocked({ ...enriched[index], name: match.title }))) return [];
    if (text && !(number && number === match.number) && ![match.title, ...match.aliases ?? [], ...match.cast ?? [],
      display.actor, match.number, ...group.map(({ item }) => item.name)].some(value => value && titleIdentity(value).includes(text))) return [];
    const verifiedTags = uniqueAdultTags(group.flatMap(({ match }) => match.tags ?? []));
    const tags = verifiedTags.length ? verifiedTags : enriched.flatMap(adultItemTags);
    return [{ key, group, row, display, tags, verifiedTags, releaseDate: savedReleaseDate(group) }];
  }).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || a.row.match.title.localeCompare(b.row.match.title, 'zh-CN'));
}

type SavedEntry = NonNullable<ReturnType<typeof prepareAdultSavedCatalog>>[number];
type OpenSavedEntry = (item: SearchResultItem, candidates: SearchResultItem[], entryKey: string) => void;

function SavedCatalogCard({ entry, section, sources, onOpen }: {
  entry: SavedEntry;
  section: AdultMediaSection;
  sources: SourceConfig[];
  onOpen: OpenSavedEntry;
}) {
  const { key, group, row, display, tags, releaseDate } = entry;
  const { item, match } = row;
  const savedSources = group.flatMap(({ item, rankOnly }) => {
    if (rankOnly) return [];
    const source = adultItemSource(sources, item);
    if (!source || ((item.typeId || item.typeName) && !belongsToHSection(item, source, section))) return [];
    return [{ ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }];
  });
  const number = match.number;
  const canIdentify = !!number || section === 'anime' && !!(match.date || match.year);
  const lookup = useQuery({
    queryKey: ['adult-saved-playback', section, key, number, sources, row.updatedAt],
    queryFn: canIdentify ? async ({ signal }) => {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
      const search = { id: key, number, title: match.title, date: match.date, year: match.year };
      const result = await searchProfessionalRankEntry(search, sources, section, deadline);
      let found = professionalRankMatches(section, [search], sources, result.list)[0]?.candidates ?? [];
      let incomplete = !!result.failures.length;
      if (!found.length && section === 'anime' && number && (match.date || match.year)) {
        const byTitle = await searchProfessionalRankEntry({ ...search, number: undefined }, sources, section, deadline);
        found = professionalRankMatches(section, [search], sources, byTitle.list)[0]?.candidates ?? [];
        incomplete ||= !!byTitle.failures.length;
      }
      return { items: await saveRankPlaybackSources(row, found, signal, section), incomplete };
    } : skipToken,
    enabled: false,
    retry: false,
  });
  const candidates = uniqueAdultPlaybacks([...new Map([...savedSources, ...(lookup.data?.items ?? [])]
    .map(candidate => [JSON.stringify([candidate.sourceKey, candidate.vodId]), candidate])).values()]);
  const sourceCover = section === 'anime' ? group.map(({ item }) => item.pic || item.cmsMetadata?.alternateCover).find(Boolean) : undefined;
  const metadataCover = adultMetadataCover(section, match.cover);
  const cover = sourceCover || metadataCover || display.pic;
  const fallbackCover = sourceCover ? metadataCover : display.pic;
  const first = candidates[0];
  const canSearch = canIdentify && !!sources.length && !first;
  const sourceStatus = first ? `${candidates.length} 个播放来源` : canSearch
    ? lookup.isSuccess && !lookup.data.incomplete ? '暂无匹配片源' : '片源待匹配'
    : '暂无可用播放源';
  const sourceAction = canSearch && <button type="button" className="btn-ghost btn-sm shrink-0"
    disabled={lookup.isFetching} onClick={() => void lookup.refetch()}>
    {lookup.isFetching ? '正在查找…' : lookup.isFetched ? '重新查找' : '查找片源'}
  </button>;
  const openItem = first ?? (!row.rankOnly ? item : undefined);
  return <AggregatedCard group={{ key, name: match.title, year: catalogYear(releaseDate), typeName: display.typeName, pic: cover,
    items: openItem ? [applyAdultMetadata(openItem, match, section)] : [] }}
    catalogSection={section} showQuality={false} showAdultBadge={false} movieMetadata={section === 'anime' ? match : numberedMovieMetadata(match)} catalogTags={tags}
    status={number && <p className="mb-1.5 text-sm text-muted">番号 <span className="font-medium text-content">{number}</span></p>}
    supplementalPosters={fallbackCover && fallbackCover !== cover ? [fallbackCover] : undefined}
    sourceSummaryLabel={sourceStatus} sourceAction={sourceAction}
    coverAction={openItem && <AdultFavoriteButton item={openItem} candidates={group.filter(binding => !binding.rankOnly).map(({ item }) => item)}
      section={section} variant="cover" />}
    onOpen={() => { if (openItem) onOpen(openItem, candidates, key); }} />;
}

export function AdultSavedCatalog({ section, entries, sources, query, hasSavedRows, filteringTags, onOpen }: {
  section: AdultMediaSection;
  entries: ReturnType<typeof prepareAdultSavedCatalog>;
  sources: SourceConfig[];
  query: string;
  hasSavedRows: boolean;
  filteringTags: boolean;
  onOpen: OpenSavedEntry;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const canLoadMore = (entries?.length ?? 0) > limit;
  useEffect(() => {
    if (!entries) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore));
    return () => cancelAnimationFrame(frame);
  }, [canLoadMore, entries, limit]);

  if (entries === undefined) return <LoadingState label="正在读取片库…" />;
  if (entries === null) return <EmptyState variant="plain" title="暂时无法读取片库" />;
  if (!entries.length) return <EmptyState variant="plain" title={filteringTags ? '没有同时符合所选标签的片目' : query ? '片库中暂无匹配片目' : '片库暂无可显示的片目'}
    description={query || hasSavedRows ? undefined : '源库和榜单中补全成功的片目会自动收录。'} />;

  return <>
    <AdultMasonry>{entries.slice(0, limit).map(entry =>
      <SavedCatalogCard key={entry.key} entry={entry} section={section} sources={sources} onOpen={onOpen} />)}</AdultMasonry>
    {canLoadMore && <InfiniteCatalogLoader auto compact loading={false} error={false} onLoad={async () => setLimit(count => count + PAGE_SIZE)} />}
  </>;
}
