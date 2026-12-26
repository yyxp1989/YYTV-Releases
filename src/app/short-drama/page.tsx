'use client';
import { useFollowingPlayback } from '@/components/following-playback';
import { friendWork, recordFriendsCompletion } from '@/lib/friends';
import { usePlaybackPresence } from '@/components/friends/presence';
import { FriendShareButton } from '@/components/friends-panel';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueries, useQueryClient } from '@tanstack/react-query';
import { Icon } from '@/components/icon';
import { PosterDetailsButton } from '@/components/poster-details-button';
import { Header } from '@/components/header';
import { CancelReservation } from '@/components/cancel-reservation';
import { HongguoReservationDate } from '@/components/hongguo-reservation-date';
import { DramaOriginalNovel } from '@/components/books/drama-original-novel';
import {
  OPEN_SHORT_DRAMA_DETAIL, RESUME_SHORT_DRAMA_HISTORY, hongguoCoverUrl, hongguoEpisodeStatus, hongguoProgressBadge, hongguoRankGroups, hongguoRankLabels, hongguoReservationDate, sortPendingReservations,
  type DramaCredit, type HongguoCard, type HongguoCatalogGenre, type HongguoDetail, type HongguoRankBoard, type HongguoRankGroup,
  type HongguoList, type HongguoMetadata, type HongguoPlayerInfo, type HongguoPlaybackPrefs, type HongguoPlaylist, type HongguoRecommendations,
  type HongguoProgressIndex, type HongguoSeasonReservation,
} from '@/lib/hongguo';
import { refreshShortDramaFollows, serialsKey, useShortDramaSerials } from '@/lib/short-drama-follows';
import { isShortDramaSeriesId } from '@/lib/books/original-novel-search';
import './short-drama.css';
import { HongguoQrLogin, ShortDramaDialog } from '@/components/hongguo-login';

const tabs = [
  ['discover', '发现'], ['feed', '推荐'], ['favorites', '收藏'], ['reservations', '预约'], ['history', '观看记录'],
] as const;
type Tab = typeof tabs[number][0];

function tabVisible(tab: Tab, prefs?: HongguoPlaybackPrefs) {
  if (tab === 'reservations') return !!prefs?.show_reservations_tab;
  if (tab === 'history') return !!prefs?.show_history_tab;
  return true;
}

function DramaShare({ card }: { card: HongguoCard }) {
  const work = friendWork({ ...card, kind: 'short' });
  return <FriendShareButton compact className="poster-share" draft={work && { work, status: 'shared' }} />;
}

function cover(card: HongguoCard) {
  const src = hongguoCoverUrl(card.cover);
  return <><Icon name={card.upcoming ? 'clock' : 'play'} className="w-7 h-7" />{card.cover && (
    // Public upstream thumbnails can have signed query strings.
    // eslint-disable-next-line @next/next/no-img-element
    <img key={src} src={src} alt="" loading="lazy" referrerPolicy={src !== card.cover ? 'same-origin' : 'no-referrer'}
      onError={event => { event.currentTarget.hidden = true; }} />
  )}</>;
}

function CompletedCoverBadge({ card, progress }: { card: HongguoCard; progress?: HongguoProgressIndex[string] }) {
  if (card.upcoming || hongguoProgressBadge(card, progress) !== '已看完') return null;
  return <span className="short-drama-progress is-completed">已看完</span>;
}

function SerialFollowButton({ seriesId }: { seriesId: string }) {
  const client = useQueryClient();
  const serials = useShortDramaSerials();
  const followed = serials.data?.some(row => row.seriesId === seriesId);
  const change = useMutation({
    mutationFn: (action: 'follow' | 'remove') => window.libreTVDesktop!.shortDramaSerials(action, seriesId),
    onSuccess: rows => client.setQueryData(serialsKey, rows),
  });
  return <>
    <button type="button" className="btn btn-ghost" aria-pressed={!!followed}
      title={followed ? '取消关注更新' : '关注更新'} disabled={change.isPending || serials.isPending}
      onClick={() => change.mutate(followed ? 'remove' : 'follow')}>
      <Icon name={followed ? 'check' : 'plus'} className="w-4 h-4" />{followed ? '已关注更新' : '关注更新'}
    </button>
    {change.isError && <span role="alert" className="short-drama-dialog-error">关注操作失败，请重试</span>}
  </>;
}

function cardNote(card: HongguoCard) {
  return card.total > 0 ? `${card.total} 集` : '';
}

