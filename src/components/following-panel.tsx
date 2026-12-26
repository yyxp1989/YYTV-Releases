'use client';
import { useFollowingPlayback } from '@/components/following-playback';
import { useReadingBooks } from './books/use-reading-library';
import { useAuth } from './auth';
import { useLanVodSources, useVodSources } from './use-vod-sources';
import { lockBodyScroll } from '@/lib/body-scroll-lock';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useFocusTrap } from './use-focus-trap';
import { useLiveQuery } from 'dexie-react-hooks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { DetailModal } from '@/components/detail-modal';
import { SmartImage } from '@/components/smart-image';
import { Icon } from '@/components/icon';
import { useToast } from '@/components/toast';
import { db, deleteShared, setManualWatch, updateShared, type HistoryEntry } from '@/lib/db';
import { followNames, availabilityText, filterFollowingEntries, followCategory, followMatches, followWatchText, type FollowIdentity, type FollowKind, type FollowEntry } from '@/lib/following';
import { manualWatchKey, type ManualWatch } from '@/lib/manual-watched';
import { enqueueFollowChecks, followSync } from '@/lib/follow-sync';
import { resolveSource, useAppStore } from '@/lib/store';
import { adultItemSource } from '@/lib/adult-library';
import { knownMediaKind } from '@/lib/history-catalog';
import { api } from '@/lib/client-api';
import { resumeEpisode } from '@/lib/auto-playback';
import { buildWatchUrl, formatTime } from '@/lib/utils';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { type FollowingCategory } from '@/lib/following-events';
import { hongguoCoverUrl, hongguoReservationDate, sortPendingReservations, OPEN_SHORT_DRAMA_DETAIL, type HongguoCard, type HongguoList } from '@/lib/hongguo';
import type { SearchResultItem } from '@/lib/types';
import { CancelReservation } from '@/components/cancel-reservation';
import { HongguoReservationDate } from './hongguo-reservation-date';
import { ShortDramaDialog } from './hongguo-login';
import { accountFavoritesKey, refreshShortDramaFollows, useShortDramaFollows, useShortDramaSerials } from '@/lib/short-drama-follows';
import { desktopMediaEnabled } from '@/lib/desktop-media';
import { BookShelf } from './books/book-shelf';
import { openBookFollows } from './books/book-card';
import { TodayFriends, TodayHeading, TodayRank, TodayTitle } from './following-today';
import { PosterDetailsButton } from './poster-details-button';
import { mergeFinishedWorks } from '@/lib/achievements';
import type { RecordedWork } from '@/lib/achievement-storage';
import { AchievementWall } from './achievement-wall';
import { shortDramaWatchedKey } from './friends/achievement-queries';
import { useWatched, WatchedCheck } from './watched-check';
import { HistoryPanel } from './history-panel';
import { FriendShareButton, FriendsPanel, useFriendsStatus } from './friends-panel';
import { canUseFriends, friendWork, recordFriendsCompletion, type FriendDraft, type FriendWork } from '@/lib/friends';

