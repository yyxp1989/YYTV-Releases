'use client';

import { useEffect, useState } from 'react';
import { adultItemSource, type listAdultMetadataBindings } from '@/lib/adult-library';
import { belongsToHSection } from '@/lib/adult-source-policy';
import { applyAdultMetadata, numberedMovieMetadata } from '@/lib/adult-metadata';
import { movieNumber } from '@/lib/adult-movie-number';
import { restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { catalogYear, titleIdentity } from '@/lib/catalog';
import { adultItemTags, uniqueAdultTags, type AdultMediaSection } from '@/lib/adult-catalog';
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
    const key = numberedMovieMetadata(match) ? `movie:${movieNumber(match.number ?? '') || match.number}` : match.id;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const text = titleIdentity(query);
  const number = section === 'movie' && text ? movieNumber(query) : undefined;
  return [...groups].flatMap(([key, group]) => {
    group.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const [row] = group;
    const { match } = row;
    const enriched = group.map(({ item, match }) => applyAdultMetadata(item, match));
    const [display] = enriched;
    if (group.some(({ item, match }, index) => blocked(item) || blocked({ ...enriched[index], name: match.title }))) return [];
    if (text && !(number && number === match.number) && ![match.title, ...match.aliases ?? [], ...match.cast ?? [],
      display.actor, match.number, ...group.map(({ item }) => item.name)].some(value => value && titleIdentity(value).includes(text))) return [];
    const verifiedTags = uniqueAdultTags(group.flatMap(({ match }) => match.tags ?? []));
    const tags = verifiedTags.length ? verifiedTags : enriched.flatMap(adultItemTags);
    return [{ key, group, row, display, tags, verifiedTags, releaseDate: savedReleaseDate(group) }];
  }).sort((a, b) => b.releaseDate.localeCompare(a.releaseDate) || a.row.match.title.localeCompare(b.row.match.title, 'zh-CN'));
}

export function AdultSavedCatalog({ section, entries, sources, query, hasSavedRows, filteringTags, onOpen }: {
  section: AdultMediaSection;
  entries: ReturnType<typeof prepareAdultSavedCatalog>;
  sources: SourceConfig[];
  query: string;
  hasSavedRows: boolean;
  filteringTags: boolean;
  onOpen: (item: SearchResultItem, candidates: SearchResultItem[], entryKey: string) => void;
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
    <AdultMasonry>{entries.slice(0, limit).map(({ key, group, row, display, tags, releaseDate }) => {
      const { item, match } = row;
      const sourcesForTitle = group.flatMap(({ item }) => {
        const source = adultItemSource(sources, item);
        if (!source || ((item.typeId || item.typeName) && !belongsToHSection(item, source, section))) return [];
        return [{ ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }];
      });
      const sourceCover = section === 'anime'
        ? group.map(({ item }) => item.pic || item.cmsMetadata?.alternateCover).find(Boolean)
        : undefined;
      const cover = sourceCover || match.cover || display.pic;
      const fallbackCover = sourceCover ? match.cover : display.pic;
      const metadata = numberedMovieMetadata(match);
      return <AggregatedCard key={key} group={{ key, name: match.title, year: catalogYear(releaseDate),
        typeName: display.typeName, pic: cover, items: [display] }} catalogSection={section}
        showQuality={false} showAdultBadge={false} movieMetadata={metadata} catalogTags={tags}
        supplementalPosters={fallbackCover && fallbackCover !== cover ? [fallbackCover] : undefined}
        sourceSummaryLabel={sourcesForTitle.length ? `${sourcesForTitle.length} 个播放来源` : '暂无可用播放源'}
        coverAction={<AdultFavoriteButton item={item} candidates={group.map(({ item }) => item)} section={section} variant="cover" />}
        onOpen={() => onOpen(sourcesForTitle[0] ?? item, sourcesForTitle, key)} />;
    })}</AdultMasonry>
    {canLoadMore && <InfiniteCatalogLoader auto compact loading={false} error={false} onLoad={async () => setLimit(count => count + PAGE_SIZE)} />}
  </>;
}
