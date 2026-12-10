'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { adultCatalogRemovalId, adultCatalogWorkKey, adultItemSource, adultLibrary, removeAdultSavedCatalogEntry, restoreAdultSavedCatalogEntry, saveIndexedAnimePlayback, type listAdultMetadataBindings } from '@/lib/adult-library';
import { belongsToHSection } from '@/lib/adult-source-policy';
import { adultMetadataCover, applyAdultMetadata, numberedMovieMetadata, type AdultMetadataCandidate } from '@/lib/adult-metadata';
import { movieNumber } from '@/lib/adult-movie-number';
import { splitAdultAnimeTitle } from '@/lib/adult-anime-episode';
import { restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import { catalogYear, titleIdentity } from '@/lib/catalog';
import { adultItemTags, uniqueAdultPlaybacks, uniqueAdultTags, type AdultMediaSection } from '@/lib/adult-catalog';
import { adultPlaybackCover, lookupAdultSavedPlayback } from '@/lib/adult-playback-lookup';
import type { AdultCoverCandidate } from '@/lib/adult-cover-match';
import type { ProfessionalRankEntry } from '@/lib/adult-professional-rankings';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { AdultMasonry } from './adult-masonry';
import { useLanAdultLibrary } from './lan-adult-library';
import { AdultFavoriteButton } from './adult-favorite-button';
import { AdultPlaybackBindingDialog } from './adult-playback-binding-dialog';
import type { AdultPlaybackBatch } from './use-adult-playback-batch';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { EmptyState, LoadingState } from './states';
import { AggregatedCard } from './video-card';
import { Icon } from './icon';
import { useToast } from './toast';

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
    const key = adultCatalogWorkKey(section, row.match);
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

export type SavedEntry = NonNullable<ReturnType<typeof prepareAdultSavedCatalog>>[number];
type OpenSavedEntry = (item: SearchResultItem, candidates: SearchResultItem[], entryKey: string,
  binding?: { manual: boolean; episode?: number; match: AdultMetadataCandidate }) => void;

function savedPlaybackSources(group: Binding[], sources: SourceConfig[], section: AdultMediaSection) {
  return group.flatMap(({ item, rankOnly }) => {
    if (rankOnly) return [];
    const source = adultItemSource(sources, item);
    if (!source || ((item.typeId || item.typeName) && !belongsToHSection(item, source, section))) return [];
    return [{ ...item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }];
  });
}

function savedCatalogPoster(entry: SavedEntry, section: AdultMediaSection) {
  const sourceCover = section === 'anime' ? entry.group.map(({ item }) => item.pic || item.cmsMetadata?.alternateCover).find(Boolean) : undefined;
  const metadataCover = adultMetadataCover(section, entry.row.match.cover);
  return { cover: sourceCover || metadataCover || entry.display.pic, fallbackCover: sourceCover ? metadataCover : entry.display.pic };
}

export function SavedCatalogCard({ entry, section, sources, matchSources, additionalSources, badges, review, batchActive, onReview, onOpen }: {
  entry: SavedEntry;
  section: AdultMediaSection;
  sources: SourceConfig[];
  matchSources: SourceConfig[];
  additionalSources?: SearchResultItem[];
  badges?: ReactNode;
  review?: AdultCoverCandidate[];
  batchActive?: boolean;
  onReview?: () => void;
  onOpen: OpenSavedEntry;
}) {
  const { active: shared } = useLanAdultLibrary();
  const { key, group, row, display, tags, releaseDate } = entry;
  const { item, match } = row;
  const anchor = group.find(binding => binding.manualPlayback) ?? row;
  const manual = anchor.manualPlayback;
  const animeTitle = section === 'anime' ? splitAdultAnimeTitle(match.title) : undefined;
  const episode = animeTitle?.episode;
  const [bindingOpen, setBindingOpen] = useState<'lookup' | 'adjust'>();
  const [removing, setRemoving] = useState(false);
  const { toast } = useToast();
  const savedSources = savedPlaybackSources(group, sources, section);
  const number = match.number;
  const lookupCover = adultPlaybackCover(section, row);
  const lookupKey = ['adult-saved-playback', section, key, number, matchSources, row.updatedAt] as const;
  const lookup = useQuery({
    queryKey: lookupKey,
    queryFn: matchSources.length ? ({ signal }) => lookupAdultSavedPlayback(section, matchSources, row, signal) : skipToken,
    enabled: false,
    retry: false,
  });
  const sourceKey = (candidate: SearchResultItem) => JSON.stringify([candidate.sourceKey, candidate.vodId]);
  const candidatesByKey = new Map((lookup.data?.items ?? []).map(candidate => [sourceKey(candidate), candidate]));
  for (const candidate of [...(additionalSources ?? []).filter(item => adultItemSource(matchSources, item)), ...savedSources]) {
    const key = sourceKey(candidate);
    if (!candidatesByKey.has(key)) candidatesByKey.set(key, candidate);
  }
  const manualSource = manual && adultItemSource(sources, manual.item);
  const manualItem = manualSource && manual && belongsToHSection(manual.item, manualSource, section)
    ? { ...manual.item, sourceKey: manualSource.key, sourceName: manualSource.name, sourceUrl: manualSource.url } : undefined;
  const candidates = manual ? manualItem ? [manualItem] : [] : uniqueAdultPlaybacks([...candidatesByKey.values()]);
  const { cover, fallbackCover } = savedCatalogPoster(entry, section);
  const first = candidates[0];
  const needsReview = !first && !manual && !!review?.length;
  const canSearch = !shared && !!matchSources.length && !manual && (section === 'movie' || !first);
  const sourceStatus = manual ? manualItem ? '手动绑定' : '已绑定片源停用' : first ? `${candidates.length} 个播放来源` : canSearch
    ? needsReview || lookup.data?.suggestions.length ? '有待确认片源' : lookup.isError || lookup.data?.incomplete ? '片源查询未完成' : lookup.isSuccess ? '暂无匹配片源' : '片源待匹配'
    : '暂无可用播放源';
  const sourceAction = <div className="flex shrink-0 gap-1">
    {needsReview ? <button type="button" className="btn-ghost btn-sm text-accent" onClick={onReview ?? (() => setBindingOpen('adjust'))}>确认片源</button>
    : canSearch && <button type="button" className="btn-ghost btn-sm" disabled={lookup.isFetching || batchActive}
      onClick={() => {
        void lookup.refetch().then(({ data }) => { if (!data?.items.length) setBindingOpen('lookup'); });
      }}>
      {lookup.isFetching ? '正在查找…' : first || lookup.isFetched ? '重新查找' : '查找片源'}
    </button>}
    {!needsReview && (manual || first || lookup.isFetched) && <button type="button" className="btn-ghost btn-sm"
      title="调整绑定" aria-label="调整绑定" onClick={() => setBindingOpen('adjust')}><Icon name="link" className="h-4 w-4" /></button>}
    <button type="button" className="btn-ghost btn-sm" aria-label={`从片库移除《${match.title}》`}
      title="从片库移除" disabled={removing}
      onClick={event => { event.stopPropagation(); void removeFromLibrary(); }}>
      <Icon name="close" className="h-4 w-4" />
    </button>
  </div>;
  const openItem = first ?? (section === 'anime' || !manual && !row.rankOnly ? item : undefined);
  const suggestions = [...review ?? [], ...(lookup.data?.suggestions ?? []), ...[...candidatesByKey.values()].map(item => ({ item }))];
  const binding = { manual: !!manualItem, episode: manualItem ? manual?.episode : episode, match };
  const removeFromLibrary = async () => {
    if (removing) return;
    setRemoving(true);
    try {
      const removed = await removeAdultSavedCatalogEntry(section, row);
      if (!removed) {
        toast('片库条目已更新，请刷新后重试。', 'info');
        return;
      }
      toast(`已从片库移除《${match.title}》`, 'success', { action: {
        label: '撤销',
        onClick: () => {
          void restoreAdultSavedCatalogEntry(removed).then(restored => {
            if (!restored) toast('无法撤销，该片库条目已被再次修改。', 'warning');
          }).catch(() => toast('撤销失败，请重试。', 'error'));
        },
      } });
    } catch {
      toast('移除片库条目失败，请重试。', 'error');
    } finally {
      setRemoving(false);
    }
  };
  return <><AggregatedCard group={{ key, name: match.title, year: catalogYear(releaseDate), typeName: display.typeName, pic: cover,
    items: openItem ? [applyAdultMetadata(openItem, match, section)] : [] }}
    catalogSection={section} showQuality={false} showAdultBadge={false} movieMetadata={section === 'anime' ? match : numberedMovieMetadata(match)} catalogTags={tags}
    status={<>{badges}{number && <p className="mb-1.5 text-sm text-muted">番号 <span className="font-medium text-content">{number}</span></p>}</>}
    supplementalPosters={fallbackCover && fallbackCover !== cover ? [fallbackCover] : undefined}
    sourceSummaryLabel={sourceStatus} sourceAction={shared ? undefined : sourceAction}
    coverAction={openItem?.sourceKey && <AdultFavoriteButton item={openItem} candidates={group.filter(binding => !binding.rankOnly).map(({ item }) => item)}
      section={section} variant="cover" />}
    onOpen={() => { if (openItem) onOpen(openItem, candidates, key, binding); }} />
    {bindingOpen && <AdultPlaybackBindingDialog key={JSON.stringify(matchSources.map(source => [source.key, source.url, source.hCatalogs]))}
      anchor={anchor} initial={suggestions} cover={lookupCover} libraryCover={cover}
      autoCompare={bindingOpen === 'lookup' && !lookup.data?.suggestions.length && !review?.length}
      sources={matchSources} section={section} episode={episode}
      onClose={() => setBindingOpen(undefined)}
      onSaved={() => setBindingOpen(undefined)} />}
  </>;
}

export function AdultSavedCatalog({ section, entries, allEntries, sources, matchSources, query, hasSavedRows, filteringTags, batch, canDiscoverAnime, onRankEnrich, onOpen }: {
  section: AdultMediaSection;
  entries: ReturnType<typeof prepareAdultSavedCatalog>;
  allEntries: ReturnType<typeof prepareAdultSavedCatalog>;
  sources: SourceConfig[];
  matchSources: SourceConfig[];
  query: string;
  hasSavedRows: boolean;
  filteringTags: boolean;
  batch: AdultPlaybackBatch;
  canDiscoverAnime: boolean;
  onRankEnrich: (entry: ProfessionalRankEntry) => void;
  onOpen: OpenSavedEntry;
}) {
  const { active: shared } = useLanAdultLibrary();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [matchedOnly, setMatchedOnly] = useState(true);
  const [reviewKey, setReviewKey] = useState<string>();
  const targets = useMemo(() => allEntries?.filter(entry => !entry.group.some(row => row.manualPlayback) &&
    !savedPlaybackSources(entry.group, sources, section).length) ?? [], [allEntries, section, sources]);
  const run = batch.runs[section];
  const batchActive = run?.phase === 'queued' || run?.phase === 'running';
  const indexedReviews = run?.indexedReviews;
  const removedReviews = useLiveQuery(async () => {
    const candidates = [...indexedReviews ?? []];
    const records = await adultLibrary.metadata.bulkGet(candidates.map(([, result]) => adultCatalogRemovalId(section, result.row.match)));
    return new Set(candidates.flatMap(([key], index) => records[index]?.state === 'removed' ? [key] : []));
  }, [indexedReviews, section]);
  const pending = useMemo(() => {
    const available = (candidates: AdultCoverCandidate[]) => candidates.filter(({ item }) => {
      const source = adultItemSource(matchSources, item);
      return source && belongsToHSection(item, source, section);
    });
    const pending = new Map<string, { key: string; row: Parameters<typeof adultPlaybackCover>[1]; candidates: AdultCoverCandidate[]; indexEntry?: ProfessionalRankEntry }>(
      targets.flatMap(entry => {
        const result = run?.reviews.get(entry.key);
        if (!result || result.rowId !== entry.row.id || result.updatedAt !== entry.row.updatedAt) return [];
        const candidates = available(result.candidates);
        return candidates.length ? [[entry.key, { key: entry.key, row: entry.row, candidates }] as const] : [];
      }));
    const saved = new Map(allEntries?.map(entry => [entry.key, entry]));
    for (const [key, result] of indexedReviews ?? []) {
      if (!removedReviews || removedReviews.has(key)) continue;
      const workKey = adultCatalogWorkKey(section, result.row.match);
      const entry = saved.get(workKey);
      if (entry?.group.some(row => row.manualPlayback) || entry && savedPlaybackSources(entry.group, sources, section).length) continue;
      const candidates = available(result.candidates);
      if (candidates.length && !pending.has(workKey)) pending.set(workKey, {
        key: workKey, row: result.row, candidates, indexEntry: result.entry,
      });
    }
    return pending;
  }, [allEntries, indexedReviews, matchSources, removedReviews, run?.reviews, section, sources, targets]);
  const remaining = targets.filter(entry => !pending.has(entry.key));
  const reviewing = reviewKey ? pending.get(reviewKey) : undefined;
  const reviewedLibraryEntry = allEntries?.find(entry => entry.key === reviewKey);
  const reviewedIndexEntry = reviewing?.indexEntry;
  const visible = matchedOnly ? entries?.filter(entry => entry.group.some(row => row.manualPlayback || !row.rankOnly)) : entries;
  const canLoadMore = (visible?.length ?? 0) > limit;
  useEffect(() => {
    if (!entries) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(canLoadMore));
    return () => cancelAnimationFrame(frame);
  }, [canLoadMore, entries, limit]);

  if (entries === undefined) return <LoadingState label="正在读取片库…" />;
  if (entries === null) return <EmptyState variant="plain" title="暂时无法读取片库" />;

  return <>
    <div role="group" aria-label={shared ? '片库筛选' : '批量匹配片源'} className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="adult-catalog-filters flex items-center gap-1" role="group" aria-label="片库匹配分类">
        <button type="button" className="btn-ghost btn-sm" aria-pressed={!matchedOnly} onClick={() => {
          setMatchedOnly(false);
          setLimit(PAGE_SIZE);
        }}>全部</button>
        <button type="button" className="btn-ghost btn-sm" aria-pressed={matchedOnly} onClick={() => {
          setMatchedOnly(true);
          setLimit(PAGE_SIZE);
        }}>已匹配</button>
      </div>
      {!shared && (batchActive ? <button type="button" className="btn-ghost btn-sm" onClick={() => batch.stop(section)}>停止匹配</button>
        : (!!allEntries?.length || canDiscoverAnime || run) &&
        <button type="button" className="btn-ghost btn-sm" disabled={!matchSources.length || !remaining.length && !canDiscoverAnime}
          onClick={() => batch.start(section, remaining)}><Icon name="link" className="h-4 w-4" />一键匹配片源</button>)}
      {!shared && sources.length > 0 && !matchSources.length && <span className="text-sm text-muted">请在补全设置中勾选匹配来源。</span>}
      {run && <span role="status" className="text-sm text-muted tabular-nums">
        {run.phase === 'queued' ? '排队中' : run.phase === 'running' ? '正在匹配' : run.phase === 'stopped' ? '已停止' : '匹配结束'}
        {!!run.total && ` · 片库 ${run.checked}/${run.total}`}
        {run.animeIndex && ` · JavDB ${run.animeIndex.checked}/${run.animeIndex.total} · 源库 ${run.animeIndex.sourceCount} 部`}
        {' · 已确认片源 '}{run.matched}
        {!!run.unmatched && ` · 未找到 ${run.unmatched}`}
        {!!run.incomplete && ` · 待补查 ${run.incomplete}`}
      </span>}
      {run?.message && <span role="status" className="text-sm text-muted">{run.message}</span>}
      {!!pending.size && <button type="button" aria-haspopup="dialog" className="btn-ghost btn-sm"
        onClick={() => setReviewKey(pending.keys().next().value)}>待确认 {pending.size}</button>}
    </div>
    {visible?.length ? <AdultMasonry>{visible.slice(0, limit).map(entry =>
      <SavedCatalogCard key={entry.key} entry={entry} section={section} sources={sources} matchSources={matchSources} review={pending.get(entry.key)?.candidates}
        batchActive={batchActive} onReview={() => setReviewKey(entry.key)} onOpen={onOpen} />)}</AdultMasonry>
      : <EmptyState variant="plain" title={filteringTags ? '没有同时符合所选标签的片目' : matchedOnly ? '当前没有已匹配的片目' : query ? '片库中暂无匹配片目' : '片库暂无可显示的片目'}
        description={query || hasSavedRows ? undefined : '源库和榜单中补全成功的片目会自动收录。'} />}
    {canLoadMore && <InfiniteCatalogLoader auto compact loading={false} error={false} onLoad={async () => setLimit(count => count + PAGE_SIZE)} />}
    {reviewing && <AdultPlaybackBindingDialog key={JSON.stringify([reviewing.key, matchSources])}
      anchor={reviewing.row} initial={reviewing.candidates} section={section} sources={matchSources}
      episode={section === 'anime' ? splitAdultAnimeTitle(reviewing.row.match.title).episode : undefined}
      cover={adultPlaybackCover(section, reviewing.row)} libraryCover={reviewedLibraryEntry && savedCatalogPoster(reviewedLibraryEntry, section).cover}
      reviewPicker={pending.size > 1 ? <select className="input w-full" aria-label="选择待确认片目"
        value={reviewing.key} onChange={event => setReviewKey(event.target.value)}>
        {[...pending.values()].map(entry => <option key={entry.key} value={entry.key}>{entry.row.match.title}</option>)}
      </select> : <></>}
      onBind={reviewedIndexEntry && (async item => {
        const episode = splitAdultAnimeTitle(reviewedIndexEntry.title).episode;
        const saved = await saveIndexedAnimePlayback(reviewedIndexEntry, item, episode, true);
        if (saved) onRankEnrich(reviewedIndexEntry);
        return saved;
      })}
      onClose={() => setReviewKey(undefined)}
      onSaved={() => setReviewKey([...pending.keys()].find(key => key !== reviewing.key))} />}
  </>;
}