export default function ShortDramaPage() {
  const following = useFollowingPlayback();
  const fromFollowing = following.target === '/short-drama';
  const queryClient = useQueryClient();
  const panel = useRef<HTMLElement>(null);
  const playerScroll = useRef<HTMLDivElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const topicTrigger = useRef<HTMLButtonElement>(null);
  const scroll = useRef(0);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const detailHistory = useRef<HongguoCard[]>([]);
  const opening = useRef<Promise<void> | null>(null);
  const currentDetail = useRef('');
  const openLinkedDetail = useRef<(seriesId: string) => void>(null);
  const resumingRequest = useRef(false);
  const resumeHistory = useRef<(seriesId: string) => Promise<void>>(null);
  const playerBack = useRef<'list' | 'details'>('details');
  const [feedFilters, setFeedFilters] = useState<{ group: HongguoRankGroup; playlist: 'recommend' | 'hot' | 'new' }>({
    group: 'all', playlist: 'recommend',
  });
  const feedSession = useRef<string | undefined>(undefined);
  const feedPool = useRef<HongguoCard[][]>([]);
  const feedSeen = useRef(new Set<string>());
  const lastFeedId = useRef('');
  const feedReturn = useRef<HongguoCard | undefined>(undefined);
  const feedWheel = useRef({ delta: 0, at: 0, switched: false });
  const scrollPlayer = useRef<(delta: number) => void>(null);
  const feedRequest = useRef<number | null>(null);
  const [feedLoading, setFeedLoading] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [tab, setRenderedTab] = useState<Tab>('discover');
  const requestedTab = useRef(tab);
  const setTab = useCallback((next: Tab) => {
    requestedTab.current = next;
    setRenderedTab(next);
  }, []);
  const [ranking, setRanking] = useState({ group: hongguoRankGroups[0], board: 'hot' as HongguoRankBoard });
  const requestedRanking = useRef(ranking);
  const { group: rankGroup, board: rankBoard } = ranking;
  const [listSource, setListSource] = useState<'account' | 'local'>();
  const [online, setOnline] = useState(false);
  const [mode, setMode] = useState<'list' | 'details' | 'player'>('list');
  const [detail, setDetail] = useState<HongguoDetail>();
  const [metadata, setMetadata] = useState<{ id: string; feed: boolean; info?: HongguoMetadata }>();
  const [related, setRelated] = useState<{ id: string; info?: HongguoPlayerInfo }>();
  const [actor, setActor] = useState<{ id: string; member: DramaCredit }>();
  const [topic, setTopic] = useState<{ id: string; label: string }>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [pendingPlay, setPendingPlay] = useState('');
  const [progress, setProgress] = useState<HongguoProgressIndex>({});
  const [savingWatched, setSavingWatched] = useState(false);
  const [episode, setEpisode] = useState(0);
  const [submitted, setSubmitted] = useState('');
  const searchReturn = useRef<{ tab: Tab; feedCard?: HongguoCard }>(undefined);
  const [account, setAccount] = useState<{ nickname: string } | null>(null);
  const [dialog, setDialog] = useState<'account' | 'playback'>();
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [prefs, setPrefs] = useState<HongguoPlaybackPrefs>();
  const [playlist, setPlaylist] = useState<HongguoPlaylist>({ enabled: true, rows: [] });
  const [highlight, setHighlight] = useState('');
  const [favorites, setFavorites] = useState<HongguoCard[]>([]);
  const [accountFavorites, setAccountFavorites] = useState<HongguoCard[]>([]);
  const [savingAccountFavorite, setSavingAccountFavorite] = useState(false);
  const [importingFavorites, setImportingFavorites] = useState(false);
  const [importSummary, setImportSummary] = useState('');
  const [result, setResult] = useState<HongguoList>({ rows: [] });
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const consumedRefresh = useRef(0);
  const preferAccount = (listSource ?? (account ? 'account' : 'local')) === 'account';
  const accountCollection = tab === 'favorites' && (preferAccount || !favorites.length);
  const accountResume = tab === 'history' && preferAccount;
  const currentListKey = JSON.stringify([tab, rankGroup.id, rankBoard, accountResume, accountCollection, online, submitted, account?.nickname]);
  const [fetchedKey, setFetchedKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState('');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    const desktop = window.libreTVDesktop;
    const element = panel.current;
    if (!desktop?.hongguoOpen || !element) {
      setError('请在 YYTV Mac 应用中打开短剧。');
      return;
    }
    const invalidatePlaybackRequest = () => {
      detailRequest.current++;
      feedRequest.current = null;
    };
    const showReservation = (id: unknown) => {
      if (typeof id !== 'string' || !/^\d{1,30}$/.test(id)) return;
      invalidatePlaybackRequest();
      setMode('list');
      setTab('reservations');
      setFeedLoading(false);
      setSubmitted('');
      setOnline(true);
      setHighlight(id);
    };
    showReservation(new URLSearchParams(location.search).get('reservation'));
    const bounds = () => {
      const rect = element.getBoundingClientRect();
      const clipTop = playerScroll.current?.getBoundingClientRect().top ?? 0;
      // A native player sits above Chromium's top layer, including popovers.
      const preview = document.querySelector('.follow-preview')?.getBoundingClientRect();
      const overlapsPreview = !!preview && preview.left < rect.right && preview.right > rect.left
        && preview.top < rect.bottom && preview.bottom > Math.max(clipTop, rect.top);
      const overlay = overlapsPreview || Array.from(document.querySelectorAll<HTMLElement>(
        '[role="dialog"], [role="alertdialog"], dialog[open], .site-header details[open]',
      )).some(node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
      return { x: Math.round(rect.x), y: Math.round(rect.y), clipTop: Math.round(clipTop),
        width: Math.round(rect.width), height: Math.round(rect.height), overlay,
        showPlaybackInfo: element.hasAttribute('data-show-playback-info') };
    };
    let previous = '';
    let opened = false;
    const layout = () => {
      if (!opened || location.pathname !== '/short-drama') return;
      const next = bounds();
      const key = JSON.stringify(next);
      if (key === previous) return;
      previous = key;
      void desktop.hongguoBounds(next).catch(() => {});
    };
    let frame = 0;
    const scheduleLayout = () => {
      if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; layout(); });
    };
    const resized = new ResizeObserver(scheduleLayout);
    resized.observe(element);
    const overlays = new MutationObserver(scheduleLayout);
    overlays.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['open', 'role', 'hidden', 'aria-hidden', 'data-show-playback-info'],
    });
    window.addEventListener('resize', scheduleLayout);
    const viewport = playerScroll.current;
    viewport?.addEventListener('scroll', scheduleLayout);
    let cancelled = false;
    let timer = 0;
    const open = (remaining = 40) => {
      if (location.pathname !== '/short-drama' && remaining > 0) {
        timer = window.setTimeout(() => open(remaining - 1), 50);
        return;
      }
      void desktop.hongguoOpen(bounds()).then(() => {
        if (cancelled) return;
        opened = true;
        layout();
        setResuming(isShortDramaSeriesId(new URL(location.href).searchParams.get('resume')));
        setReady(true);
      }).catch(() => {
        if (!cancelled) setError('短剧模块启动失败，请重试。');
      });
    };
    open();
    return () => {
      cancelled = true;
      invalidatePlaybackRequest();
      clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      resized.disconnect();
      overlays.disconnect();
      window.removeEventListener('resize', scheduleLayout);
      viewport?.removeEventListener('scroll', scheduleLayout);
    };
  }, [attempt, setTab]);

  const feed = tab === 'feed' && (mode === 'list' || (mode === 'player' && playerBack.current === 'list'));
  const showFeedLayout = feed || (tab === 'feed' && mode === 'details');
  const detailId = mode === 'player' || mode === 'details' ? detail?.seriesId : undefined;
  const currentMetadata = metadata?.id === detailId && metadata?.feed === feed ? metadata : undefined;
  const publicInfo = currentMetadata?.info;
  const reservationDate = detail?.upcoming ? hongguoReservationDate(detail, false) : undefined;
  const episodeStatus = detail && !detail.upcoming ? hongguoEpisodeStatus(detail.total, publicInfo) : '';
  useEffect(() => {
    if (!detailId) return;
    let active = true;
    void window.libreTVDesktop?.hongguoBridge('metadata', { id: detailId, official: feed }).then(info => {
      if (active) setMetadata({ id: detailId, feed, info });
    }).catch(() => {
      if (active) setMetadata({ id: detailId, feed });
    });
    return () => { active = false; };
  }, [detailId, feed]);

  const playerId = mode === 'player' ? detailId : undefined;
  useEffect(() => {
    if (!playerId) return;
    if (playerScroll.current) playerScroll.current.scrollTop = 0;
  }, [playerId, feed]);

  const detailPageId = mode === 'details' ? detail?.id : undefined;
  useEffect(() => {
    if (detailPageId) detailHeading.current?.focus({ preventScroll: true });
  }, [detailPageId]);

  const relatedId = !feed && !detailLoading ? detailId : undefined;
  const currentRelated = related?.id === relatedId ? related : undefined;
  const otherSeasons = currentRelated?.info?.seasons.filter(season => season.id !== detailId) || [];
  const otherVersions = currentRelated?.info?.versions || [];
  useEffect(() => {
    if (!relatedId) return;
    let active = true;
    void window.libreTVDesktop?.hongguoBridge('player-info', { id: relatedId }).then(info => {
      if (active) setRelated({ id: relatedId, info });
    }).catch(() => {
      if (active) setRelated({ id: relatedId });
    });
    return () => { active = false; };
  }, [relatedId]);

  useEffect(() => {
    if (!ready) return;
    const desktop = window.libreTVDesktop!;
    let active = true;
    const loadAccount = () => desktop.hongguoBridge('account', undefined).then(value => {
      if (active) setAccount(value);
    }).catch(() => {});
    void desktop.hongguoBridge('playback-prefs', {}).then(value => {
      if (active) setPrefs(current => current ?? value);
    }).catch(() => {});
    void loadAccount();
    void desktop.hongguoBridge('playlist', {}).then(value => { if (active) setPlaylist(value); }).catch(() => {});
    void desktop.hongguoBridge('local', undefined).then(rows => {
      if (active) setFavorites(rows);
    }).catch(() => { if (active) setActionError('本机短剧收藏暂时无法读取。'); });
    const off = desktop.onHongguoEvent(event => {
      if (event.kind === 'episode' && event.id === currentDetail.current && event.episode > 0) setEpisode(event.episode);
      if (event.kind === 'player-scroll') scrollPlayer.current?.(event.delta);
      if (event.kind === 'playlist') setPlaylist(event.list);
      if (event.kind === 'favorites') {
        void desktop.hongguoBridge('local', undefined).then(rows => { if (active) setFavorites(rows); }).catch(() => {});
      }
      if (event.kind === 'season') {
        currentDetail.current = event.detail.seriesId;
        setActor(undefined);
        setTopic(undefined);
        setDetail(event.detail);
        setEpisode(event.episode || event.detail.episodes.find(item => !item.locked)?.index || 0);
      }
      if (event.kind === 'account') {
        if (feedRequest.current !== null && feedRequest.current === detailRequest.current) {
          detailRequest.current++;
          feedRequest.current = null;
          setFeedLoading(false);
        }
        feedSession.current = undefined;
        feedPool.current = [];
        feedSeen.current = new Set(lastFeedId.current ? [lastFeedId.current] : []);
        listRequest.current++;
        setAccount(null);
        setAccountFavorites([]);
        setResult({ rows: [] });
        if (event.error) setActionError(event.error);
        void loadAccount();
      }
    });
    return () => { active = false; off(); };
  }, [ready]);

  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!ready || !account || !desktop) return;
    let active = true;
    const load = () => {
      void desktop.hongguoBridge('library', { kind: 'favorites' }).then(value => {
        if (active && value.signedIn) setAccountFavorites(value.rows);
      }).catch(() => {});
    };
    load();
    const stop = desktop.onHongguoEvent(event => {
      if (event.kind === 'library' && event.list === 'favorites') load();
    });
    return () => { active = false; stop(); };
  }, [account, ready]);

  useEffect(() => {
    if (!ready) return;
    const desktop = window.libreTVDesktop!;
    let active = true, latestRequest = 0;
    const loadProgress = () => {
      const request = ++latestRequest;
      void desktop.hongguoBridge('progress', undefined).then(value => {
        if (active && request === latestRequest) setProgress(value);
      }).catch(() => {});
    };
    const off = desktop.onHongguoEvent(event => { if (event.kind === 'progress') loadProgress(); });
    loadProgress();
    return () => { active = false; off(); };
  }, [ready]);

  const deferList = resuming || (mode === 'player' && tab === 'history');
  useEffect(() => {
    if (!ready || deferList || tab === 'feed') return;
    const desktop = window.libreTVDesktop!;
    let active = true;
    const fetchList = async (force = false) => {
      const token = ++listRequest.current;
      setBusy(true);
      setListError('');
      try {
        const rows = tab === 'discover'
          ? submitted ? await desktop.hongguoBridge('search', { query: submitted })
            : await desktop.hongguoBridge('discover', { group: rankGroup.id, board: rankBoard, page: 1 })
          : tab === 'reservations'
            ? account ? await desktop.hongguoBridge('library', { kind: online ? 'online' : 'pending', force }) : { rows: [] }
            : tab === 'favorites'
              ? accountCollection && account ? await desktop.hongguoBridge('library', { kind: 'favorites', force }) : { rows: [] }
              : await desktop.hongguoBridge('history', { account: accountResume, force });
        if (active && token === listRequest.current) {
          if (tab === 'discover' && !submitted && rankGroup.id === 'all' && rankBoard === 'hot') {
            queryClient.setQueryData(['today-short-hot'], rows.rows.filter(row => row.seriesId).slice(0, 10));
          }
          setResult(tab === 'reservations' && !online
            ? { ...rows, rows: sortPendingReservations(rows.rows) }
            : rows);
          setFetchedKey(currentListKey);
          setPage(1);
        }
      } catch {
        if (active && token === listRequest.current) setListError('加载失败，请刷新重试。');
      } finally {
        if (active && token === listRequest.current) setBusy(false);
      }
    };
    void fetchList(refresh !== consumedRefresh.current);
    consumedRefresh.current = refresh;
    const stop = desktop.onHongguoEvent(event => {
      if (tab === 'history' && event.kind === 'progress') void fetchList();
      if (event.kind === 'library' && (tab === 'reservations' && event.list === 'reservations'
        || accountCollection && event.list === 'favorites')) void fetchList();
    });
    return () => { active = false; stop(); };
  }, [queryClient, ready, deferList, tab, rankGroup.id, rankBoard, accountResume, accountCollection, account, online, submitted, currentListKey, refresh]);

  useEffect(() => {
    if (!sentinel.current || mode !== 'list' || tab !== 'discover' || busy || fetchedKey !== currentListKey || !result.hasMore || listError) return;
    let triggered = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || triggered) return;
      triggered = true;
      const token = ++listRequest.current;
      const next = page + 1;
      setBusy(true);
      const desktop = window.libreTVDesktop!;
      const request = submitted ? desktop.hongguoBridge('search', { query: submitted, page: next })
        : desktop.hongguoBridge('discover', { group: rankGroup.id, board: rankBoard, page: next });
      void request.then(more => {
        if (token !== listRequest.current) return;
        setResult(value => {
          const seen = new Set(value.rows.map(row => row.id));
          const added = more.rows.filter(row => !seen.has(row.id));
          return { ...more, hasMore: more.hasMore && added.length > 0, rows: [...value.rows, ...added] };
        });
        setPage(next);
      }).catch(() => {
        if (token === listRequest.current) setListError('加载更多失败，请刷新重试。');
      }).finally(() => {
        if (token === listRequest.current) setBusy(false);
      });
    }, { root: list.current, rootMargin: '120px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [mode, tab, rankGroup.id, rankBoard, submitted, page, result.hasMore, busy, listError, fetchedKey, currentListKey]);

  useEffect(() => {
    if (mode === 'list' && list.current) list.current.scrollTop = scroll.current;
  }, [mode]);

  useEffect(() => {
    if (highlight && mode === 'list' && tab === 'reservations' && online) {
      list.current?.querySelector('.short-drama-highlight')?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlight, mode, tab, online, result]);

  const resetScroll = () => {
    scroll.current = 0;
    if (list.current) list.current.scrollTop = 0;
  };

  const selectRanking = (change: { group: typeof rankGroup } | { board: HongguoRankBoard }) => {
    const previous = requestedRanking.current;
    const group = 'group' in change ? change.group : previous.group;
    const board = 'board' in change ? change.board : group.boards.includes(previous.board) ? previous.board : 'hot';
    if (!group.boards.includes(board) || (group.id === previous.group.id && board === previous.board)) return;
    const next = { group, board };
    requestedRanking.current = next;
    setRanking(next);
    resetScroll();
  };

  const changeTab = (next: Tab) => {
    if (next === requestedTab.current && !submitted && (mode === 'list' || feed)) return;
    if (fromFollowing) following.discard();
    detailRequest.current++;
    feedRequest.current = null;
    feedReturn.current = undefined;
    setFeedLoading(false);
    setActionError('');
    setTopic(undefined);
    setTab(next);
    setListSource(undefined);
    setImportSummary('');
    searchReturn.current = undefined;
    setSubmitted('');
    setMode('list');
    if (mode === 'player') void window.libreTVDesktop?.hongguoBridge('back', undefined).catch(() => {});
    if (next === 'feed') void nextFeed();
    resetScroll();
  };

  const beginPlayback = () => {
    let finish!: () => void;
    opening.current = new Promise<void>(resolve => { finish = resolve; });
    return () => {
      opening.current = null;
      finish();
    };
  };

  const launchPlayback = async (item: HongguoDetail, index: number, fromFeed = false, historySource?: 'account' | 'local') => {
    const resumeAccount = !fromFeed && (historySource ? historySource === 'account' : accountResume && mode !== 'player' && !!item.episode);
    const preferred = historySource || resumeAccount ? item.episode : progress[item.seriesId]?.episode;
    const initial = item.episodes.find(row => !row.locked && row.index === preferred) || item.episodes.find(row => !row.locked);
    if (!initial) throw new Error('这部短剧暂无可播放分集。');
    setEpisode(index || initial.index);
    await window.libreTVDesktop!.hongguoBridge('play', { id: item.seriesId, episode: index, account: !index && resumeAccount, recommendation: fromFeed });
  };

  const openCard = async (card: HongguoCard, autoplay: boolean, fromFeed = feed, historySource?: 'account' | 'local') => {
    if (mode === 'list') {
      detailHistory.current = [];
      if (fromFollowing && actionError && !historySource) following.discard();
    }
    if (card.upcoming && !opening.current) {
      detailRequest.current++;
      scroll.current = list.current?.scrollTop || 0;
      currentDetail.current = '';
      setDetail({ ...card, episodes: [] });
      setDetailLoading(false);
      setActionError('');
      setMode('details');
      return;
    }
    if (!card.seriesId || opening.current) return;
    if (!fromFeed && tab === 'reservations' && online) void refreshShortDramaFollows(false, card.id).catch(() => {});
    const seq = ++detailRequest.current;
    if (mode === 'list') scroll.current = list.current?.scrollTop || 0;
    const previousDetail = currentDetail.current;
    currentDetail.current = card.seriesId;
    const endPlayback = autoplay ? beginPlayback() : undefined;
    if (autoplay) {
      setPendingPlay(card.id);
    } else {
      setEpisode(0);
      setDetail({ ...card, episodes: [] });
      setMode('details');
      setDetailLoading(true);
    }
    setActionError('');
    let selectedForFallback: HongguoDetail | undefined;
    try {
      const useCardEpisode = historySource || (!fromFeed && accountResume);
      const resumeEpisode = (useCardEpisode ? card.episode : undefined) || progress[card.seriesId]?.episode || 0;
      const offlineEpisode = autoplay ? resumeEpisode : undefined;
      const item = await window.libreTVDesktop!.hongguoBridge('details', { id: card.seriesId, offlineEpisode });
      if (seq !== detailRequest.current) return;
      selectedForFallback = { ...card, ...item, episode: card.episode, cover: item.cover || card.cover,
        description: item.description || card.description, tags: item.tags?.length ? item.tags : card.tags };
      if (autoplay) {
        await launchPlayback(selectedForFallback, 0, fromFeed, historySource);
        if (seq !== detailRequest.current) {
          await window.libreTVDesktop!.hongguoBridge('back', undefined);
          return;
        }
        playerBack.current = 'list';
        setMode('player');
        if (fromFeed) {
          feedSeen.current.add(card.seriesId);
          lastFeedId.current = card.seriesId;
        }
      }
      setDetail(selectedForFallback);
    } catch {
      if (autoplay && seq === detailRequest.current) {
        if (fromFeed) {
          currentDetail.current = previousDetail;
          setEpisode(episode);
        } else if (selectedForFallback) {
          currentDetail.current = selectedForFallback.seriesId;
          setDetail(selectedForFallback);
          setMode('details');
        } else if (mode === 'list') {
          setEpisode(0);
          setDetail({ ...card, episodes: [] });
          setMode('details');
        } else currentDetail.current = previousDetail;
      }
      if (seq === detailRequest.current) setActionError(autoplay
        ? fromFeed ? '暂时无法播放这部短剧，可以换一部或打开详情。' : '暂时无法播放这部短剧，请检查分集后重试。'
        : '暂时无法获取分集，请返回后重试。');
    } finally {
      endPlayback?.();
      if (autoplay) setPendingPlay('');
      if (seq === detailRequest.current) setDetailLoading(false);
    }
  };

  useEffect(() => {
    openLinkedDetail.current = seriesId => {
      detailHistory.current = [];
      feedReturn.current = undefined;
      if (mode === 'player') void window.libreTVDesktop!.hongguoBridge('back', undefined).catch(() => {});
      void openCard({ id: seriesId, seriesId, title: '短剧详情', cover: '', description: '', total: 0 }, false, false);
    };
    resumeHistory.current = async seriesId => {
      if (!isShortDramaSeriesId(seriesId) || opening.current || resumingRequest.current) return;
      resumingRequest.current = true;
      setResuming(true);
      const request = ++detailRequest.current;
      try {
        const { rows, accountId } = await window.libreTVDesktop!.shortDramaHistory();
        if (request !== detailRequest.current) return;
        const card = rows.find(item => item.seriesId === seriesId);
        if (!card) {
          setActionError('找不到这条短剧观看记录。');
          return;
        }
        setTab('history');
        setListSource(undefined);
        setSubmitted('');
        await openCard(card, true, false, accountId ? 'account' : 'local');
      } catch {
        if (request === detailRequest.current) setActionError('暂时无法读取短剧观看记录，请重试。');
      } finally {
        resumingRequest.current = false;
        setResuming(false);
      }
    };
  });

  useEffect(() => {
    if (!ready) return;
    const onResume = (event: Event) => {
      const seriesId = (event as CustomEvent<unknown>).detail;
      if (typeof seriesId !== 'string' || !/^\d{1,30}$/.test(seriesId)) return;
      event.preventDefault();
      void resumeHistory.current?.(seriesId);
    };
    const onDetail = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail;
      if (typeof id === 'string' && isShortDramaSeriesId(id)) openLinkedDetail.current?.(id);
    };
    const url = new URL(location.href);
    const seriesId = url.searchParams.get('resume');
    if (seriesId) {
      url.searchParams.delete('resume');
      window.history.replaceState(null, '', url);
      void resumeHistory.current?.(seriesId);
    } else {
      const linkedId = url.searchParams.get('detail');
      if (isShortDramaSeriesId(linkedId)) openLinkedDetail.current?.(linkedId);
    }
    window.addEventListener(RESUME_SHORT_DRAMA_HISTORY, onResume);
    window.addEventListener(OPEN_SHORT_DRAMA_DETAIL, onDetail);
    return () => {
      window.removeEventListener(RESUME_SHORT_DRAMA_HISTORY, onResume);
      window.removeEventListener(OPEN_SHORT_DRAMA_DETAIL, onDetail);
    };
  }, [ready]);

  const nextFeed = async (filters = feedFilters) => {
    if (opening.current || feedRequest.current !== null) return;
    if (filters.group !== feedFilters.group || filters.playlist !== feedFilters.playlist) {
      setFeedFilters(filters);
      feedSession.current = undefined;
      feedPool.current = [];
    }
    const seq = ++detailRequest.current;
    feedRequest.current = seq;
    setFeedLoading(true);
    setActionError('');
    const pick = (allowWatched: boolean) => feedPool.current.flat().find(card => {
      const saved = progress[card.seriesId];
      return !feedSeen.current.has(card.seriesId) && (allowWatched || !saved?.completed || card.total > saved.total);
    });
    try {
      let card = pick(false);
      if (!card) {
        const { rows, reserve, session } = await window.libreTVDesktop!.hongguoBridge('feed', {
          ...filters, session: feedSession.current, recent: [...feedSeen.current].slice(-80),
        });
        if (seq !== detailRequest.current) return;
        feedSession.current = session;
        feedPool.current = [rows, reserve];
        card = pick(false) || pick(true);
        if (!card) {
          feedSeen.current = new Set(lastFeedId.current ? [lastFeedId.current] : []);
          card = pick(false) || pick(true);
        }
      }
      if (!card) {
        setActionError('暂无更多推荐，可稍后重试。');
        return;
      }
      feedSeen.current.add(card.seriesId);
      if (feedSeen.current.size > 80) feedSeen.current = new Set([...feedSeen.current].slice(-80));
      await openCard(card, true, true);
    } catch {
      if (seq === detailRequest.current) setActionError('红果推荐暂时无法加载，请稍后重试。');
    } finally {
      if (feedRequest.current === seq) {
        feedRequest.current = null;
        setFeedLoading(false);
      }
    }
  };

  const chooseFeedCard = (card: HongguoCard, autoplay: boolean) => {
    if (opening.current) return;
    feedRequest.current = null;
    setFeedLoading(false);
    if (!autoplay) {
      detailHistory.current = [];
      feedReturn.current = mode === 'player' ? detail : undefined;
      if (mode === 'player') void window.libreTVDesktop!.hongguoBridge('back', undefined).catch(() => {});
    }
    void openCard(card, autoplay, true);
  };

  useEffect(() => {
    scrollPlayer.current = (delta: number) => {
      if (!feed || !window.matchMedia('(min-width: 760px)').matches) {
        playerScroll.current?.scrollBy(0, delta);
        return;
      }
      const wheel = feedWheel.current;
      const now = performance.now();
      if (now - wheel.at > 230) { wheel.delta = 0; wheel.switched = false; }
      wheel.at = now;
      if (wheel.switched || opening.current || feedRequest.current !== null) return;
      wheel.delta = Math.max(0, wheel.delta + delta);
      if (wheel.delta >= 120) {
        wheel.switched = true;
        void nextFeed();
      }
    };
  });

  const play = async (index = 0) => {
    if (!detail || opening.current) return;
    const seq = ++detailRequest.current;
    const endPlayback = beginPlayback();
    setActionError('');
    try {
      await launchPlayback(detail, index, !fromFollowing && tab === 'feed');
      if (seq !== detailRequest.current) {
        await window.libreTVDesktop!.hongguoBridge('back', undefined);
        return;
      }
      if (mode !== 'player') playerBack.current = 'details';
      setMode('player');
    } catch {
      if (seq === detailRequest.current) setActionError('未能打开播放，请重试。');
    } finally { endPlayback(); }
  };

  const closeDetails = (restore = true) => {
    const request = ++detailRequest.current;
    detailHistory.current = [];
    setActionError('');
    setTopic(undefined);
    if (!tabVisible(tab, prefs)) setTab('discover');
    setMode('list');
    const url = new URL(location.href);
    if (url.searchParams.has('detail')) {
      url.searchParams.delete('detail');
      window.history.replaceState(null, '', url);
    }
    const previous = feedReturn.current;
    feedReturn.current = undefined;
    if (fromFollowing) {
      if (restore) following.finish();
      return;
    }
    if (tab === 'feed' && previous) {
      void (async () => {
        await opening.current;
        if (request === detailRequest.current) await openCard(previous, true, true);
      })();
    }
  };

  const back = () => {
    if (opening.current) return;
    if (mode === 'details') {
      const previous = detailHistory.current.pop();
      if (previous) void openCard(previous, false);
      else closeDetails();
      return;
    }
    void window.libreTVDesktop?.hongguoBridge('back', undefined).catch(() => {});
    if (fromFollowing) { closeDetails(); return; }
    detailRequest.current++;
    setActionError('');
    if (playerBack.current === 'list' && !tabVisible(tab, prefs)) setTab('discover');
    setMode(playerBack.current);
  };

  const openRelatedDetail = (card: HongguoCard) => {
    if (!detail || opening.current) return;
    detailHistory.current.push(detail);
    void openCard(card, false);
  };

  const toggleWatched = async (item: HongguoDetail) => {
    if (savingWatched) return;
    setSavingWatched(true);
    setActionError('');
    try {
      const completion = await window.libreTVDesktop!.hongguoBridge('set-watched', {
        id: item.seriesId, watched: !item.completion?.markedWatched,
      });
      setDetail(current => current?.seriesId === item.seriesId ? { ...current, completion } : current);
      if (completion.markedWatched) recordFriendsCompletion(friendWork({ ...item, kind: 'short' }));
    } catch {
      if (currentDetail.current === item.seriesId) setActionError('暂时无法保存观看状态，请重试。');
    } finally {
      setSavingWatched(false);
    }
  };

  const favoriteCard = (card: HongguoCard) => ({
    series_id: card.seriesId, series_title: card.title, cover: card.cover,
    description: card.description, episode_count: card.total,
  });
  const favorite = async (card: HongguoCard) => {
    try {
      setFavorites(await window.libreTVDesktop!.hongguoBridge('favorite', { card: favoriteCard(card) }));
    } catch { setActionError('暂时无法保存本机收藏。'); }
  };
  const defaultFavorite = async (card: HongguoCard) => {
    if (savingAccountFavorite) return;
    setSavingAccountFavorite(true);
    setActionError('');
    try { await window.libreTVDesktop!.hongguoBridge('favorite-default', { card: favoriteCard(card) }); }
    catch { setActionError('收藏暂时无法保存，请刷新后重试。'); }
    finally { setSavingAccountFavorite(false); }
  };
  const accountFavorite = async (card: HongguoCard, enabled: boolean) => {
    if (savingAccountFavorite) return;
    setSavingAccountFavorite(true);
    setActionError('');
    try { await window.libreTVDesktop!.hongguoBridge('account-favorite', { id: card.seriesId, enabled }); }
    catch { setActionError('红果账号收藏尚未确认，请刷新后重试。'); }
    finally { setSavingAccountFavorite(false); }
  };
  const importFavorites = async () => {
    if (importingFavorites) return;
    setImportingFavorites(true);
    setImportSummary('');
    setActionError('');
    try {
      const { added, already, pending } = await window.libreTVDesktop!.hongguoBridge('import-favorites', undefined);
      setImportSummary([`已导入 ${added} 部`, already ? `账号已有 ${already} 部` : '', pending ? `${pending} 部待确认，可重新导入` : ''].filter(Boolean).join(' · '));
    } catch { setActionError('暂时无法导入收藏，请确认已登录后重试。'); }
    finally { setImportingFavorites(false); }
  };

  const submitSearch = (query: string) => {
    if (!query && !submitted) return;
    if (fromFollowing) following.discard();
    if (!submitted) {
      searchReturn.current = {
        tab,
        feedCard: feed && mode === 'player' ? detail : undefined,
      };
    }
    const previous = searchReturn.current;
    const request = ++detailRequest.current;
    if (!query) searchReturn.current = undefined;
    setTab(!query && previous && tabVisible(previous.tab, prefs) ? previous.tab : 'discover');
    setMode('list');
    feedRequest.current = null;
    feedReturn.current = undefined;
    setFeedLoading(false);
    setActionError('');
    setTopic(undefined);
    if (mode === 'player') void window.libreTVDesktop?.hongguoBridge('back', undefined).catch(() => {});
    setSubmitted(query);
    resetScroll();
    if (!query && previous?.feedCard) {
      const card = previous.feedCard;
      void (async () => {
        await opening.current;
        if (request === detailRequest.current) await openCard(card, true, true);
      })();
    }
  };
  const useLocal = tab === 'favorites' && !accountCollection;
  const isRanking = tab === 'discover' && !submitted;
  const loadingList = busy || (tab === 'discover' && fetchedKey !== currentListKey && !listError);
  const requiresAccount = tab === 'reservations' || accountCollection || accountResume;
  const currentResult = fetchedKey === currentListKey && (!requiresAccount || account) ? result : { rows: [] };
  const rows = useLocal ? favorites : currentResult.rows;
  const historyCountConflicts = accountResume && account ? rows.filter(card => {
    const localProgress = progress[card.seriesId];
    return localProgress?.completed && card.total > localProgress.total;
  }) : [];
  const verifiedHistoryTotals = useQueries({
    queries: historyCountConflicts.map(card => ({
      queryKey: ['short-drama-history-episode-total', card.seriesId, card.total, refresh],
      queryFn: () => window.libreTVDesktop!.hongguoBridge('history-episode-total', { id: card.seriesId }),
      staleTime: 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    })),
    combine: results => Object.fromEntries(results.flatMap((entry, index) =>
      entry.data ? [[historyCountConflicts[index].seriesId, entry.data]] : [])),
  });
  const canRefresh = tab !== 'discover' && !useLocal && (!requiresAccount || account);
  const emptyMessage = requiresAccount && !account ? '登录红果账号后查看。'
    : tab === 'reservations' ? online ? '暂无已上线的预约。' : '暂无待上线的预约。'
    : tab === 'favorites' ? '暂无收藏。' : tab === 'history' ? '暂无观看记录。' : isRanking ? '这个榜单暂无短剧。' : '没有找到短剧。';
  const saved = !!detail && (account ? accountFavorites : favorites).some(row => row.id === detail.id);
  const canResume = !!detail && (accountResume ? !!detail.episode : !!progress[detail.seriesId]?.episode);
  const shareDetail = detail && friendWork({ ...detail, kind: 'short' });
  const shareStatus = detail?.completion?.markedWatched || progress[detail?.seriesId || '']?.completed ? 'watched'
    : canResume ? 'watching' : saved ? 'following' : 'shared';
  const report = (message: string) => () => setActionError(message);
  const updatePlaylist = (change: { enabled?: boolean; add?: HongguoCard; remove?: string }) => {
    void window.libreTVDesktop!.hongguoBridge('playlist', change).then(setPlaylist).catch(report('暂时无法更新连播列表。'));
  };
  const toggleQueue = (card: HongguoCard) => {
    updatePlaylist(playlist.rows.some(row => row.seriesId === card.seriesId) ? { remove: card.seriesId } : { add: card });
  };
  const dialogAction = async (action: () => Promise<unknown>) => {
    if (dialogBusy) return;
    setDialogBusy(true);
    setDialogError('');
    try { await action(); }
    catch { setDialogError('操作未完成，请重试。'); }
    finally { setDialogBusy(false); }
  };
  const showDialog = (next: 'account' | 'playback') => {
    setDialog(next);
    setDialogError('');
    if (next === 'playback') void dialogAction(async () => {
      setPrefs(await window.libreTVDesktop!.hongguoBridge('playback-prefs', {}));
    });
  };
  const updatePrefs = (patch: Partial<HongguoPlaybackPrefs>) => void dialogAction(async () => {
    const saved = await window.libreTVDesktop!.hongguoBridge('playback-prefs', patch);
    setPrefs(saved);
    if (mode === 'list' && !tabVisible(tab, saved) && tabVisible(tab, prefs)) changeTab('discover');
  });
  const showActor = (member: DramaCredit) => {
    if (detailId) setActor({ id: detailId, member });
  };
  const showTopic = (label: string, trigger: HTMLButtonElement) => {
    if (!detailId) return;
    topicTrigger.current = trigger;
    setTopic({ id: detailId, label });
  };
  const closeTopic = () => {
    const trigger = topicTrigger.current;
    topicTrigger.current = null;
    setTopic(undefined);
    requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  };

  const playerPending = feedLoading ? 'feed-loading' : pendingPlay;
  const officialRecommendations = publicInfo?.official;
  const playerDetails = mode === 'player' && detail && <PlayerDetails key={detail.seriesId} detail={detail} info={currentRelated?.info}
    relatedLoading={!!relatedId && !currentRelated}
    metadata={publicInfo} metadataLoaded={!!currentMetadata} progress={progress} onTopic={showTopic} onActor={showActor} feed={feed} episode={episode}
    pending={playerPending} playlist={playlist} onQueue={toggleQueue} onEnabled={enabled => updatePlaylist({ enabled })}
    onPlay={card => feed ? chooseFeedCard(card, true) : void openCard(card, true)}
    onDetails={feed ? card => chooseFeedCard(card, false) : undefined} />;

  return (
    <div className="short-drama-page">
      <div>
        <Header showSearch={ready} initialQuery={submitted} onSearch={submitSearch} />
      </div>
      <main className="short-drama-main" aria-label="红果短剧">
        {(!ready || error) && <div className="short-drama-page-status">
          {error ? <p role="alert">{error}</p> : <p role="status">正在打开短剧…</p>}
          {error && fromFollowing && <button type="button" className="btn-ghost" onClick={following.finish}>返回我的</button>}
          {error && window.libreTVDesktop?.hongguoOpen && <button type="button" className="btn-ghost" onClick={() => { setError(''); setAttempt(value => value + 1); }}>重试</button>}
        </div>}
        {resuming && <div className="short-drama-page-status" role="status">正在准备播放…</div>}
        {ready && !resuming && <>
          <div className="short-drama-toolbar">
            <nav className="content-tabs" aria-label="短剧分类">
              {tabs.filter(([key]) => tabVisible(key, prefs)).map(([key, label]) => <button key={key} type="button" aria-current={!submitted && tab === key ? 'page' : undefined} onClick={() => changeTab(key)}>{label}</button>)}
            </nav>
            <div className="short-drama-local-actions">
              <button type="button" className="short-drama-account-button" aria-label={account ? `红果账号 · ${account.nickname}` : '红果账号'}
                aria-haspopup="dialog" title={account?.nickname || '红果账号'} onClick={() => showDialog('account')}>
                <Icon name="account" className="w-4 h-4" /><span>{account?.nickname || '红果账号'}</span>
              </button>
              <button type="button" className="short-drama-settings-button" aria-haspopup="dialog" aria-label="短剧播放设置"
                title="短剧播放设置" onClick={() => showDialog('playback')}><Icon name="gear" className="w-[18px] h-[18px]" /></button>
            </div>
          </div>
          {mode === 'player' && !feed && <div className="short-drama-context-bar">
            <button type="button" className="short-drama-context-action" onClick={back}><Icon name="chevronLeft" className="w-4 h-4" />返回</button>
            <strong title={detail?.title}>{detail?.title}</strong>
            <EpisodePosition detail={detail} episode={episode} />
          </div>}
          {dialog && <ShortDramaDialog title={dialog === 'account' ? '红果账号设置' : '短剧播放设置'} close={() => setDialog(undefined)}>
            {dialogError && <p className="short-drama-dialog-error" role="alert">{dialogError}</p>}
            {dialog === 'account' && <>
              <p>{account ? `已登录 · ${account.nickname}` : '登录后可查看红果账号的收藏、预约和观看记录。'}</p>
              {account && <button type="button" className="btn btn-primary" disabled={dialogBusy} onClick={() => void dialogAction(async () => {
                await window.libreTVDesktop!.hongguoBridge('logout', undefined);
              })}>退出登录</button>}
              {!account && <HongguoQrLogin />}
              {account && <button type="button" className="btn btn-ghost" disabled={dialogBusy} onClick={() => void dialogAction(async () => {
                await window.libreTVDesktop!.hongguoBridge('history', { account: true, force: true });
                setRefresh(value => value + 1);
              })}>刷新账号观看记录</button>}
            </>}
            {dialog === 'playback' && <>
              {prefs ? <>
                <label className="short-drama-setting">
                  <span><strong>预缓存后续两集</strong><small>全局默认。可在播放器内为当前短剧单独开启或关闭。</small></span>
                  <input type="checkbox" checked={prefs.cache_next_episode} disabled={dialogBusy} onChange={event => updatePrefs({ cache_next_episode: event.currentTarget.checked })} />
                </label>
                <label className="short-drama-setting">
                  <span><strong>自动清理播放缓存</strong><small>播完清理本集，退出播放或换剧时一并清理后续两集的预缓存。保留离线下载。</small></span>
                  <input type="checkbox" checked={prefs.auto_delete_watched} disabled={dialogBusy} onChange={event => updatePrefs({ auto_delete_watched: event.currentTarget.checked })} />
                </label>
                <label className="short-drama-setting">
                  <span><strong>解码设置</strong><small>优先使用所选编码，片源不支持时自动选择可用编码。</small></span>
                  <select className="input" value={prefs.playback_codec} disabled={dialogBusy} onChange={event => {
                    updatePrefs({ playback_codec: event.currentTarget.value === 'h264' ? 'h264' : 'h265' });
                  }}>
                    <option value="h265">H.265</option>
                    <option value="h264">H.264</option>
                  </select>
                </label>
                <label className="short-drama-setting">
                  <span><strong>画中画模式</strong><small>下次打开小窗时生效。</small></span>
                  <select className="input" value={prefs.picture_in_picture_mode} disabled={dialogBusy} onChange={event => {
                    updatePrefs({ picture_in_picture_mode: event.currentTarget.value === 'native' ? 'native' : 'custom' });
                  }}>
                    <option value="custom">YYTV 小窗</option>
                    <option value="native">系统画中画</option>
                  </select>
                </label>
                <label className="short-drama-setting">
                  <span><strong>显示「预约」入口</strong></span>
                  <input type="checkbox" checked={prefs.show_reservations_tab} disabled={dialogBusy} onChange={event => updatePrefs({ show_reservations_tab: event.currentTarget.checked })} />
                </label>
                <label className="short-drama-setting">
                  <span><strong>显示「观看记录」入口</strong></span>
                  <input type="checkbox" checked={prefs.show_history_tab} disabled={dialogBusy} onChange={event => updatePrefs({ show_history_tab: event.currentTarget.checked })} />
                </label>
              </> : <p role="status">{dialogBusy ? '正在读取播放设置…' : '播放设置暂不可用。'}</p>}
            </>}
          </ShortDramaDialog>}
          {actor && actor.id === detailId && <ActorWorks id={actor.id} member={actor.member}
            close={() => setActor(undefined)} select={card => {
              setActor(undefined);
              if (card.seriesId === detailId) return;
              if (mode === 'details') openRelatedDetail(card);
              else if (feed) chooseFeedCard(card, false);
              else {
                void window.libreTVDesktop!.hongguoBridge('back', undefined).catch(() => {});
                void openCard(card, false);
              }
            }} />}
          {topic && topic.id === detailId && <ShortDramaTopicDialog key={topic.label} seriesId={topic.id} label={topic.label} progress={progress}
            close={closeTopic} onPlay={card => { setTopic(undefined); void openCard(card, true); }} />}
          {actionError && mode !== 'details' && <p className="short-drama-message" role="alert">{actionError}
            {fromFollowing && mode === 'list' && <button type="button" className="btn-ghost" onClick={following.finish}>返回我的</button>}
          </p>}
          <div className="short-drama-scroll" ref={list} hidden={mode === 'player' || showFeedLayout}>
            <div className={isRanking ? 'sr-only' : 'short-drama-list-title'}>
              <h1>{submitted ? `搜索「${submitted}」` : tabs.find(([key]) => key === tab)?.[1]}</h1>
              {tab !== 'history' && canRefresh && <button type="button" className="btn-ghost" onClick={() => setRefresh(value => value + 1)}>刷新</button>}
              {useLocal && account && <button type="button" className="btn-ghost" disabled={importingFavorites}
                onClick={() => void importFavorites()}>{importingFavorites ? '正在导入…' : '导入到账号收藏'}</button>}
            </div>
            {isRanking && <div className="short-drama-ranking-filters">
              <div role="group" aria-label="短剧类型" className="short-drama-filters short-drama-ranking-types">
                {hongguoRankGroups.map(group => <button type="button" key={group.id} aria-pressed={rankGroup.id === group.id}
                  onClick={() => selectRanking({ group })}>{group.label}</button>)}
              </div>
              <div role="group" aria-label="榜单类型" className="short-drama-filters short-drama-ranking-boards">
                {rankGroup.boards.map(board => <button type="button" key={board} aria-pressed={rankBoard === board}
                  onClick={() => selectRanking({ board })}>{hongguoRankLabels[board]}</button>)}
              </div>
            </div>}
            {tab !== 'discover' && <div className="short-drama-filters short-drama-list-filters" role="group" aria-label={tab === 'reservations' ? '预约状态' : '记录来源'}>
              {(tab === 'history' || tab === 'favorites') && (account ? ['account', 'local'] as const : ['local', 'account'] as const).map(source => {
                if (source === 'local' && tab === 'favorites' && !favorites.length) return null;
                const fromAccount = source === 'account';
                const selected = fromAccount === (tab === 'history' ? accountResume : accountCollection);
                const label = `${fromAccount ? '账号' : '本机'}${tab === 'history' ? '记录' : '收藏'}`;
                return <button key={source} type="button" aria-pressed={selected} onClick={() => setListSource(source)}>{label}</button>;
              })}
              {tab === 'reservations' && <>
                <button type="button" aria-pressed={!online} onClick={() => setOnline(false)}>待上线</button>
                <button type="button" aria-pressed={online} onClick={() => setOnline(true)}>已上线</button>
              </>}
              {tab === 'history' && canRefresh && <button type="button" className="btn-ghost short-drama-history-refresh"
                disabled={busy} onClick={() => setRefresh(value => value + 1)}>刷新</button>}
            </div>}
            {tab === 'favorites' && importSummary && <p role="status" className="short-drama-subtle">{importSummary}</p>}
            {(listError || currentResult.error) && <div className="short-drama-message" role="alert">{listError || currentResult.error}{tab === 'discover' &&
              <button type="button" className="btn-ghost" onClick={() => setRefresh(value => value + 1)}>{isRanking ? '重试榜单' : '重试搜索'}</button>}</div>}
            {tab === 'reservations' && currentResult.at && (rows.length >= 20 || currentResult.error) ? <p className="short-drama-subtle">显示最近返回的预约 · {new Date(currentResult.at).toLocaleString('zh-CN')}</p> : null}
            {rows.length ? <div className="short-drama-cards" data-tab={tab}>
              {rows.map(card => {
                const playable = card.seriesId && !(tab === 'reservations' && !online);
                const localProgress = progress[card.seriesId];
                const verifiedTotal = verifiedHistoryTotals[card.seriesId];
                const displayCard = verifiedTotal && (card.episode ?? 0) <= verifiedTotal ? { ...card, total: verifiedTotal } : card;
                const badgeProgress = !accountResume || localProgress?.completed && localProgress.total >= displayCard.total ? localProgress : undefined;
                const badge = playable ? hongguoProgressBadge(displayCard, badgeProgress) : '';
                const date = tab === 'reservations' || card.upcoming ? hongguoReservationDate(card, tab === 'reservations' && online) : undefined;
                const note = card.heat || (tab === 'reservations' && !online ? !date && card.expected : cardNote(displayCard));
                return <article key={card.id} className={highlight === card.seriesId && highlight ? 'short-drama-highlight' : undefined}>
                {playable
                  ? <button type="button" className="short-drama-poster" aria-label={card.title}
                      aria-describedby={badge ? `short-drama-progress-${card.id}` : undefined} aria-busy={pendingPlay === card.id}
                      disabled={!!pendingPlay} onClick={() => void openCard(card, true)}>
                      {cover(card)}
                      {pendingPlay !== card.id && <HongguoReservationDate date={date} online={online} />}
                      {badge && <span id={`short-drama-progress-${card.id}`} className={`short-drama-progress${badge === '已看完' ? ' is-completed' : ''}`}>{badge}</span>}
                      {pendingPlay === card.id && <span className="short-drama-preparing" role="status">正在准备播放…</span>}
                    </button>
                  : card.upcoming ? <button type="button" className="short-drama-poster" aria-label={`查看${card.title}预约详情`}
                      onClick={() => void openCard(card, false)}>{cover(card)}<HongguoReservationDate date={date} online={false} /></button>
                    : <div className="short-drama-poster">{cover(card)}<HongguoReservationDate date={date} online={online} /></div>}
                <DramaShare card={card} />
                <div className="short-drama-card-copy">
                  <div className="short-drama-card-title">{card.rank && <span className="short-drama-card-rank" aria-label={`第 ${card.rank} 名`}>{card.rank}</span>}
                    <strong title={card.title}>{card.title}</strong></div>
                  {note && <small>{note}</small>}
                  {currentResult.newIds?.includes(card.id) && <small className="short-drama-new">预约已上线</small>}
                </div>
                {tab === 'reservations' && !online && <div className="short-drama-card-actions">
                  <CancelReservation key={card.itemId} card={card} className="poster-action-button" />
                </div>}
                {playable && <div className="short-drama-card-actions">
                  <PosterDetailsButton title={card.title} disabled={!!pendingPlay} onClick={() => void openCard(card, false)} />
                  {useLocal && <button type="button" className="poster-action-button short-drama-remove" aria-label={`取消收藏 ${card.title}`} title="取消收藏" onClick={() => void favorite(card)}><Icon name="bookmark" className="w-4 h-4" /></button>}
                  {accountCollection && <button type="button" disabled={savingAccountFavorite} className="poster-action-button short-drama-remove"
                    aria-label={`取消账号收藏 ${card.title}`} title="取消账号收藏" onClick={() => void accountFavorite(card, false)}><Icon name="bookmark" className="w-4 h-4" /></button>}
                </div>}
              </article>;
              })}
            </div> : !loadingList && !listError && !currentResult.error && <div className="short-drama-empty">
              <p>{emptyMessage}</p>
              {tab === 'reservations' && !account && <button type="button" className="btn btn-primary mt-3" onClick={() => setDialog('account')}>登录红果账号</button>}
            </div>}
            {loadingList && <p role="status" className="short-drama-subtle">{isRanking ? '正在读取榜单…' : '正在读取…'}</p>}
            <div ref={sentinel} aria-hidden="true" />
          </div>
          {mode === 'details' && detail && <ShortDramaDialog title="短剧详情" className="short-drama-detail-dialog" close={() => closeDetails()}>
            {detailHistory.current.length > 0 && <button type="button" className="short-drama-context-action short-drama-detail-back" onClick={back}>
              <Icon name="chevronLeft" className="w-4 h-4" />返回上一部
            </button>}
            <div className="short-drama-detail" key={detail.id}>
              <div className="short-drama-detail-main">
                <div className="short-drama-detail-cover short-drama-poster">
                  {cover(detail)}<CompletedCoverBadge card={detail} progress={detail.completion?.markedWatched
                    ? { completed: true, total: detail.completion.total, episode: 0 } : progress[detail.seriesId]} />
                </div>
                <div className="short-drama-detail-copy">
                  <h1 ref={detailHeading} tabIndex={-1}>{detail.title}</h1>
                  {episodeStatus && <p className="short-drama-subtle">{episodeStatus}</p>}
                  {detail.upcoming ? <p className="short-drama-subtle">{['待上线', reservationDate && !reservationDate.dateTime ? reservationDate.label : detail.expected, ...(detail.tags || [])].filter(Boolean).join(' · ')}</p>
                    : <DramaTopicTags tags={publicInfo?.tags.length ? publicInfo.tags : detail.tags} onSelect={showTopic} />}
                  {(publicInfo?.description || detail.description) && <p className="short-drama-synopsis">{publicInfo?.description || detail.description}</p>}
                  <DramaOriginalNovel drama={detail} known={publicInfo?.originalNovel || currentRelated?.info?.originalNovel} ready={!!currentMetadata && !detailLoading} />
                  {!detail.upcoming && <DramaFacts key={detail.seriesId} seriesId={detail.seriesId} onActor={showActor} info={publicInfo || currentRelated?.info} rankHeat={detail.heat} />}
                  {!detail.upcoming && <div className="short-drama-detail-actions">
                    <div className="short-drama-action-row">
                      <button type="button" className="btn btn-primary" disabled={!detail.episodes.some(item => !item.locked)} onClick={() => void play()}><Icon name="play" className="w-4 h-4" />{canResume ? '继续观看' : '立即播放'}</button>
                      <button type="button" className="btn btn-ghost short-drama-watched-toggle"
                        aria-pressed={detail.completion?.markedWatched === true} disabled={detailLoading || !detail.episodes.length || savingWatched}
                        title={detail.completion?.markedWatched ? '取消手动标记' : undefined} onClick={() => void toggleWatched(detail)}>
                        <Icon name="check" className="w-4 h-4" />{detail.completion?.markedWatched ? '已看完' : '标记已看完'}
                      </button>
                      {publicInfo?.completionStatus === 'ongoing' && <SerialFollowButton seriesId={detail.seriesId} />}
                      <FriendShareButton beforeOpen={() => closeDetails(false)} draft={shareDetail && shareStatus ? { work: shareDetail, status: shareStatus } : undefined} />
                    </div>
                    <div className="short-drama-action-row">
                      <button type="button" className="btn btn-ghost" aria-pressed={saved} disabled={savingAccountFavorite}
                        onClick={() => void defaultFavorite(detail)}><Icon name="bookmark" className="w-4 h-4" />{saved ? '已收藏' : '收藏'}</button>
                      <button type="button" className="btn btn-ghost" onClick={() => toggleQueue(detail)}>{playlist.rows.some(row => row.seriesId === detail.seriesId) ? '移出连播列表' : '加入连播列表'}</button>
                    </div>
                  </div>}
                </div>
                {!detail.upcoming && <div className="short-drama-detail-episodes">
                  {!!detail.episodes.length && <><h2>选集</h2><EpisodeButtons detail={detail} episode={episode} play={play} /></>}
                  {detailLoading && <p className="short-drama-subtle" role="status">正在读取分集…</p>}
                  {actionError && <p className="short-drama-dialog-error" role="alert">{actionError}</p>}
                  {!detailLoading && !detail.episodes.length && !actionError && <p className="short-drama-subtle">暂时没有可用分集。</p>}
                </div>}
              </div>
              {!detail.upcoming && relatedId && <aside className="short-drama-detail-aside" aria-label="关联短剧">
                {!currentRelated && <p className="short-drama-subtle short-drama-related-status" role="status">正在查找其他季度和版本…</p>}
                {currentRelated && !currentRelated.info && <p className="short-drama-subtle short-drama-related-status">暂时无法加载其他季度和版本。</p>}
                <DetailSeasons key={relatedId} seriesId={relatedId} rows={otherSeasons} progress={progress} onSelect={openRelatedDetail} />
                {!!otherVersions.length && <DramaStrip title="同名其他版本" id="short-drama-detail-versions" rows={otherVersions} progress={progress} onSelect={openRelatedDetail} />}
              </aside>}
            </div>
          </ShortDramaDialog>}
        </>}
        <div ref={playerScroll} className={`short-drama-player-layout${showFeedLayout ? ' short-drama-feed' : ''}`}
          hidden={resuming || (!showFeedLayout && mode !== 'player')}>
          <div className="short-drama-playback-column">
            {feed && <div className="short-drama-feed-controls">
              <div className="short-drama-feed-picker">
                <div className="short-drama-filters" role="group" aria-label="推荐类型">
                  {hongguoRankGroups.map(({ id, label }) => <button key={id} type="button"
                    disabled={feedLoading || !!pendingPlay} aria-pressed={feedFilters.group === id}
                    onClick={() => void nextFeed({ ...feedFilters, group: id })}>{label}</button>)}
                </div>
                <div className="short-drama-filters" role="group" aria-label="播放单">
                  {([['recommend','推荐'],['hot','热榜'],['new','新剧']] as const).map(([key, label]) =>
                    <button key={key} type="button" disabled={feedLoading || !!pendingPlay} aria-pressed={feedFilters.playlist === key}
                      onClick={() => void nextFeed({ ...feedFilters, playlist: key })}>{label}</button>)}
                </div>
              </div>
              <button type="button" className="short-drama-context-action short-drama-feed-next" disabled={feedLoading || !!pendingPlay}
                title="也可在播放器内向下滚动" onClick={() => void nextFeed()}><Icon name="refresh" className="w-4 h-4" />
                {feedLoading || pendingPlay ? '正在换剧…' : '换一部'}</button>
            </div>}
            <section ref={panel} className="short-drama-native" aria-label="红果原生播放器"
              data-show-playback-info={feed && mode === 'player' ? '' : undefined} hidden={mode !== 'player'} />
            {showFeedLayout && mode !== 'player' && <div className="short-drama-feed-start">
              <p role="status">{pendingPlay ? '正在准备播放…' : feedLoading ? '正在加载推荐…' : '点击「换一部」或从右侧选剧。'}</p>
            </div>}
            {playerDetails}
          </div>
          {tab === 'feed' && <aside className="short-drama-feed-sidebar" aria-label="推荐与筛选" hidden={!showFeedLayout}>
            <FeedCatalog progress={progress} playing={playerId} switching={!!pendingPlay} onSelect={chooseFeedCard} />
            {feed && playerId && <DramaStrip title="红果官网推荐" id="short-drama-recommendations" rows={officialRecommendations || []}
              status={!currentMetadata ? '正在加载红果官网推荐…' : officialRecommendations?.length ? undefined
                : officialRecommendations ? '红果官网暂无相关短剧。' : '红果官网推荐暂时无法加载。'}
              pending={playerPending} progress={progress} onSelect={card => chooseFeedCard(card, true)}
              onDetails={card => chooseFeedCard(card, false)} />}
          </aside>}
        </div>
      </main>
    </div>
  );
}

