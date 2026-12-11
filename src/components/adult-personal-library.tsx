'use client';

import { useEffect, useRef, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { readAnimePlaybackLinks, type AnimePlaybackLink } from '@/lib/adult-anime-links';
import { splitAdultAnimeTitle } from '@/lib/adult-anime-episode';
import { adultMetadataCover, applyAdultMetadata } from '@/lib/adult-metadata';
import { adultContentMatcher, type AdultContentFilters } from '@/lib/adult-content-filters';
import type { AdultSection } from '@/lib/adult-catalog';
import { restoreAdultBrowsePosition } from '@/lib/adult-navigation';
import {
  adultItemId, adultItemSource, adultLibrary, recordAdultEpisodeCheck, sortAdultFavorites, updateAdultPersonalCover, type AdultFavorite, type AdultViewing,
} from '@/lib/adult-library';
import { api } from '@/lib/client-api';
import { aggregateResults } from '@/lib/catalog';
import { isHgSource } from '@/lib/hg-source';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { AdultFavoriteButton } from './adult-favorite-button';
import { AdultMasonry } from './adult-masonry';
import { Icon } from './icon';
import { useLanAdultLibrary } from './lan-adult-library';
import { EmptyState, LoadingState } from './states';
import { useToast } from './toast';
import { AggregatedCard } from './video-card';

export type AdultPersonalView = 'favorites' | 'history';
export type AdultPersonalFilter = AdultSection | 'all';

const FILTERS = [
  { id: 'all', label: '全部' }, { id: 'short', label: '短剧' },
  { id: 'movie', label: '影片' }, { id: 'anime', label: '动漫' },
] as const;

function AdultPersonalCard({ row, source, linked, onOpen, onResume, onRemove }: {
  row: AdultFavorite | AdultViewing;
  source?: SourceConfig;
  linked?: AnimePlaybackLink[];
  onRemove: (id: string) => Promise<void>;
  onOpen: (item: SearchResultItem, section: AdultSection, link?: AnimePlaybackLink) => void;
  onResume: (entry: AdultViewing) => void;
}) {
  const { toast } = useToast();
  const [recoverCover, setRecoverCover] = useState(false);
  const needsHgCover = row.section === 'short' && isHgSource(source);
  const { data: cover } = useQuery({
    queryKey: ['h-personal-cover', source?.url, source?.hg?.origin, source?.hg?.version, row.item.vodId],
    queryFn: recoverCover && needsHgCover ? async ({ signal }) => {
      const detail = await api.detail(row.item.vodId, source, AbortSignal.any([signal, AbortSignal.timeout(12000)]), 'adult', false, 'short');
      return detail.videoInfo.cover || null;
    } : skipToken,
    staleTime: 2 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useEffect(() => {
    if (recoverCover && needsHgCover && cover && cover !== row.item.pic) {
      void updateAdultPersonalCover(row, cover).catch(() => {});
    }
  }, [recoverCover, needsHgCover, cover, row]);

  const item = source ? { ...row.item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url } : row.item;
  const itemEpisode = splitAdultAnimeTitle(item.name).episode;
  const link = linked?.find(candidate => itemEpisode !== undefined && candidate.episode === itemEpisode) ?? linked?.[0];
  const match = link?.match;
  const catalogCover = match && adultMetadataCover('anime', match.cover);
  const sourceCover = cover || item.pic;
  const display = applyAdultMetadata({ ...item, pic: catalogCover || sourceCover }, match, row.section === 'anime' ? 'anime' : undefined);
  const [group] = aggregateResults([display]);
  if (!group) return null;
  const category = FILTERS.find(option => option.id === row.section)?.label;
  const canResume = 'watchedAt' in row && !!source;
  const open = () => {
    if (canResume) { onResume({ ...row, item }); return; }
    if ('newEpisodes' in row && row.newEpisodes) {
      void adultLibrary.favorites.update(row.id, { newEpisodes: undefined }).catch(() => {});
    }
    onOpen(item, row.section, link);
  };
  return <AggregatedCard group={group} onOpen={open} showQuality={false} showAdultBadge={false}
    catalogSection={match ? 'anime' : undefined} galleryPoster={'addedAt' in row} movieMetadata={match} catalogTags={match?.tags}
    supplementalPosters={catalogCover && sourceCover ? [sourceCover] : undefined}
    onPosterUnavailable={needsHgCover && !recoverCover ? () => setRecoverCover(true) : undefined}
    openLabel={canResume ? row.completed ? '重新播放' : '继续观看' : '查看详情'}
    coverAction={'watchedAt' in row ? <button type="button" className="adult-card-action" data-tooltip="移除记录" aria-label="移除记录"
      onClick={() => void onRemove(row.id).catch(() => toast('未能移除记录，请重试。', 'error'))}>
      <Icon name="close" className="h-4 w-4" />
    </button> : <AdultFavoriteButton item={item} section={row.section} variant="cover" />}
    status={<p className="adult-personal-card-status">
      <span>{category}</span>
      {'newEpisodes' in row && !!row.newEpisodes && <span className="adult-new-episode"><i aria-hidden="true" />更新至 {row.newEpisodes} 集</span>}
      {'watchedAt' in row && <span>{row.episodeCount > 1 ? `第 ${row.index + 1} 集 · ` : ''}
        {row.completed ? '已播完' : `已看 ${Math.min(99, Math.floor(row.position / row.duration * 100))}%`}</span>}
    </p>} />;
}

export function AdultPersonalLibrary({ view, filter, onFilter, filters, sources, onOpen, onResume }: {
  view: AdultPersonalView;
  filter: AdultPersonalFilter;
  onFilter: (filter: AdultPersonalFilter) => void;
  filters: AdultContentFilters;
  sources: Record<AdultSection, SourceConfig[]>;
  onOpen: (item: SearchResultItem, section: AdultSection, link?: AnimePlaybackLink) => void;
  onResume: (entry: AdultViewing) => void;
}) {
  const favorites = view === 'favorites';
  const lanLibrary = useLanAdultLibrary();
  const localSaved = useLiveQuery(() => favorites ? adultLibrary.favorites.toArray() : [], [favorites]);
  const saved = favorites && lanLibrary.data
    ? [...new Map([...(localSaved ?? []), ...lanLibrary.data.favorites].map(row => [row.id, row])).values()]
    : localSaved;
  const localHistory = useLiveQuery(() => favorites ? [] : adultLibrary.history.orderBy('watchedAt').reverse().toArray(), [favorites]);
  const sharedHistory = favorites ? undefined : lanLibrary.data?.history;
  const history = sharedHistory ? [...new Map(
    [...localHistory ?? [], ...sharedHistory].sort((a, b) => a.watchedAt - b.watchedAt).map(row => [row.id, row]),
  ).values()].sort((a, b) => b.watchedAt - a.watchedAt) : localHistory;
  const removeHistory = async (id: string) => {
    if (sharedHistory?.some(row => row.id === id)) await lanLibrary.changeHistory({ remove: id });
    await adultLibrary.history.delete(id);
  };
  const hasAnimeFavorites = favorites && !!saved?.some(row => row.section === 'anime');
  const animeLinks = useLiveQuery(() => hasAnimeFavorites ? readAnimePlaybackLinks() : undefined, [hasAnimeFavorites]);
  const sharedAnimeLinks = new Map(lanLibrary.data?.animeLinks);
  const blocked = adultContentMatcher(filters);
  const linksFor = (row: AdultFavorite | AdultViewing) => favorites && row.section === 'anime'
    ? sharedAnimeLinks.get(adultItemId('anime', row.item)) ?? animeLinks?.get(adultItemId('anime', row.item)) : undefined;
  const allowedLinks = (row: AdultFavorite | AdultViewing) => linksFor(row)?.filter(({ match }) =>
    !blocked({ name: match.title, cmsMetadata: { tags: match.tags } }));
  const favoriteRows = saved && sortAdultFavorites(saved.filter(row => !blocked(row.item) &&
    (!linksFor(row)?.length || !!allowedLinks(row)?.length)));
  const checking = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [message, setMessage] = useState('');
  const [readingShared, setReadingShared] = useState(false);
  useEffect(() => () => { checking.current?.abort(); }, []);

  const shortFavorites = (favoriteRows ?? []).filter(row => row.section === 'short');
  const refresh = async () => {
    if (lanLibrary.active) {
      setReadingShared(true);
      setMessage('');
      try { if (!await lanLibrary.refresh()) setMessage('暂时无法读取 Mac 的收藏，请重试'); }
      finally { setReadingShared(false); }
      return;
    }
    if (checking.current || !shortFavorites.length) return;
    const controller = new AbortController();
    checking.current = controller;
    setMessage('');
    setProgress({ done: 0, total: shortFavorites.length });
    let done = 0, skipped = 0, updated = 0;
    try {
      for (const row of shortFavorites) {
        if (controller.signal.aborted) return;
        const source = adultItemSource(sources.short, row.item);
        try {
          if (!source) { skipped++; continue; }
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
          const detail = await api.detail(row.item.vodId, source, signal, 'adult', true, 'short');
          controller.signal.throwIfAborted();
          const count = detail.episodes.length;
          if (!count) { skipped++; continue; }
          if (await recordAdultEpisodeCheck(row, count)) updated++;
        } catch { skipped++; }
        finally {
          done++;
          if (!controller.signal.aborted) setProgress({ done, total: shortFavorites.length });
        }
      }
      if (!controller.signal.aborted) {
        const summary = updated ? `${updated} 部短剧有新集` : skipped === done ? '暂时无法检查短剧更新' : '暂未发现新集';
        setMessage(skipped && skipped < done ? `${summary} · ${skipped} 部未能查询` : summary);
      }
    } finally {
      checking.current = null;
      if (!controller.signal.aborted) setProgress(undefined);
    }
  };

  const rows = favorites ? favoriteRows : history?.filter(row => !blocked(row.item));
  const visible = rows?.filter(row => filter === 'all' || row.section === filter);
  const cards = visible?.map(row => <AdultPersonalCard key={row.id} row={row} source={adultItemSource(sources[row.section], row.item)}
    linked={allowedLinks(row)} onOpen={onOpen} onResume={onResume} onRemove={removeHistory} />);
  const ready = visible !== undefined;
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => restoreAdultBrowsePosition(false));
    return () => cancelAnimationFrame(frame);
  }, [filter, ready]);
  return <section aria-label={favorites ? 'H 收藏' : 'H 观看历史'} className="adult-personal-library">
    <header className="adult-personal-toolbar">
      {favorites && <button type="button" className="btn-ghost adult-personal-refresh"
        disabled={!!progress || readingShared || !lanLibrary.active && !shortFavorites.length} onClick={() => void refresh()}>
        <Icon name="refresh" className={progress || readingShared ? 'h-4 w-4 motion-safe:animate-spin' : 'h-4 w-4'} />
        {progress ? `刷新中 ${progress.done}/${progress.total}` : readingShared ? '刷新中' : '刷新'}
      </button>}
      <div className="adult-rank-nav" role="group" aria-label="筛选分类">
        {FILTERS.map(({ id, label }) => <button key={id} type="button" aria-pressed={filter === id}
          onClick={() => onFilter(id)}>{label}</button>)}
      </div>
    </header>
    {favorites && message && <p role="status" className="adult-personal-status">{message}</p>}
    {!visible ? <LoadingState label={favorites ? '正在读取收藏…' : '正在读取观看历史…'} />
      : !visible.length ? <EmptyState variant="plain"
        title={filter !== 'all' ? '该分类暂无记录' : favorites ? '还没有收藏' : '还没有观看记录'}
        description={favorites && filter === 'all' ? '点击封面上的加号，收藏喜欢的片目。' : undefined} />
      : favorites ? <AdultMasonry widePosters>{cards}</AdultMasonry>
      : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{cards}</div>}
  </section>;
}
