'use client';

import { useEffect, useMemo, useState } from 'react';
import { adultItemSource, type listAdultMetadataBindings } from '@/lib/adult-library';
import { belongsToHSection } from '@/lib/adult-source-policy';
import { applyAdultMetadata, numberedMovieMetadata } from '@/lib/adult-metadata';
import { movieNumber } from '@/lib/adult-movie-number';
import { restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { titleIdentity } from '@/lib/catalog';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { AdultMasonry } from './adult-masonry';
import { AdultFavoriteButton } from './adult-favorite-button';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { EmptyState, LoadingState } from './states';
import { AggregatedCard } from './video-card';

const PAGE_SIZE = 40;
type Binding = Awaited<ReturnType<typeof listAdultMetadataBindings>>[number];

export function AdultSavedCatalog({ section, rows, sources, query, blocked, onOpen }: {
  section: AdultMediaSection;
  rows?: Binding[] | null;
  sources: SourceConfig[];
  query: string;
  blocked: (item: SearchResultItem) => boolean;
  onOpen: (item: SearchResultItem, candidates: SearchResultItem[]) => void;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const entries = useMemo(() => {
    const groups = new Map<string, Binding[]>();
    for (const row of rows ?? []) {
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
      const display = applyAdultMetadata(row.item, match);
      if (group.some(({ item, match }) => blocked(item) || blocked({ ...applyAdultMetadata(item, match), name: match.title }))) return [];
      if (text && !(number && number === match.number) && ![match.title, ...match.aliases ?? [], ...match.cast ?? [],
        display.actor, match.number, ...group.map(({ item }) => item.name)].some(value => value && titleIdentity(value).includes(text))) return [];
      return [{ key, group, row, display }];
    }).sort((a, b) => (b.row.updatedAt ?? 0) - (a.row.updatedAt ?? 0) || a.row.match.title.localeCompare(b.row.match.title, 'zh-CN'));
  }, [blocked, query, rows, section]);
  const canLoadMore = entries.length > limit;
  useEffect(() => {
    if (!rows) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore));
    return () => cancelAnimationFrame(frame);
  }, [canLoadMore, limit, rows]);

  if (rows === undefined) return <LoadingState label="正在读取片库…" />;
  if (rows === null) return <EmptyState variant="plain" title="暂时无法读取片库" />;
  if (!entries.length) return <EmptyState variant="plain" title={query ? '片库中暂无匹配片目' : '片库暂无可显示的片目'}
    description={query || rows.length ? undefined : '源库和榜单中补全成功的片目会自动收录。'} />;

  return <>
    <AdultMasonry>{entries.slice(0, limit).map(({ key, group, row, display }) => {
      const { item, match } = row;
      const sourcesForTitle = group.flatMap(({ item }) => {
        const source = adultItemSource(sources, item);
        if (!source || ((item.typeId || item.typeName) && !belongsToHSection(item, source, section))) return [];
        return [{ ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }];
      });
      const cover = match.cover || display.pic;
      return <AggregatedCard key={key} group={{ key, name: match.title, year: match.year || display.year,
        typeName: display.typeName, pic: cover, items: [display] }} catalogSection={section}
        showQuality={false} showAdultBadge={false} movieMetadata={numberedMovieMetadata(match)}
        supplementalPosters={display.pic && display.pic !== cover ? [display.pic] : undefined}
        sourceSummaryLabel={sourcesForTitle.length ? `${sourcesForTitle.length} 个播放来源` : '暂无可用播放源'}
        coverAction={<AdultFavoriteButton item={item} candidates={group.map(({ item }) => item)} section={section} variant="cover" />}
        onOpen={() => onOpen(sourcesForTitle[0] ?? item, sourcesForTitle)} />;
    })}</AdultMasonry>
    {canLoadMore && <InfiniteCatalogLoader auto compact loading={false} error={false} onLoad={async () => setLimit(count => count + PAGE_SIZE)} />}
  </>;
}