function FeedCatalog({ progress, playing, switching, onSelect }: {
  progress: HongguoProgressIndex; playing?: string; switching: boolean; onSelect: (card: HongguoCard, autoplay: boolean) => void;
}) {
  const request = useRef(0);
  const selection = useRef<{ group: HongguoRankGroup; genre: string }>({ group: 'all', genre: '' });
  const [catalog, setCatalog] = useState<{
    group: HongguoRankGroup; genre: string; genres: HongguoCatalogGenre[]; page: number;
    rows: HongguoCard[]; hasMore?: boolean; status: 'loading' | 'ready' | 'error';
  }>({ group: 'all', genre: '', genres: [], page: 1, rows: [], status: 'loading' });
  const load = useCallback(async (group: HongguoRankGroup, genre = '', page = 1) => {
    const revision = ++request.current;
    selection.current = { group, genre };
    setCatalog(current => ({
      group, genre, page, genres: current.group === group ? current.genres : [],
      rows: page > 1 ? current.rows : [], status: 'loading',
    }));
    try {
      const desktop = window.libreTVDesktop!;
      const result = group === 'all'
        ? { ...await desktop.hongguoBridge('discover', { group, board: 'hot', page }), genres: [] }
        : await desktop.hongguoBridge('catalog', { group, genre, page });
      if (revision !== request.current) return;
      setCatalog(current => {
        const unique = new Map(current.rows.map(row => [row.id, row]));
        for (const row of result.rows) if (row.seriesId && !row.upcoming && !unique.has(row.id)) unique.set(row.id, row);
        return { ...current, rows: [...unique.values()],
          genres: !genre && page === 1 ? result.genres : current.genres,
          hasMore: result.hasMore && unique.size > current.rows.length, status: 'ready' };
      });
    } catch {
      if (revision === request.current) setCatalog(current => ({ ...current, status: 'error' }));
    }
  }, []);
  useEffect(() => {
    void load('all');
  }, [load]);
  const select = (group: HongguoRankGroup, genre = '') => {
    if (group === selection.current.group && genre === selection.current.genre) return;
    void load(group, genre);
  };
  return <section className="short-drama-feed-catalog" aria-labelledby="short-drama-feed-filter-title">
    <h2 id="short-drama-feed-filter-title">筛选找剧</h2>
    <div className="short-drama-filters" role="group" aria-label="短剧类型">
      {hongguoRankGroups.map(({ id, label }) => <button type="button" key={id}
        aria-pressed={id === catalog.group} onClick={() => select(id)}>{label}</button>)}
    </div>
    {!!catalog.genres.length && <div className="short-drama-filters short-drama-feed-genres" role="group" aria-label="短剧题材">
      <button type="button" aria-pressed={!catalog.genre} onClick={() => select(catalog.group)}>全部题材</button>
      {catalog.genres.map(({ slug, label }) => <button type="button" key={slug} aria-pressed={slug === catalog.genre}
        onClick={() => select(catalog.group, slug)}>{label}</button>)}
    </div>}
    {!!catalog.rows.length && <ul className="short-drama-cards short-drama-feed-results" aria-label="筛选结果">
      {catalog.rows.map(card => <FeedCatalogCard key={card.id} card={card} progress={progress[card.seriesId]}
        playing={playing === card.seriesId} switching={switching} onSelect={onSelect} />)}
    </ul>}
    {catalog.status === 'loading' && <p className="short-drama-subtle" role="status">正在加载短剧…</p>}
    {catalog.status === 'ready' && !catalog.rows.length && <p className="short-drama-subtle" role="status">这个分类暂无短剧。</p>}
    {catalog.status === 'error' && <div className="short-drama-feed-catalog-status">
      <p className="short-drama-subtle" role="alert">分类加载失败。</p>
      <button type="button" className="btn-ghost" onClick={() => void load(catalog.group, catalog.genre, catalog.page)}>重试</button>
    </div>}
    {catalog.hasMore && <button type="button" className="btn-ghost short-drama-feed-more"
      onClick={() => void load(catalog.group, catalog.genre, catalog.page + 1)}>加载更多</button>}
  </section>;
}