function formatCheckTime(timestamp: number): string {
  const date = new Date(timestamp), pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}年${pad(date.getMonth() + 1)}月${pad(date.getDate())}日 ${pad(date.getHours())}时`;
}

const CATEGORY_LABELS: Record<FollowKind, string> = { movie: '电影', tv: '剧集', anime: '动漫', unknown: '待分类' };
const CATEGORIES: FollowKind[] = ['movie', 'tv', 'anime', 'unknown'];
const filterKeyOf = (category: FollowingCategory, onlyUpdates: boolean, query: string, watched = false) => JSON.stringify([category, onlyUpdates, query, watched]);
type ReservationTab = 'pending' | 'online' | 'serial' | 'favorites' | 'watched';
type WatchedCard = ManualWatch | HongguoCard;
type DetailSelection = FollowIdentity & { id: string; reference?: SearchResultItem; imdbId?: string };

function FollowingTabs<T extends string>({ label, prefix, panelId, options, selected, onChange, className, group }: { group?: { title: string; values: T[] }; label: string; prefix: string; panelId: string; options: { value: T; label: string; count: number }[]; selected: T; onChange: (value: T) => void; className: string }) {
  return <div role="tablist" aria-label={label} className={`following-tabs ${className}`}>
    {group && <span className="reservation-heading" aria-hidden="true">{group.title}</span>}
    {options.map(({ value, label, count }, index) => <button type="button" key={value} id={`${prefix}-${value}`} role="tab" aria-selected={selected === value} aria-controls={panelId} tabIndex={selected === value ? 0 : -1} aria-label={group?.values.includes(value) ? group.title + label : undefined} title={count ? label + ' · ' + count : label} onClick={() => onChange(value)} onKeyDown={event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = options[event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length].value;
    onChange(next); document.getElementById(`${prefix}-${next}`)?.focus();
  }}>{label}{(value === 'updates' || (value === 'friends' && count > 0)) && <span className="following-count">{count}</span>}</button>)}</div>;
}

function SerialList({ initialId, onDetails }: { initialId?: string; onDetails: (id: string) => void }) {
  const { data, isError } = useShortDramaSerials();
  const { toast } = useToast();
  const anchor = useRef<HTMLLIElement>(null);
  const loaded = !!data;
  useEffect(() => {
    if (loaded && initialId) anchor.current?.scrollIntoView({ block: 'nearest' });
  }, [initialId, loaded]);
  if (isError) return <p role="alert" className="catalog-empty">暂时无法读取连载短剧</p>;
  if (!data) return <p role="status" className="catalog-empty">正在读取连载短剧…</p>;
  if (!data.length) return <p className="catalog-empty">追到最新一集或标记已看完的连载短剧会自动加入这里</p>;
  return <ul className="following-card-grid">{data.map(row => {
    const src = hongguoCoverUrl(row.cover);
    const open = () => {
      if (row.unread) void window.libreTVDesktop!.shortDramaSerials('seen', row.id).catch(() => {});
      onDetails(row.id);
    };
    const remove = () => void window.libreTVDesktop!.shortDramaSerials('remove', row.id)
      .catch(() => toast('移除失败，请稍后重试', 'error'));
    return <li key={row.id} ref={row.id === initialId ? anchor : undefined}
      className={`following-card${row.id === initialId ? ' is-highlighted' : ''}`}>
      <div className="following-art">
        <button type="button" className="following-card-cover following-reservation-cover" onClick={open} aria-label={row.title}>
          <Icon name="bookmark" className="w-8 h-8" />
          {src && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt="" loading="lazy" referrerPolicy={src.startsWith('/') ? 'same-origin' : 'no-referrer'}
              className="poster-image" onError={event => { event.currentTarget.hidden = true; }} />
          )}
          {row.unread && <span className="following-dot" aria-label="有更新" />}
        </button>
        <PosterDetailsButton className="following-detail-button" title={row.title} onClick={open} />
        <div className="following-card-actions"><button type="button" title="移出连载中" aria-label={`将《${row.title}》移出连载中`} onClick={remove}>
          <Icon name="close" />
        </button></div>
      </div>
      <div className="following-card-copy"><h2 title={row.title}>{row.title}</h2>
        <p className="following-meta">{row.status === 'completed' ? '已完结 · 共' : '更新至第'} {row.total} 集</p>
      </div>
    </li>;
  })}</ul>;
}

function ShortDramaReservations({ initialId, selected, onClose, preview, watchedIds, onDetails }: {
  watchedIds: ReadonlySet<string>; preview?: boolean; initialId?: string; selected: 'pending' | 'online'; onClose: () => void;
  onDetails: (row: HongguoCard, online: boolean) => void;
}) {
  const snapshot = useShortDramaFollows();
  const anchor = useRef<HTMLLIElement>(null), seen = useRef(false);
  const all = selected === 'pending' ? sortPendingReservations(snapshot?.pending || []) : snapshot?.online || [];
  const rows = preview ? all.filter(row => row.seriesId).slice().sort((a,b) =>
    Number(!!snapshot?.newIds?.includes(b.id)) - Number(!!snapshot?.newIds?.includes(a.id))).slice(0,12) : all;
  useEffect(() => {
    if (initialId && selected === 'online' && anchor.current && !seen.current) {
      seen.current = true;
      anchor.current.scrollIntoView({ block: 'nearest' });
      void refreshShortDramaFollows(false, initialId).catch(() => {});
    }
  }, [initialId, selected, snapshot]);
  return <>
      {snapshot?.error && <p role="alert" className="following-description">{snapshot.error}</p>}
      {!snapshot ? <p role="status" className="catalog-empty">正在读取红果预约…</p> : !snapshot.signedIn && !snapshot.error
        ? <div className="following-empty"><p>登录红果账号后可查看预约。</p><Link href="/short-drama" className="btn-primary" onClick={onClose}>前往短剧</Link></div>
        : !rows.length && !snapshot.error ? <p className="catalog-empty">暂无{selected === 'pending' ? '待上线' : '已上线'}的预约</p> : null}
      {!!rows.length && <ul className={preview ? "today-strip" : "following-card-grid"}>{rows.map(row => {
        const src = hongguoCoverUrl(row.cover);
        const date = hongguoReservationDate(row, selected === 'online');
        return <li key={row.id} ref={row.id === initialId ? anchor : undefined} className={`following-card${row.id === initialId ? ' is-highlighted' : ''}`}>
          <div className="following-art">
            <div className="following-card-cover following-reservation-cover">
              <Icon name="bookmark" className="w-8 h-8" />
              {src && (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={src} src={src} alt="" loading="lazy" referrerPolicy={src.startsWith('/') ? 'same-origin' : 'no-referrer'}
                  className="poster-image" onError={event => { event.currentTarget.hidden = true; }} />
              )}
              {selected === 'online' && row.seriesId && watchedIds.has(row.seriesId) ? <WatchedCheck />
                : snapshot?.newIds?.includes(row.id) && <span className="following-dot" aria-label="有更新" />}
              <HongguoReservationDate date={date} online={selected === 'online'} />
            </div>
            {selected === 'pending' && <CancelReservation card={row} className="poster-action-button following-detail-button reservation-cancel" />}
            <PosterDetailsButton className="following-detail-button" title={row.title} onClick={() => onDetails(row, selected === 'online')} />
          </div>
          <div className="following-card-copy"><div className="following-title"><TodayTitle as="h2" title={row.title} /></div>
            <p className="following-meta">{selected === 'online' ? row.total ? `${row.total} 集` : '红果短剧'
              : !date && row.expected || '红果短剧'}</p>
            {selected === 'online' && row.seriesId && <Link className="following-reservation-link" href={`/short-drama?detail=${row.seriesId}`} onNavigate={event => { event.preventDefault(); onDetails(row, true); }}>查看短剧</Link>}
          </div>
        </li>;
      })}</ul>}
  </>;
}

function watchedPosters(manual: ManualWatch[], shorts: HongguoCard[], recorded: RecordedWork[]): WatchedCard[] {
  const original = new Map(shorts.map(card => [card.seriesId, card]));
  const marked = manual.flatMap(mark => {
    const work = friendWork(mark);
    return work ? [{ ...work, cover: mark.cover, mark }] : [];
  });
  const works = mergeFinishedWorks([
    ...shorts.map(card => ({ ...card, kind: 'short' as const })),
    ...marked,
    ...recorded.filter(row => !row.manualOnly),
  ]);
  const posters: WatchedCard[] = manual.filter(mark => !friendWork(mark));
  for (const work of works) {
    if (work.kind === 'short') {
      if (!work.seriesId) continue;
      const card = original.get(work.seriesId);
      posters.push({ ...work, id: work.seriesId, seriesId: work.seriesId, description: '',
        cover: work.cover || '', total: card?.total || ('total' in work ? Number(work.total) || 0 : 0) });
    } else {
      const mark = 'mark' in work ? work.mark as ManualWatch : undefined;
      posters.push({ ...mark, kind: work.kind, title: work.title, year: work.year?.toString(),
        cover: work.cover, doubanId: work.doubanId, bangumiId: work.bangumiId });
    }
  }
  return posters;
}

function RemoveAccountFavorite({ card, generation }: { card: HongguoCard; generation: number }) {
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const { toast } = useToast();
  const remove = async () => {
    if (busy || !window.confirm(`确认从红果账号收藏中移除《${card.title}》？`)) return;
    setBusy(true);
    try {
      await window.libreTVDesktop!.removeShortDramaAccountFavorite(card.seriesId, generation);
      client.setQueryData<HongguoList>(accountFavoritesKey, list => list?.favoriteGeneration === generation
        ? { ...list, rows: list.rows.filter(row => row.seriesId !== card.seriesId) } : list);
    } catch {
      toast('未能确认移除结果，请刷新红果账号收藏', 'error');
    } finally { setBusy(false); }
  };
  return <button type="button" className="favorite-remove" title="移除收藏" aria-label={`移除收藏《${card.title}》`}
    disabled={busy} aria-busy={busy} onClick={() => void remove()}><Icon name="close" className="w-4 h-4" /></button>;
}

function LibraryCards({ rows, onOpen, favorites }: {
  rows: WatchedCard[]; onOpen: (row: WatchedCard) => void;
  favorites?: { watchedIds: ReadonlySet<string>; generation?: number };
}) {
  const mode = useAppStore(state => state.imageProxyMode);
  const proxy = useAppStore(state => state.customImageProxy);
  return <ul className="following-card-grid">{rows.map(row => {
    const shortDrama = 'seriesId' in row;
    const watched = !shortDrama || !favorites || favorites.watchedIds.has(row.seriesId);
    const work = friendWork(shortDrama ? { ...row, kind: 'short' } : row);
    const src = shortDrama ? hongguoCoverUrl(row.cover) : row.cover;
    const label = shortDrama ? row.total > 0 ? `${row.total} 集` : '' : row.year;
    return <li key={shortDrama ? row.seriesId : manualWatchKey(row)} className="following-card">
      <div className="following-art"><button type="button" className="following-card-cover following-reservation-cover" aria-label={`查看《${row.title}》详情${watched ? '，已看完' : ''}`} onClick={() => onOpen(row)}>
        <Icon name="bookmark" className="w-8 h-8" />
        {src && (shortDrama ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" loading="lazy" referrerPolicy={src.startsWith('/') ? 'same-origin' : 'no-referrer'}
            className="poster-image" onError={event => { event.currentTarget.hidden = true; }} />
        ) : <SmartImage url={src} mode={mode} customProxy={proxy} alt="" className="poster-image" />)}
        {watched && <WatchedCheck />}
      </button>
      <PosterDetailsButton className="following-detail-button" title={row.title} onClick={() => onOpen(row)} />
      <div className="following-card-actions">
        {shortDrama && favorites?.generation !== undefined && <RemoveAccountFavorite card={row} generation={favorites.generation} />}
        <FriendShareButton compact draft={work && { work, status: watched ? 'watched' : 'following' }} />
      </div></div>
      <div className="following-card-copy"><div className="following-title"><h2 title={row.title}>{row.title}</h2></div>
        {label && <p className="following-meta">{label}</p>}
      </div>

    </li>;
  })}</ul>;
}

function PosterMenu({ entry, marked, onView }: { entry: FollowEntry; marked: boolean; onView: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { toast } = useToast();
  const change = async (remove: boolean) => {
    setOpen(false);
    try {
      if (remove) await deleteShared('follows', entry.id);
      else {
        const { title, year, cover, doubanId, bangumiId } = entry;
        const item = { title, year, cover, doubanId, bangumiId, kind: followCategory(entry), reference: entry.availability.reference };
        await setManualWatch(item, !marked);
        if (!marked) recordFriendsCompletion(friendWork(item));
      }
      toast(remove ? '已取消关注' : marked ? '已取消看完标记' : '已标记为看完', 'info');
    } catch { toast('保存失败，请重试', 'error'); }
  };
  return <div className="following-more" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button type="button" ref={trigger} aria-expanded={open} aria-label={entry.title + '更多操作'} title="更多"
      onClick={event => { event.currentTarget.focus(); setOpen(!open); }}><Icon name="more" /></button>
    {open && <div className="following-menu">
      <button type="button" onClick={() => { setOpen(false); onView(); }}>查看资源</button>
      <button type="button" onClick={() => void change(false)}>{marked ? '取消看完标记' : '标记已看完'}</button>
      <button type="button" onClick={() => void change(true)}>取消关注</button>
    </div>}
  </div>;
}

export function FollowingPanel({ onClose, initialCategory, initialId, friendDraft }: {
  onClose: () => void; initialCategory?: FollowingCategory; initialId?: string; friendDraft?: FriendDraft;
}) {
  const { start, target: playbackPage } = useFollowingPlayback();
  const suspended = !!playbackPage;
  const { lanCategories } = useAuth();
  const entries = useLiveQuery(() => db.follows.orderBy('addedAt').reverse().toArray(), []);
  const { watches: manualWatches, isWatched } = useWatched();
  const shelfBooks = useReadingBooks(true)?.filter(book => book.onShelf);
  const shortDrama = useShortDramaFollows();
  const serials = useShortDramaSerials();
  const serialId = initialCategory === 'shortDrama' && initialId?.startsWith('serial:') ? initialId.slice(7) : undefined;
  const initialTab = serialId ? 'serial' : initialCategory === 'shortDrama' && initialId ? 'online' : 'pending';
  const friends = useFriendsStatus();
  const target = entries?.find(entry => entry.id === initialId);
  const targetCategory = target ? followCategory(target) : initialCategory;
  const [selectedCategory, setSelectedCategory] = useState<FollowingCategory>();
  const categoryCounts = useMemo(() => {
    const counts: Record<FollowKind, number> = { movie: 0, tv: 0, anime: 0, unknown: 0 };
    for (const entry of entries || []) counts[followCategory(entry)]++;
    return counts;
  }, [entries]);
  type Section = 'history' | 'collection' | 'awards' | 'friends';
  const [page, setPage] = useState<Section>();
  const [awardFilter, setAwardFilter] = useState('全部');
  const preferredCategory = selectedCategory ?? targetCategory;
  const categoryOptions: { value: Exclude<FollowingCategory, 'history' | 'friends' | 'achievements'>; label: string; count: number }[] = CATEGORIES
    .filter(value => !lanCategories || value !== 'unknown' && lanCategories.includes(value))
    .filter(value => value !== 'unknown' || categoryCounts.unknown || preferredCategory === 'unknown' || manualWatches?.some(row => !knownMediaKind(row.kind)))
    .map(value => ({ value, label: CATEGORY_LABELS[value], count: categoryCounts[value] }));
  if (desktopMediaEnabled()) {
    categoryOptions.push({ value: 'shortDrama', label: '短剧', count: (shortDrama?.pending?.length || 0) + (shortDrama?.online?.length || 0) + (serials.data?.length || 0) });
  }
  if (!lanCategories || lanCategories.includes('library')) categoryOptions.push({ value: 'books', label: '图书', count: shelfBooks?.length ?? 0 });
  categoryOptions.sort((first, second) => second.count - first.count);
  const video = categoryOptions.some(option => option.value !== 'books');
  const sections: {value: Section; label: string; count: number}[] = [];
  if (video) sections.push({value:'history',label:'追看动态',count:0});
  if (categoryOptions.length) sections.push({value:'collection',label:'我的关注',count:0});
  if (video) sections.push({value:'awards',label:'观影成就',count:0});
  if (canUseFriends()) sections.push({value:'friends',label:'观影搭子',count:friends.data?.unread ?? 0});
  const selected = page ?? (targetCategory === 'friends' ? 'friends' : targetCategory === 'achievements' ? 'awards' : targetCategory && targetCategory !== 'history' ? 'collection' : 'history');
  const section = sections.find(option => option.value === selected)?.value ?? 'collection';
  const category = categoryOptions.find(option => option.value === preferredCategory)?.value ?? categoryOptions[0]?.value ?? 'unknown';
  const isShortDrama = category === 'shortDrama';
  const isBooks = category === 'books';
  const isHistory = section === 'history';
  const isFriends = section === 'friends';
  const [checkingShortDrama, setCheckingShortDrama] = useState(false);
  const [followingTab, setFollowingTab] = useState<'following' | 'updates' | 'watched'>('following');
  const [reservationTab, setReservationTab] = useState<ReservationTab>(initialTab);
  const [query, setQuery] = useState(''), [searchOpen, setSearchOpen] = useState(false), [selection, setSelection] = useState<DetailSelection | null>(null);
  const [pendingReservation, setPendingReservation] = useState<HongguoCard | null>(null);
  const onlyUpdates = followingTab === 'updates';
  const showWatched = !isBooks && !isFriends && (isShortDrama ? reservationTab === 'watched' : followingTab === 'watched');
  const favoritesTab = isShortDrama && reservationTab === 'favorites';
  const favorites = useQuery({
    queryKey: accountFavoritesKey,
    queryFn: () => window.libreTVDesktop!.shortDramaAccountFavorites(),
    enabled: section === 'collection' && favoritesTab && !suspended,
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const shortDramaWatched = useQuery({
    queryKey: shortDramaWatchedKey,
    queryFn: async () => window.libreTVDesktop?.shortDramaWatched?.() ?? [],
    enabled: (isShortDrama || isHistory || section === 'awards') && desktopMediaEnabled(),
    staleTime: 60_000,
    retry: false,
  });
  const watchedShortIds = useMemo(() => new Set(shortDramaWatched.data?.map(row => row.seriesId)), [shortDramaWatched.data]);
  const panelRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [renderWindow, setRenderWindow] = useState({ key: '', count: 8 });
  const sentinel = useRef<HTMLDivElement | null>(null);
  const initialRow = useRef<HTMLLIElement | null>(null), scrolled = useRef(false);
  useEffect(() => { if (initialId && initialRow.current && !scrolled.current) { scrolled.current = true; initialRow.current.scrollIntoView({ block: 'nearest' }); } }, [initialId, entries]);
  useFocusTrap(!suspended && !selection && !pendingReservation, panelRef);
  useEffect(() => suspended ? undefined : lockBodyScroll(), [suspended]);
  useEffect(() => {
    if (suspended || selection || pendingReservation) return;
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape' && !panelRef.current?.querySelector('[role="alertdialog"]')) { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [suspended, selection, pendingReservation, onClose]);
  const [resuming, setResuming] = useState(''); const resumeAbort = useRef<AbortController | null>(null); const router = useRouter();
  useEffect(() => () => resumeAbort.current?.abort(), []);
  const mode = useAppStore((state) => state.imageProxyMode), proxy = useAppStore((state) => state.customImageProxy);
  const sources = useVodSources();
  const { active: lan } = useLanVodSources();
  useSyncExternalStore(followSync.subscribe, followSync.snapshot, () => 0); const status = followSync.status(); const { toast } = useToast();
  const visible = useMemo(() => category === 'shortDrama' || category === 'books' ? []
    : filterFollowingEntries(entries || [], { category, onlyUpdates, query }), [entries, category, onlyUpdates, query]);
  const watched = isShortDrama ? shortDramaWatched.data || [] : (manualWatches || []).filter(mark => (mark.kind || 'unknown') === category);
  const library = favoritesTab ? favorites.data?.rows ?? [] : watched;
  const visibleLibrary = showWatched || favoritesTab ? library.filter(row => row.title.toLowerCase().includes(query.trim().toLowerCase())) : [];
  const resultCount = showWatched || favoritesTab ? visibleLibrary.length : visible.length;
  const filterKey = filterKeyOf(category, onlyUpdates, query, showWatched);
  const initialIndex = initialId && category === targetCategory && !showWatched && !onlyUpdates && !query ? visible.findIndex(entry => entry.id === initialId) : -1;
  const limit = renderWindow.key === filterKey ? renderWindow.count : renderWindow.key === '' && initialIndex >= 0 ? Math.max(8, Math.ceil((initialIndex + 1) / 8) * 8) : 8;
  const shown = visible.slice(0, limit), hasMore = limit < resultCount;
  const loadMore = () => setRenderWindow({ key: filterKey, count: limit + 8 });
  const changeSection = (next: Section) => {
    setPage(next);
    contentRef.current?.scrollTo({top: 0});
  };
  const changeCategory = (next: FollowingCategory) => {
    setSelectedCategory(next);
    if (next === category) return;
    setQuery(''); setSearchOpen(false);
    setFollowingTab('following');
    setReservationTab(initialTab);
    setRenderWindow({ key: filterKeyOf(next, false, ''), count: 8 }); contentRef.current?.scrollTo({ top: 0 });
  };
  const changeList = () => {
    setQuery('');
    setSearchOpen(false);
    setRenderWindow({ key: '', count: 8 });
    contentRef.current?.scrollTo({ top: 0 });
  };
  useEffect(() => {
    const element = sentinel.current;
    if (suspended || !element || !hasMore || selection || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(changes => { if (changes.some(change => change.isIntersecting)) { observer.disconnect(); setRenderWindow({ key: filterKey, count: limit + 8 }); } }, { root: contentRef.current, rootMargin: '120px' });
    observer.observe(element); return () => observer.disconnect();
  }, [suspended, hasMore, filterKey, limit, selection]);
  const selectedKind = knownMediaKind(selection?.kind);
  const metadata: RecommendItem | undefined = selection ? { id: selection.id, title: selection.title, titleAliases: selection.titleAliases?.slice(), cover: selection.cover || '', kind: selectedKind || 'movie', year: selection.year, doubanId: selection.doubanId, bangumiId: selection.bangumiId, imdbId: selection.imdbId, providers: [], regions: [], genres: [] } : undefined;
  const view = (entry: FollowEntry) => {
    void updateShared('follows', entry.id, { newUpdate: false });
    setSelection({ ...entry, titleAliases: followNames(entry).slice(1), kind: followCategory(entry), reference: entry.availability.reference });
  };
  const viewLibraryCard = (row: WatchedCard) => {
    if (!('seriesId' in row)) { setSelection({ ...row, id: manualWatchKey(row) }); return; }
    openShortDrama(row.seriesId);
  };
  const openShortDrama = (seriesId: string) => {
    start('/short-drama');
    if (window.location.pathname === '/short-drama') window.dispatchEvent(new CustomEvent(OPEN_SHORT_DRAMA_DETAIL, { detail: seriesId }));
    else router.push(`/short-drama?detail=${encodeURIComponent(seriesId)}`);
  };
  const viewHistory = (item: HistoryEntry, kind: FollowKind) => {
    const source = resolveSource(useAppStore.getState(), item.sourceKey, { url: item.sourceUrl });
    const reference = item.sourceKey && item.vodId ? {
      sourceKey: source?.key || item.sourceKey, sourceName: source?.name || item.sourceKey,
      sourceUrl: source?.url || item.sourceUrl, vodId: item.vodId, name: item.title,
      pic: item.pic, year: item.year, typeName: item.typeName,
    } : undefined;
    setSelection({ id: item.id, title: item.title, year: item.year, kind, cover: item.pic, reference });
  };
  const viewReservation = (row: HongguoCard, online: boolean) => {
    if (!online || !row.seriesId) { setPendingReservation(row); return; }
    void refreshShortDramaFollows(false, row.id).catch(() => {});
    openShortDrama(row.seriesId);
  };
  const openFriendWork = (work: FriendWork) => {
    if (work.kind === 'short' && work.seriesId) { openShortDrama(work.seriesId); return; }
    const kind = knownMediaKind(work.kind);
    if (!kind) return;
    setSelection({ ...work, kind, year: work.year?.toString(), id: JSON.stringify(work) });
  };
  const checkReservations = async () => {
    setCheckingShortDrama(true);
    try {
      if (reservationTab === 'serial') await window.libreTVDesktop!.shortDramaSerials('check');
      else await refreshShortDramaFollows(true);
    }
    catch { toast('短剧检查失败，请稍后重试', 'error'); }
    finally { setCheckingShortDrama(false); }
  };
  const resume = async (entry: FollowEntry) => {
    const progress = entry.progress; if (!progress || resuming) return;
    const controller = new AbortController(); resumeAbort.current = controller; setResuming(entry.id);
    try {
      const source = lan ? adultItemSource(sources, progress)
        : resolveSource(useAppStore.getState(), progress.sourceKey, { url: progress.sourceUrl });
      if (!source) throw new Error('原播放源暂不可用，请重新选择资源');
      const kind = knownMediaKind(followCategory(entry));
      const detail = await api.detail(progress.vodId, source, controller.signal, kind);
      if (!followMatches(entry, { title: detail.videoInfo.title || progress.title, year: detail.videoInfo.year || progress.year })) throw new Error('资源身份已变化，请重新选择资源');
      const index = resumeEpisode({ index: progress.episodeIndex, label: progress.episodeLabel, count: progress.totalEpisodes }, detail, kind);
      if (index === undefined) throw new Error('剧集目录已变化，请重新选择对应集');
      const extra = new URLSearchParams({ auto: '1', year: entry.year || '', episode: detail.episodeLabels?.[index] || '', count: String(detail.episodes.length), position: String(progress.playbackPosition), duration: String(progress.duration) });
      await updateShared('follows', entry.id, { newUpdate: false });
      if (kind === 'anime') {
        for (const alias of followNames(entry).slice(1)) extra.append('alias', alias);
        if (entry.bangumiId) extra.set('bangumi', entry.bangumiId);
        if (entry.doubanId) extra.set('douban', entry.doubanId);
      }
      if (!controller.signal.aborted) { start('/watch'); router.push(`${buildWatchUrl({ sourceKey: source.key, sourceUrl: source.url, detail: source.detail, vodId: progress.vodId, index, title: entry.title, kind: followCategory(entry) })}&${extra}`); }
    } catch (error) { if (!controller.signal.aborted) { toast(error instanceof Error ? error.message : '暂时无法续播，请重新选择资源', 'warning'); view(entry); } }
    finally { if (!controller.signal.aborted) setResuming(''); }
  };
  const reservationOptions: { value: ReservationTab; label: string; count: number }[] = [
    { value: 'online', label: '已上线', count: shortDrama?.online?.length || 0 },
    { value: 'pending', label: '待上线', count: shortDrama?.pending?.length || 0 },
    { value: 'serial', label: '连载中', count: serials.data?.length || 0 },
    { value: 'watched', label: '已看完', count: shortDramaWatched.data?.length || 0 },
    { value: 'favorites', label: '收藏', count: favorites.data?.rows.length ?? 0 },
  ];
  const followingOptions = [
    { value: 'following' as const, label: category === 'movie' || category === 'unknown' ? '关注中' : '在追', count: isShortDrama || isBooks || isFriends || isHistory ? 0 : categoryCounts[category] },
    { value: 'updates' as const, label: '有更新', count: entries?.filter(e => e.newUpdate && followCategory(e) === category).length ?? 0 },
    { value: 'watched' as const, label: '已看完', count: watched.length },
  ];
  const checking = isShortDrama ? checkingShortDrama : status.running;
  const serialTab = isShortDrama && reservationTab === 'serial';
  const lastCheck = serialTab ? serials.data?.reduce((latest, row) => Math.max(latest, row.checkedAt), 0)
    : isShortDrama ? shortDrama?.at : entries?.reduce((latest, row) => Math.max(latest, row.checkedAt || 0), 0);
  const watchingPending = isShortDrama ? shortDramaWatched.isPending : manualWatches === undefined;
  const showDesktopAwards = section === 'awards' && desktopMediaEnabled() && !lanCategories;
  const recorded = useLiveQuery(() => showDesktopAwards ? db.achievementWorks.toArray() : [], [showDesktopAwards]);
  const achievements = useMemo(() => {
    if (section !== 'awards') return [];
    if (showDesktopAwards) return watchedPosters(manualWatches ?? [], shortDramaWatched.data ?? [], recorded ?? []);
    return (manualWatches ?? []).filter(row => !lanCategories || (row.kind && row.kind !== 'unknown' && lanCategories.includes(row.kind)));
  }, [section, showDesktopAwards, manualWatches, shortDramaWatched.data, recorded, lanCategories]);
  const awardLabel = (row: WatchedCard) => 'seriesId' in row ? '短剧' : CATEGORY_LABELS[row.kind || 'unknown'];
  const awards = ['全部', ...new Set(achievements.map(awardLabel))];
  const activeAward = awards.includes(awardFilter) ? awardFilter : '全部';
  const updates = (entries ?? []).filter(row => row.newUpdate && categoryOptions.some(option => option.value === followCategory(row)));
  return <><div className="following-modal-backdrop" inert={suspended} aria-hidden={suspended} style={suspended ? { visibility: 'hidden', pointerEvents: 'none' } : selection ? { display: 'none' } : undefined} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={panelRef} role="dialog" aria-modal={!suspended} aria-label="我的" className="following-modal" tabIndex={-1}>
      <header className="following-modal-header"><h2>我的</h2>
        {!!categoryOptions.length && <FollowingTabs label="我的栏目" prefix="following-category" panelId="following-category-panel" options={sections} selected={section} onChange={changeSection} className="following-category-tabs" />}
        <button type="button" aria-label="关闭我的" title="关闭" onClick={onClose}><Icon name="close" /></button></header>
      <div ref={contentRef} className="following-page following-modal-content">
    {!categoryOptions.length && <p className="mt-3 text-sm text-muted">当前网页未开放可关注的栏目。</p>}
    {!!categoryOptions.length && <>
    <div role="tabpanel" id="following-category-panel" aria-labelledby={`following-category-${section}`} className={section === "collection" && isBooks ? 'following-books-panel' : undefined}>
    {section === 'collection' && <FollowingTabs label="作品分类" prefix="following-kind" panelId="following-category-panel"
      options={categoryOptions} selected={category} onChange={changeCategory} className="today-kinds" />}
    {isHistory ? <div className="today">
      <section><HistoryPanel onClose={onClose} watchedShorts={shortDramaWatched.data}
        onVideoDetails={viewHistory} onShortDetails={openShortDrama} /></section>
      {!!shortDrama?.online?.some(row => row.seriesId) && <section>
        <TodayHeading title="预约已上线" action="全部预约" onClick={() => { changeSection('collection'); changeCategory('shortDrama'); setReservationTab('online'); }} />
        <ShortDramaReservations watchedIds={watchedShortIds} preview selected="online" onClose={onClose} onDetails={viewReservation} />
      </section>}
      {!!updates.length && <section><TodayHeading title="追更速递" />
        <div className="today-strip">{updates.map(row => <article key={row.id}>
          <button className="w-full text-left" type="button" onClick={() => view(row)}>
            <span className="following-card-cover">
              <SmartImage url={row.cover} mode={mode} customProxy={proxy} className="poster-image" alt="" />
              {isWatched(row) && <WatchedCheck />}
            </span>
            <TodayTitle as="strong" title={row.title} /><small>{availabilityText(row.availability)}</small>
          </button>
          <PosterDetailsButton className="following-detail-button" title={row.title} onClick={() => view(row)} />
        </article>)}</div>
      </section>}
      {friends.isSuccess && friends.data.setup && friends.data.account && <TodayFriends key={friends.data.account.id} me={friends.data.account} open={openFriendWork} more={() => changeSection('friends')} />}
      {desktopMediaEnabled() && <TodayRank open={openShortDrama} close={onClose} />}
    </div> : section === 'awards' ? <div className="today-awards">
      {desktopMediaEnabled() && <AchievementWall initiallyOpen={targetCategory === 'achievements'} accountId={friends.data?.setup ? friends.data.account?.id : undefined} />}
      <div className="today-heading"><h3>已看完 <span>{achievements.length} 部</span></h3>
        <div className="following-tabs" role="group" aria-label="成就分类">{awards.map(label =>
          <button type="button" key={label} aria-pressed={label === activeAward} onClick={() => setAwardFilter(label)}>{label}</button>)}</div>
      </div>
      {achievements.length ? <LibraryCards rows={achievements.filter(row => activeAward === '全部' || awardLabel(row) === activeAward)} onOpen={viewLibraryCard} />
        : <p className="catalog-empty">看完或手动标记的作品会显示在这里</p>}
    </div> : isFriends ? <FriendsPanel onLater={onClose} initialDraft={friendDraft} onOpen={openFriendWork} />
    : isBooks ? <BookShelf books={shelfBooks} query={query} onDiscover={onClose} onOpenBook={onClose} controls={
      <div className="following-controls">
        <input type="search" className="input" aria-label="搜索书架" placeholder="搜索书名、作者…" value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={() => { onClose(); openBookFollows(); }}>我的书单</button>
      </div>
    } /> : <>
    <div className="following-toolbar">
    {isShortDrama ? <FollowingTabs label="短剧分类" prefix="following-reservations" panelId="following-reservations-panel"
      group={{ title: '预约', values: ['online', 'pending'] }} options={reservationOptions} selected={reservationTab} className="following-segments" onChange={value => { if (value !== reservationTab) { setReservationTab(value); changeList(); } }} />
      : <FollowingTabs label="观看状态" prefix="following-status" panelId="following-status-panel"
        options={followingOptions} selected={followingTab} className="following-segments" onChange={value => { if (value !== followingTab) { setFollowingTab(value); changeList(); } }} />}
    <div className="following-tools">
      {(!isShortDrama || showWatched || favoritesTab) && <button type="button" aria-label="搜索片名" aria-expanded={searchOpen} title="搜索片名"
        onClick={() => { setSearchOpen(!searchOpen); setQuery(''); }}><Icon name={searchOpen ? 'close' : 'search'} /></button>}
      {favoritesTab ? <button type="button" aria-label="刷新红果账号收藏" title="刷新红果账号收藏"
        disabled={favorites.isFetching} onClick={() => void favorites.refetch()}>
        <Icon name="refresh" className={favorites.isFetching ? 'animate-spin' : ''} />
      </button> : !showWatched && <button type="button" aria-label="检查更新" title={lastCheck ? '最近检查 · ' + formatCheckTime(lastCheck) : '检查更新'}
        disabled={isShortDrama ? checkingShortDrama || (!serialTab && !shortDrama?.signedIn && !shortDrama?.error) : status.running || !entries?.length}
        onClick={() => isShortDrama ? void checkReservations() : void enqueueFollowChecks((entries || []).map(entry => entry.id), { includeCompleted: true }).catch(() => toast('检查失败，请稍后重试', 'error'))}>
        {checking && <span role="status">{isShortDrama ? '检查中' : status.completed + '/' + status.total}</span>}
        <Icon name="refresh" className={checking ? 'animate-spin' : ''} />
      </button>}
    </div>
    {searchOpen && <input type="search" autoFocus className="input" aria-label="搜索关注作品" placeholder="搜索片名…"
      value={query} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setQuery(''); setSearchOpen(false); } }}
      onChange={event => { setQuery(event.target.value); contentRef.current?.scrollTo({ top: 0 }); }} />}
    </div>
    <div role="tabpanel" id={isShortDrama ? 'following-reservations-panel' : 'following-status-panel'}
      aria-labelledby={isShortDrama ? `following-reservations-${reservationTab}` : `following-status-${followingTab}`}>
    {favoritesTab ? <>
      {favorites.isPending ? <p role="status" className="catalog-empty">正在读取红果账号收藏…</p>
        : favorites.isError ? <div className="following-empty"><p role="alert">暂时无法读取红果账号收藏。</p>
          <button type="button" className="btn-ghost" onClick={() => void favorites.refetch()}>重试</button></div>
        : !favorites.data.signedIn ? <div className="following-empty"><p>登录红果账号后可查看收藏。</p>
          <Link href="/short-drama" className="btn-primary" onClick={onClose}>前往短剧</Link></div>
        : <>
          {favorites.data.error && <p role="alert" className="text-sm text-muted">{favorites.data.error}</p>}
          {visibleLibrary.length ? <LibraryCards rows={visibleLibrary.slice(0, limit)} favorites={{ watchedIds: watchedShortIds, generation: favorites.data.favoriteGeneration }} onOpen={viewLibraryCard} />
            : !favorites.data.error && <p className="catalog-empty">{query ? '没有匹配的作品' : '暂无红果账号收藏'}</p>}
        </>}
    </> : showWatched ? <>
      {isShortDrama && shortDramaWatched.isError ? <div className="following-empty">
        <p role="alert">暂时无法读取已看完的短剧。</p>
        <button type="button" className="btn-ghost" onClick={() => void shortDramaWatched.refetch()}>重试</button>
      </div> : watchingPending ? <p className="catalog-empty" role="status">正在读取已看完的作品…</p>
        : visibleLibrary.length ? <LibraryCards rows={visibleLibrary.slice(0, limit)} onOpen={viewLibraryCard} />
          : <p className="catalog-empty">{query ? '没有匹配的作品' : '暂无已看完的作品'}</p>}
    </> : serialTab ? <SerialList initialId={serialId} onDetails={openShortDrama} /> : isShortDrama ? <ShortDramaReservations watchedIds={watchedShortIds} initialId={initialCategory === 'shortDrama' ? initialId : undefined}
      selected={reservationTab === 'online' ? 'online' : 'pending'} onClose={onClose} onDetails={viewReservation} /> : <>
    <div className="following-results">
    {!entries ? <p role="status" className="catalog-empty">正在读取关注作品…</p> : !entries.length ? <div className="following-empty"><Icon name="bookmark" className="w-10 h-10" /><h2>还没有关注的影片</h2><p>在推荐海报、影片详情或播放页点击“关注”，这里就会记录更新和观看进度。</p><Link href="/" className="btn-primary" onClick={onClose}>发现热门精选</Link></div> : !visible.length ? <p className="catalog-empty">{query || onlyUpdates ? '没有符合条件的关注项' : `暂无关注的${CATEGORY_LABELS[category]}`}</p> : <ul className="following-card-grid">{shown.map((entry) => {
      const progress = entry.progress, percent = progress?.duration ? Math.max(0, Math.min(100, Math.round(progress.playbackPosition / progress.duration * 100))) : 0;
      const kind = followCategory(entry), work = friendWork({ ...entry, kind });
      const marked = isWatched({ ...entry, kind });
      const info = entry.availability;
      const episode = info.state === 'episodes' && info.latestEpisode;
      const latest = episode ? (info.completed ? '全 ' : '更新至 ') + episode + ' 集'
        : info.state === 'feature' ? '正片' : info.state === 'pv' ? '预告' : info.state === 'waiting' ? '待更新' : availabilityText(info);
      const position = progress && kind === 'movie' ? '看到 ' + formatTime(progress.playbackPosition) : followWatchText(entry);
      const details = [entry.year, availabilityText(info), info.totalSource && '总集数来源：' + ({douban:'豆瓣',imdb:'IMDb',source:'点播源'})[info.totalSource],
        progress && formatTime(progress.playbackPosition) + (progress.duration ? ' / ' + formatTime(progress.duration) : ''),
        entry.checkedAt && '最近检查 · ' + formatCheckTime(entry.checkedAt)].filter(Boolean).join(' · ');
      return <li key={entry.id} ref={entry.id === initialId ? initialRow : undefined} className={`following-card${entry.id === initialId ? ' is-highlighted' : ''}`} data-follow-id={entry.id}>
        <div className="following-art">
          <button type="button" className="following-card-cover" aria-label={`查看《${entry.title}》资源${marked ? '，已看完' : ''}`} onClick={() => view(entry)}>
            <Icon name="bookmark" className="w-8 h-8" />
            {entry.cover && <SmartImage url={entry.cover} mode={mode} customProxy={proxy} alt="" className="poster-image" />}
            {marked && <WatchedCheck />}
            {entry.newUpdate && <span className="following-dot" aria-label="有更新" />}
          </button>
          <PosterDetailsButton className="following-detail-button" title={entry.title} onClick={() => view(entry)} />
          <div className="following-card-actions keep-shared-visible">
            {progress && <button type="button" className="following-card-resume" title="继续观看" aria-label={`继续观看《${entry.title}》`} disabled={!!resuming} onClick={() => void resume(entry)}>
              <Icon name={resuming === entry.id ? 'refresh' : 'play'} className={resuming === entry.id ? 'animate-spin' : ''} /></button>}
            <FriendShareButton compact draft={work && { work, status: 'following' }} />
            <PosterMenu entry={entry} marked={marked} onView={() => view(entry)} />
          </div>
          {!!progress && progress.duration > 0 && <div className="following-progress" role="progressbar" aria-label={entry.title + '观看进度'} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: percent + '%' }} /></div>}
        </div>
        <div className="following-card-copy"><h2 title={entry.title}>{entry.title}</h2>
          <p className="following-meta" title={details}>{position} · {latest}</p>
        </div>
      </li>;
    })}</ul>}</div></>}
    {hasMore && <div ref={sentinel} className="following-scroll-loader"><button type="button" onClick={loadMore}>继续向下浏览</button></div>}
    </div></>}</div>
  </>}</div></section></div><DetailModal key={selection?.id || 'closed'} item={selection?.reference || null} lookupTitle={selection && !selection.reference ? selection.title : undefined} recommendation={metadata} sources={sources} onClose={() => setSelection(null)} onPlaybackStart={() => start('/watch')} />
    {pendingReservation && <ShortDramaDialog title={pendingReservation.title} close={() => setPendingReservation(null)}>
      <p className="text-sm text-muted">{['待上线', hongguoReservationDate(pendingReservation, false)?.label || pendingReservation.expected, pendingReservation.total ? `${pendingReservation.total} 集` : ''].filter(Boolean).join(' · ')}</p>
      <CancelReservation card={pendingReservation} className="btn mt-3" onCancelled={() => setPendingReservation(null)} />
      {pendingReservation.description && <p className="mt-3 whitespace-pre-wrap">{pendingReservation.description}</p>}
    </ShortDramaDialog>}
  </>;
}