function FeedCatalogCard({ card, progress, playing, switching, onSelect }: {
  card: HongguoCard; progress?: HongguoProgressIndex[string]; playing: boolean; switching: boolean;
  onSelect: (card: HongguoCard, autoplay: boolean) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [metadata, setMetadata] = useState<Pick<HongguoMetadata, 'description' | 'episodeLabel'> | null>();
  const requested = useRef(false);
  const needsMetadata = !card.description || !cardNote(card);
  const inspecting = hovered || focused;
  useEffect(() => {
    if (!inspecting || !needsMetadata || requested.current) return;
    const timer = window.setTimeout(() => {
      requested.current = true;
      void window.libreTVDesktop!.hongguoBridge('metadata', { id: card.seriesId }).then(setMetadata).catch(() => setMetadata(null));
    }, 280);
    return () => window.clearTimeout(timer);
  }, [card.seriesId, inspecting, needsMetadata]);
  const description = card.description || metadata?.description;
  const episodes = cardNote(card) || metadata?.episodeLabel;
  const badge = playing ? '正在播放' : hongguoProgressBadge(card, progress);
  return <li data-preview={inspecting ? '' : undefined}
    onPointerEnter={event => { if (event.pointerType !== 'touch') setHovered(true); }} onPointerLeave={() => setHovered(false)}
    onFocus={event => setFocused(event.target.matches(':focus-visible'))}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
    <div className="short-drama-feed-card-cover">
      <button type="button" className="short-drama-poster" aria-label={`播放 ${card.title}`}
        aria-current={playing ? 'true' : undefined} disabled={switching || playing} onClick={() => onSelect(card, true)}>
        {cover(card)}
        {badge && <span className={`short-drama-progress${!playing && badge === '已看完' ? ' is-completed' : ''}`}>{badge}</span>}
      </button>
      <DramaShare card={card} />
      <div className="short-drama-feed-card-preview">
        {episodes && <strong>{episodes}</strong>}
        <p>{description || (needsMetadata && metadata === undefined ? '正在加载简介…' : '暂无简介')}</p>
      </div>
    </div>
    <div className="short-drama-card-copy">
      <button type="button" className="short-drama-title-link" title={card.title} disabled={switching}
        onClick={() => onSelect(card, false)}><strong>{card.title}</strong></button>
    </div>
  </li>;
}

function DramaTopicTags({ tags, onSelect }: { tags?: string[]; onSelect: (tag: string, trigger: HTMLButtonElement) => void }) {
  if (!tags?.length) return null;
  return <ul className="short-drama-topic-tags" aria-label="分类标签">
    {tags.map(tag => <li key={tag}><button type="button" aria-haspopup="dialog" onClick={event => onSelect(tag, event.currentTarget)}>{tag}</button></li>)}
  </ul>;
}

function ShortDramaTopicDialog({ seriesId, label, progress, close, onPlay }: {
  seriesId: string; label: string; progress: HongguoProgressIndex; close: () => void; onPlay: (card: HongguoCard) => void;
}) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<HongguoList>({ rows: [] });
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    void window.libreTVDesktop!.hongguoBridge('topic', { id: seriesId, tag: label, page }).then(next => {
      if (!active) return;
      setResult(previous => {
        const rows = new Map(previous.rows.map(card => [card.id, card]));
        for (const card of next.rows) if (!rows.has(card.id)) rows.set(card.id, card);
        return { rows: [...rows.values()], hasMore: next.hasMore };
      });
    }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [seriesId, label, page, retry]);

  useEffect(() => {
    if (!sentinel.current || busy || failed || !result.hasMore) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setBusy(true);
      setPage(value => value + 1);
    }, { rootMargin: '160px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [busy, failed, result.hasMore]);

  return <ShortDramaDialog title={`「${label}」短剧`} close={close} wide>
    {!!result.rows.length && <div className="short-drama-cards">{result.rows.map(card => <article key={card.id}>
      <button type="button" className="short-drama-poster" aria-label={card.title} onClick={() => onPlay(card)}>{cover(card)}<CompletedCoverBadge card={card} progress={progress[card.seriesId]} /></button>
      <DramaShare card={card} />
      <div className="short-drama-card-copy"><strong title={card.title}>{card.title}</strong>
        <small>{[cardNote(card), card.tags?.slice(0, 2).join(' · ')].filter(Boolean).join(' · ')}</small>
      </div>
    </article>)}</div>}
    {busy && <p className="short-drama-subtle" role="status">正在查找短剧…</p>}
    {failed && <>
      <p className="short-drama-dialog-error" role="alert">暂时无法加载此标签的短剧。</p>
      <button type="button" className="btn btn-ghost" onClick={() => { setFailed(false); setBusy(true); setRetry(value => value + 1); }}>重试</button>
    </>}
    {!busy && !failed && !result.rows.length && !result.hasMore && <p className="short-drama-empty">暂未找到带有此标签的其他短剧。</p>}
    <div ref={sentinel} className="short-drama-topic-sentinel" aria-hidden="true" />
  </ShortDramaDialog>;
}

const dramaPlayCount = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });

function ActorWorks({ id, member, close, select }: {
  id: string; member: DramaCredit; close: () => void; select: (card: HongguoCard) => void;
}) {
  const works = useInfiniteQuery({
    queryKey: ['short-actor', id, member.group, member.name], initialPageParam: { page: 1, cursor: '' },
    queryFn: ({ pageParam }) => window.libreTVDesktop!.hongguoBridge('creator-works', { id, name: member.name, group: member.group, ...pageParam }),
    getNextPageParam: page => page.next, retry: false, staleTime: 300000,
  });
  const cards = new Map(works.data?.pages.flatMap(page => page.rows.map(row => [row.id, row] as const)));
  return <ShortDramaDialog title={member.name} close={close} wide>
    <div className="flex gap-4 items-center">
      {member.avatar && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={hongguoCoverUrl(member.avatar)} referrerPolicy="no-referrer" className="size-16 rounded-full object-cover"
          alt="" onError={event => { event.currentTarget.hidden = true; }} />)}
      <p className="short-drama-subtle">{member.intro || member.role}</p>
    </div>
    <h3 className="my-3 font-semibold">相关作品</h3>
    <div className="short-drama-cards">{[...cards.values()].map(card => <article key={card.id}>
      <button type="button" className="short-drama-poster" onClick={() => select(card)} aria-label={card.title}>{cover(card)}</button>
      <div className="short-drama-card-copy"><strong title={card.title}>{card.title}</strong><small>{cardNote(card)}</small></div>
    </article>)}</div>
    {works.isFetching ? <p role="status">正在加载作品…</p> : works.isError
      ? <button className="btn-ghost" onClick={() => void (works.data ? works.fetchNextPage() : works.refetch())}>加载失败，点击重试</button>
      : works.hasNextPage ? <button className="btn-ghost mt-3" onClick={() => void works.fetchNextPage()}>更多作品</button>
      : !cards.size && <p className="short-drama-subtle">暂无可展示的作品</p>}
  </ShortDramaDialog>;
}

function DramaFacts({ seriesId, info, rankHeat, onActor }: {
  seriesId: string; info?: HongguoMetadata; rankHeat?: string; onActor: (member: DramaCredit) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { data } = useQuery({
    queryKey: ['short-credits', seriesId],
    queryFn: () => window.libreTVDesktop!.hongguoBridge('credits', { id: seriesId }),
    staleTime: 300000, retry: 1,
  });
  const basic: DramaCredit[] = info?.credits?.length ? info.credits : info?.cast.map(name => ({ name, role: '' })) || [];
  const byName = new Map(basic.map(member => [member.name, member]));
  const groups = new Map<string, Map<string, DramaCredit>>();
  const add = (label: string, member: DramaCredit) => {
    const row = groups.get(label) || new Map<string, DramaCredit>();
    row.set(member.name, member);
    groups.set(label, row);
  };
  for (const member of data || []) {
    const prior = byName.get(member.name);
    add(member.group || '演员与主创', { ...member, role: prior?.role || member.role,
      intro: member.intro || prior?.intro, avatar: member.avatar || prior?.avatar,
      hasWorks: member.hasWorks || prior?.hasWorks });
    byName.delete(member.name);
  }
  for (const member of byName.values()) add('演员与主创', member);
  const entries = [...groups];
  const compact = entries.filter(([label]) => label !== '出品方').slice(0, 2);
  if (groups.has('出品方')) compact.push(['出品方', groups.get('出品方')!]);
  const canExpand = compact.length < entries.length || entries.some(([, members]) => members.size > 4);
  const heat = [info?.heat, rankHeat].map(value => value?.trim().replace(/^(?:红果)?热度值?\s*[:：]?\s*|\s*热度值?$/g, ''))
    .find(value => value && /^[\d,.]+\s*[万亿]?$/.test(value) && /[1-9]/.test(value));
  const facts = [
    heat && `热度 ${heat}`,
    info?.rating && `评分 ${info.rating}`,
    info?.plays && `播放量 ${dramaPlayCount.format(info.plays)}`,
  ].filter(Boolean);
  if (!groups.size && !facts.length) return null;
  return <div className="short-drama-info-facts">
    {!!facts.length && <p className="short-drama-subtle">{facts.join(' · ')}</p>}
    {!!groups.size && <dl aria-label="演员与主创">
      {(expanded ? entries : compact).map(([label, members]) => <div key={label}>
        <dt>{label}</dt><dd>{[...members.values()].slice(0, expanded ? undefined : 4).map(member => {
          const { name, role } = member;
          const text = role && role !== label && role !== '演员' ? `${name}（${role}）` : name;
          return member.hasWorks
            ? <button key={name} type="button" aria-haspopup="dialog" title="查看资料和作品"
                onClick={() => onActor(member)}>{text}</button> : <span key={name}>{text}</span>;
        })}</dd>
      </div>)}
    </dl>}
    {canExpand && <button type="button" className="short-drama-credit-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '全部演职员'}</button>}
  </div>;
}

function EpisodePosition({ detail, episode }: { detail?: HongguoDetail; episode: number }) {
  if (!detail || episode < 1) return null;
  const total = Math.max(detail.total || 0, detail.episodes.length, episode);
  return <span className="short-drama-position">第 {episode} / {total} 集</span>;
}

function FeedSynopsis({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const node = paragraph.current;
    if (!node || expanded) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, text]);

  return <div className="short-drama-feed-description">
    <p ref={paragraph} className={`short-drama-synopsis${expanded ? '' : ' is-collapsed'}`}>{text}</p>
    {clipped && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起' : '展开'}
    </button>}
  </div>;
}

function PlayerDetails({ detail, info, relatedLoading, metadata, metadataLoaded, pending, playlist, progress, onQueue, onEnabled, onPlay, onDetails, onTopic, onActor, feed, episode }: {
  detail: HongguoDetail; info?: HongguoPlayerInfo; metadata?: HongguoMetadata; pending: string; playlist: HongguoPlaylist;
  feed: boolean; episode: number; metadataLoaded: boolean; relatedLoading: boolean; progress: HongguoProgressIndex;
  onQueue: (card: HongguoCard) => void; onEnabled: (enabled: boolean) => void; onPlay: (card: HongguoCard) => void;
  onDetails?: (card: HongguoCard) => void;
  onActor: (member: DramaCredit) => void;
  onTopic: (tag: string, trigger: HTMLButtonElement) => void;
}) {
  const reportViewing = usePlaybackPresence(detail.title);
  useEffect(() => window.libreTVDesktop?.onHongguoEvent(event => {
    if (event.kind === 'playing' && event.id === detail.seriesId) reportViewing();
  }), [detail.seriesId, reportViewing]);
  const publicInfo = metadata || info;
  const date = publicInfo?.publishedAt ? new Date(publicInfo.publishedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '';
  const [recommendations, setRecommendations] = useState<{ result: HongguoRecommendations; loading: boolean }>();
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (feed || !desktop) return;
    const id = detail.seriesId;
    let active = true, done = false;
    const stop = desktop.onHongguoEvent(event => {
      if (!done && event.kind === 'recommendations' && event.id === id) setRecommendations({ result: event.result, loading: true });
    });
    void desktop.hongguoBridge('player-recommendations', { id }).then(result => {
      done = true;
      if (active) setRecommendations({ result, loading: false });
    }).catch(() => {
      done = true;
      if (active) setRecommendations(current => ({
        result: current?.result || { rows: [], format: '', unavailable: true }, loading: false,
      }));
    });
    return () => { active = false; stop(); };
  }, [detail.seriesId, feed]);
  const tags = [...new Set([recommendations?.result.format, ...(publicInfo?.tags.length ? publicInfo.tags : detail.tags || [])])]
    .filter((tag): tag is string => !!tag);
  const relatedIds = new Set([...info?.seasons.map(row => row.id) || [], ...info?.versions.map(row => row.id) || []]);
  const versions = info?.versions || [];
  const recommended = recommendations?.result.rows.filter(row => !relatedIds.has(row.id)) || [];
  const synopsis = publicInfo?.description || detail.description;
  const shareWork = friendWork({ ...detail, kind: 'short' });
  const topicTags = <DramaTopicTags tags={tags} onSelect={onTopic} />;
  const recommendationStatus = recommendations?.loading !== false
    ? recommended.length ? '正在加载更多推荐…' : '正在加载推荐…'
    : recommended.length ? '' : recommendations.result.unavailable ? '红果推荐暂时无法加载。' : '暂无符合题材的推荐。';
  return <div className="short-drama-player-info">
    <section aria-labelledby="short-drama-info-title" className={feed ? 'short-drama-feed-summary' : undefined}>
      {onDetails && <button type="button" className="short-drama-poster" aria-label={`${detail.title}详情`}
        disabled={!!pending} onClick={() => onDetails(detail)}>{cover(detail)}<CompletedCoverBadge card={detail} progress={progress[detail.seriesId]} /></button>}
      <div className={feed ? 'short-drama-feed-summary-copy' : undefined}>
        <div className="short-drama-title-line">
          <h1 id="short-drama-info-title">{onDetails
            ? <button type="button" className="short-drama-title-link" disabled={!!pending} onClick={() => onDetails(detail)}>{detail.title}</button>
            : detail.title}</h1>
          <div className="short-drama-episode-actions">
            <EpisodePosition detail={detail} episode={episode} />
            <FriendShareButton className="short-drama-share" draft={shareWork && {
              work: shareWork, status: detail.completion?.markedWatched || progress[detail.seriesId]?.completed ? 'watched' : 'watching',
            }} />
          </div>
        </div>
        <p className="short-drama-info-meta">{[hongguoEpisodeStatus(detail.total, publicInfo), date].filter(Boolean).join(' · ')}</p>
        {!feed && topicTags}
        {synopsis && (feed ? <FeedSynopsis text={synopsis} /> : <p className="short-drama-synopsis">{synopsis}</p>)}
        {feed && topicTags}
        <DramaOriginalNovel drama={detail} known={metadata?.originalNovel || info?.originalNovel} ready={metadataLoaded} />
        <DramaFacts seriesId={detail.seriesId} onActor={onActor} info={publicInfo} rankHeat={detail.heat} />
      </div>
      {!!info?.seasons.length && <div className="short-drama-related">
        <h2>同系列</h2>
        <div>{info.seasons.map(season => <button type="button" className="btn btn-ghost" key={season.id}
          disabled={!!pending || season.id === detail.seriesId} aria-current={season.id === detail.seriesId ? 'true' : undefined}
          title={season.title} onClick={() => onPlay(season)}>
          第 {season.season} 季
        </button>)}</div>
      </div>}
    </section>
    {!feed && <section className="short-drama-playlist" aria-labelledby="short-drama-playlist">
      <header><h2 id="short-drama-playlist">连播列表</h2>
        <label><input type="checkbox" checked={playlist.enabled} onChange={event => onEnabled(event.currentTarget.checked)} />自动连播</label>
      </header>
      {playlist.rows.length ? <ol>{playlist.rows.map(card => <li key={card.id}>
        <button type="button" className="btn-ghost" disabled={!!pending || card.seriesId === detail.seriesId} onClick={() => onPlay(card)}>{card.title}</button>
        <button type="button" className="btn-ghost" aria-label={`移出连播列表 ${card.title}`} onClick={() => onQueue(card)}>移除</button>
      </li>)}</ol> : <p>{recommended.length ? '可从下方推荐或短剧详情加入。' : '可从短剧详情加入。'}当前剧集的可播放季度播完后，按列表顺序继续。</p>}
    </section>}
    {(relatedLoading || versions.length > 0) && <DramaStrip title="同名其他版本" id="short-drama-versions" rows={versions}
      status={relatedLoading ? '正在加载…' : undefined}
      pending={pending} playlist={playlist} progress={progress} onSelect={onPlay} onQueue={onQueue} />}
    {!feed && <DramaStrip title="同类题材推荐" id="short-drama-recommendations" rows={recommended} status={recommendationStatus}
      pending={pending} playlist={playlist} progress={progress} onSelect={onPlay} onQueue={onQueue} />}
  </div>;
}

function DetailSeasons({ seriesId, rows, progress, onSelect }: {
  seriesId: string; rows: HongguoPlayerInfo['seasons']; progress: HongguoProgressIndex; onSelect: (card: HongguoCard) => void;
}) {
  const [reservation, setReservation] = useState<HongguoSeasonReservation | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop) return;
    let active = true, revision = 0;
    const load = () => {
      const request = ++revision;
      void desktop.hongguoBridge('season-reservation', { id: seriesId }).then(candidate => {
        if (active && request === revision) setReservation(candidate);
      }).catch(() => { if (active && request === revision) setReservation(null); });
    };
    load();
    const off = desktop.onHongguoEvent(event => { if (event.kind === 'account') load(); });
    return () => { active = false; off(); };
  }, [seriesId]);
  const candidate = reservation && !rows.some(row => row.id === reservation.id) ? reservation : null;
  if (!rows.length && !candidate) return null;
  const reserve = async () => {
    if (!candidate || busy) return;
    setBusy(true);
    setError('');
    try {
      const status = await window.libreTVDesktop!.hongguoBridge('reserve-next-season', { id: seriesId, nextId: candidate.id });
      if (status === 'reserved' || status === 'already-reserved' || status === 'online') {
        setReservation({ ...candidate, status: status === 'already-reserved' ? 'reserved' : status });
      } else if (status !== 'login') {
        setError(status === 'unconfirmed' ? '红果暂未确认预约，请稍后查看。' : '暂时无法预约，请重试。');
      }
    } catch { setError('暂时无法预约，请重试。'); }
    finally { setBusy(false); }
  };
  const label = candidate?.status === 'reserved' ? '已预约' : candidate?.status === 'online' ? '已上线' : candidate?.status === 'login' ? '登录后预约' : '预约';
  return <>
    <DramaStrip id="short-drama-detail-seasons" title="其他季度" rows={rows} progress={progress} onSelect={onSelect}
      status={reservation === undefined ? '正在查找下一季预约…' : undefined}>
      {candidate && <article>
        <button type="button" className="short-drama-poster" aria-label={`${label} ${candidate.title}`}
          disabled={busy || candidate.status === 'reserved' || candidate.status === 'online'} onClick={() => void reserve()}>
          {cover(candidate)}<span className="short-drama-progress">{busy ? '预约中…' : label}</span>
        </button>
        <div className="short-drama-card-copy"><strong title={candidate.title}>{candidate.title}</strong>
          <small>第 {candidate.season} 季 · {candidate.status === 'online' ? '已上线' : '待上线'}</small></div>
      </article>}
    </DramaStrip>
    {error && <p className="short-drama-subtle" role="alert">{error}</p>}
  </>;
}

function FittedDramaTitle({ title, disabled, onClick }: { title: string; disabled: boolean; onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = button.current;
    const text = measure.current;
    if (!target || !text) return;
    const fit = () => {
      const available = target.getBoundingClientRect().width;
      const fullWidth = text.getBoundingClientRect().width;
      if (!available || !fullWidth) return;
      if (fullWidth <= available) {
        target.style.removeProperty('--short-drama-fitted-font');
        return;
      }
      const size = parseFloat(getComputedStyle(text).fontSize);
      const fitted = Math.floor(size * available / fullWidth * 10) / 10;
      target.style.setProperty('--short-drama-fitted-font', `${Math.max(size * 13 / 15, fitted)}px`);
    };
    const resized = new ResizeObserver(fit);
    resized.observe(target);
    resized.observe(text);
    fit();
    return () => resized.disconnect();
  }, [title]);
  return <button ref={button} type="button" className="short-drama-title-link short-drama-fitted-title" title={title}
    disabled={disabled} onClick={onClick}>
    <strong>{title}</strong>
    <span aria-hidden="true" className="short-drama-title-measure"><span ref={measure}>{title}</span></span>
  </button>;
}

function DramaStrip({ id, title, rows, status, pending, playlist, progress, onSelect, onDetails, onQueue, children }: {
  id: string; title: string; rows: (HongguoCard & { season?: number })[]; status?: string; pending?: string;
  playlist?: HongguoPlaylist; progress: HongguoProgressIndex;
  onSelect: (card: HongguoCard) => void; onDetails?: (card: HongguoCard) => void;
  onQueue?: (card: HongguoCard) => void; children?: ReactNode;
}) {
  return <section className="short-drama-related" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {status && <p className="short-drama-subtle" role="status">{status}</p>}
      {(!!rows.length || children) && <div className="short-drama-cards">{rows.map(card => <article key={card.id}>
        <button type="button" className="short-drama-poster"
          aria-label={onDetails ? `${card.title}详情` : card.season ? `第 ${card.season} 季 · ${card.title}` : card.title}
          disabled={!!pending} onClick={() => (onDetails || onSelect)(card)}>
          {cover(card)}<CompletedCoverBadge card={card} progress={progress[card.seriesId]} />{pending === card.id && <small className="short-drama-preparing">正在准备播放…</small>}
        </button>
        <div className="short-drama-card-copy">
          {onDetails ? <FittedDramaTitle title={card.title} disabled={!!pending} onClick={() => onDetails(card)} />
            : <strong title={card.title}>{card.title}</strong>}
          <small>{[card.season && `第 ${card.season} 季`, cardNote(card), card.tags?.slice(0, 2).join(' · ')].filter(Boolean).join(' · ')}</small>
          {onDetails && <button type="button" className="btn-ghost short-drama-feed-card-play" aria-label={`播放 ${card.title}`}
            disabled={!!pending} onClick={() => onSelect(card)}><Icon name="play" /> 播放</button>}
          {onQueue && playlist && <button type="button" className="btn-ghost short-drama-queue-button" aria-pressed={playlist.rows.some(row => row.seriesId === card.seriesId)}
            aria-label={`加入连播列表 ${card.title}`} onClick={() => onQueue(card)}>
            {playlist.rows.some(row => row.seriesId === card.seriesId) ? '已加入连播' : '加入连播'}
          </button>}
        </div>
      </article>)}{children}</div>}
    </section>;
}

function EpisodeButtons({ detail, episode, play }: { detail: HongguoDetail; episode: number; play: (index: number) => Promise<void> }) {
  const completed = new Set(detail.completion?.episodes);
  return <div className="short-drama-episode-grid">{detail.episodes.map(item => {
    const watched = completed.has(item.index);
    return <button type="button" key={item.index}
      aria-label={`第 ${item.index} 集${item.locked ? ' · 暂不可播' : ''}${watched ? ' · 已看完' : ''}`}
      aria-current={episode === item.index ? 'true' : undefined} data-completed={watched ? '' : undefined}
      title={item.title || `第 ${item.index} 集`} disabled={item.locked} onClick={() => void play(item.index)}>{item.index}</button>;
  })}</div>;
}
