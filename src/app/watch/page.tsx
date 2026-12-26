'use client';
import { useFollowingPlayback } from '@/components/following-playback';
import { registerUpdateSaver } from '@/lib/app-update';
import { UpdateNav } from '@/components/app-update-manager';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import { PlayerEpisodeList, PlayerPreferences, PlayerRateMenu, PlayerSidePanel } from '@/components/player-panels';
import type { AudioNormalizationStatus } from '@/lib/audio-normalization';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/client-api';
import { syncUserData } from '@/lib/user-sync';
// 播放器（artplayer + hls.js）按需加载：拆出独立 chunk，不占首屏 First Load JS
const PlayerShell = dynamic(() => import('@/components/player-shell').then((m) => m.PlayerShell), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center">
      <Spinner size="lg" />
    </div>
  ),
});
import { Spinner } from '@/components/states';
import { useAutoSource } from '@/components/use-auto-source';
import { qualityLabel } from '@/lib/quality';
import { buildCatalogUrl, buildWatchUrl } from '@/lib/utils';
import { adultSectionOf, isAdultSection } from '@/lib/adult-catalog';
import { adultItemId, adultItemSource, adultLibrary } from '@/lib/adult-library';
import { LAN_ADULT_LIBRARY_KEY, usePlaybackVodSources, useLanAdultLibrary } from '@/components/lan-adult-library';
import { AdultFavoriteButton } from '@/components/adult-favorite-button';
import type { SearchResultItem } from '@/lib/types';
import { belongsToHSection, sourceSupportsHSection } from '@/lib/adult-source-policy';
import { adultReturnPath } from '@/lib/adult-navigation';
import { SwitchSourceModal } from '@/components/switch-source';
import { SkipMarkPanel } from '@/components/skip-mark-panel';
import { skipMarkKey, validateSegment, type SkipSegment } from '@/lib/skip-marks';
import type { PlayerSkipApi } from '@/components/player-shell';
import { useToast } from '@/components/toast';
import { enqueueDownload } from '@/components/download-manager';
import { Icon } from '@/components/icon';
import { useAdultPageEnabled, useAuth } from '@/components/auth';
import { useLanVodSources } from '@/components/use-vod-sources';
import { resolveSource, useAppStore } from '@/lib/store';
import { qualityKey } from '@/lib/quality';
import {
  clearProgress,
  progressKeyOf,
  saveProgress,
  updateHistoryProgress,
  upsertHistory,
  findFollow,
  db,
} from '@/lib/db';
import { FollowButton } from '@/components/follow-button';
import { usePlaybackPresence } from '@/components/friends/presence';
import { FriendShareButton } from '@/components/friends-panel';
import { achievementTags } from '@/lib/achievements';
import { recordAchievementWork } from '@/lib/achievement-storage';
import { friendWork, recordFriendsCompletion } from '@/lib/friends';
import { FollowNav } from '@/components/follow-nav';
import { availabilityFromDetail, followEpisodeNumber, isExtraLabel, isPreviewLabel, type FollowKind } from '@/lib/following';
import { historyKind, knownMediaKind } from '@/lib/history-catalog';
import { ServerControl } from '@/components/server-control';
import { useDesktopMedia } from '@/components/use-desktop-media';
import { playbackFormat } from '@/lib/playback-format';
import { isAnimeEpisodeReference, isAnimeOnlySource, sourceSupportsKind } from '@/lib/source-policy';
import { RECOMMEND_CATEGORIES } from '@/lib/recommend-catalog';
import { loadPlaybackContext, matchEpisode, resumeEpisode } from '@/lib/auto-playback';
import { isHgEpisodeReference } from '@/lib/hg-episode-reference';

/**
 * 播放页（唯一入口，替代旧版 watch.html → player.html 跳转链）。
 * 状态全部由 URL 驱动：/watch?source=xx&id=..&index=..&title=..
 * 集数列表由服务端详情接口获取；进度与历史走 IndexedDB。
 */
export default function WatchPage() {
  return (
    <Suspense>
      <WatchContent />
    </Suspense>
  );
}

function WatchContent() {
  const following = useFollowingPlayback();
  const returnToMine = following.target === '/watch' && <button className="btn-primary" onClick={following.finish}>返回我的</button>;
  const desktopMedia = useDesktopMedia();
  const searchParams = useSearchParams();
  const router = useRouter();
  const store = useAppStore();
  const { verified } = useAuth();
  const adultPageEnabled = useAdultPageEnabled();
  const adult = searchParams.get('kind') === 'adult';
  const lanLibrary = useLanAdultLibrary();
  const lanVod = useLanVodSources(!adult);
  const { changeHistory } = lanLibrary;
  const sources = usePlaybackVodSources(adult);
  const returnPath = adultReturnPath(searchParams.get('returnTo'));
  const allowed = verified && (!adult || adultPageEnabled);
  const { toast } = useToast();

  const sourceKey = searchParams.get('source') || '';
  const vodId = searchParams.get('id') || '';
  const directUrl = searchParams.get('url') || '';
  const automatic = searchParams.get('auto') !== '0' && Boolean(vodId);
  const titleParam = searchParams.get('title') || '';
  const indexParam = parseInt(searchParams.get('index') || '0', 10) || 0;

  const [reversed, setReversed] = useState(false);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overlayTarget, setOverlayTarget] = useState<HTMLElement | null>(null);
  const [playerPanel, setPlayerPanel] = useState<'episodes' | 'settings' | 'rate' | null>(null);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [adultMuted, setAdultMuted] = useState(true);
  const [aspect, setAspect] = useState('default');
  const moreRef = useRef<HTMLDetailsElement>(null);
  const closeMoreMenu = useCallback(() => {
    if (!moreRef.current?.open) return;
    moreRef.current.open = false;
    moreRef.current.querySelector('summary')?.focus();
  }, []);
  useEffect(() => {
    try { setSidebarVisible(localStorage.getItem('yytv-player-sidebar-visible') !== 'false'); } catch {}
    const media = matchMedia('(max-width: 1023px)'), update = () => setCompact(media.matches);
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const toggleSidebar = () => setSidebarVisible(previous => {
    const next = !previous;
    try { localStorage.setItem('yytv-player-sidebar-visible', String(next)); } catch {}
    return next;
  });
  const [switchOpen, setSwitchOpen] = useState(false);
  const [skipPanelOpen, setSkipPanelOpen] = useState(false);
  // 播放器对外暴露的精确时间读取接口（「记录当前」用），随播放器卸载置空
  const playerApiRef = useRef<PlayerSkipApi | null>(null);
  const [audioStatus, setAudioStatus] = useState<AudioNormalizationStatus>({ state: 'off' });
  const sourceUrl = searchParams.get('sourceUrl') || undefined;
  const sharedSources = (adult ? lanLibrary.active : lanVod.active) ? sources : undefined;
  const source = sharedSources ? adultItemSource(sharedSources, { sourceKey, sourceUrl }) : resolveSource(store, sourceKey, {
    url: sourceUrl,
    detail: searchParams.get('detail') || undefined,
  });

  // 详情查询：无 id（纯直连链接分享）时跳过
  const initialKind = adult ? 'adult' : knownMediaKind(searchParams.get('kind'));
  const rawHSection = searchParams.get('hSection');
  const explicitHSection = adult && isAdultSection(rawHSection) ? rawHSection : undefined;
  const allowedSource = source && (adult ? sourceSupportsHSection(source, explicitHSection)
    : lanVod.active && initialKind ? sourceSupportsKind(source, initialKind) : !source.isAdult && !source.adultOnly);
  const detailQuery = useQuery({
    queryKey: ['detail', sourceKey, vodId, source?.url, initialKind, source?.adultCatalog, source?.hCatalogs, explicitHSection],
    queryFn: ({ signal }) => api.detail(vodId, source!, signal, initialKind, false, explicitHSection),
    enabled: Boolean(allowedSource && vodId && allowed),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const outsideCatalog = detailQuery.error instanceof ApiError && detailQuery.error.status === 403;
  const awaitingScope = Boolean(vodId && source?.hasAdultCatalog && !detailQuery.data);
  const episodes = useMemo(() => detailQuery.data?.episodes ?? [], [detailQuery.data]);
  const videoTitle = titleParam || detailQuery.data?.videoInfo?.title || '未知视频';
  const videoKind = historyKind({ kind: knownMediaKind(searchParams.get('kind')), typeName: detailQuery.data?.videoInfo.typeName });

  const playbackKind = adult ? 'adult' : knownMediaKind(videoKind);
  const titleAliases = useMemo(() => playbackKind === 'anime'
    ? searchParams.getAll('alias').filter(name => name.trim() && name.length <= 512).slice(0, 4) : undefined, [playbackKind, searchParams]);
  const animeIdentity = playbackKind === 'anime' ? { titleAliases,
    doubanId: searchParams.get('douban')?.match(/^\d{1,20}$/)?.[0],
    bangumiId: searchParams.get('bangumi')?.match(/^\d{1,20}$/)?.[0] } : {};
  const resuming = !adult && searchParams.get('resume') === '1';
  const resumeLabel = searchParams.get('episode') || undefined;
  const resumeCount = Number(searchParams.get('count')) || 0;
  const mapped = resuming && detailQuery.data
    ? resumeEpisode({ index: indexParam, label: resumeLabel, count: resumeCount }, detailQuery.data, playbackKind) : undefined;
  const currentIndex = resuming ? mapped ?? indexParam
    : episodes.length ? Math.min(Math.max(indexParam, 0), episodes.length - 1) : indexParam;
  const missingEpisode = resuming && mapped === undefined;
  // A missing history target must reach source recovery without briefly playing another episode.
  const currentReference = useMemo(() => {
    if (!allowed || outsideCatalog || awaitingScope || missingEpisode) return '';
    if (episodes.length > 0) {
      return episodes[currentIndex] || directUrl;
    }
    return adult ? '' : directUrl;
  }, [episodes, currentIndex, directUrl, adult, allowed, outsideCatalog, awaitingScope, missingEpisode]);

  const info = detailQuery.data?.videoInfo;
  const hSection = explicitHSection ?? (adult && source && info ? (['anime', 'movie', 'short'] as const).find(section =>
    sourceSupportsHSection(source, section) && belongsToHSection(info, source, section)) : undefined);
  const needsResolution = isAnimeEpisodeReference(currentReference);
  const resolutionKind = initialKind || (source && isAnimeOnlySource(source) ? 'anime' : undefined);
  const playbackQuery = useQuery({
    queryKey: ['anime-playback', currentReference, resolutionKind],
    queryFn: ({ signal }) => api.resolvePlayback(currentReference, signal, resolutionKind),
    enabled: Boolean(allowed && allowedSource && needsResolution), staleTime: 45000, gcTime: 60000,
    refetchOnWindowFocus: false, refetchOnReconnect: false, retry: 1,
  });
  const hgReference = isHgEpisodeReference(currentReference);
  const queryClient = useQueryClient();
  const hgPlaybackKey = ['hg-playback', currentReference];
  const hgPlaybackQuery = useQuery({
    queryKey: hgPlaybackKey,
    queryFn: ({ signal }) => api.hgPlayback(currentReference, signal),
    enabled: Boolean(allowed && allowedSource && hgReference),
    staleTime: 30_000, gcTime: 60_000, retry: 1, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const currentUrl = needsResolution ? playbackQuery.data || '' : hgReference ? hgPlaybackQuery.data?.url || '' : currentReference;
  useEffect(() => { if ((needsResolution || hgReference) && !currentUrl) playerApiRef.current?.pause(); }, [needsResolution, hgReference, currentUrl]);

  const episodeTarget = {
    index: currentIndex,
    label: resumeLabel || (missingEpisode ? undefined : detailQuery.data?.episodeLabels?.[currentIndex]),
    count: Number(searchParams.get('count')) || episodes.length || (playbackKind === 'movie' ? 1 : 0),
  };

  const snapshot = () => ({
    position: playerApiRef.current?.getCurrentTime() || Number(searchParams.get('position')) || (resuming ? Number(searchParams.get('resumeAt')) : 0) || 0,
    duration: playerApiRef.current?.getDuration() || Number(searchParams.get('duration')) || 0,
  });
  const autoSource = useAutoSource({
    enabled: automatic && allowed && !!allowedSource,
    manualOpen: switchOpen, titleAliases,
    title: videoTitle,
    kind: playbackKind,
    hSection,
    sources: sharedSources,
    year: searchParams.get('year') || detailQuery.data?.videoInfo.year,
    context: searchParams.get('context') || '',
    current: { sourceKey, vodId, name: videoTitle, sourceName: source?.name || '', sourceUrl: source?.url },
    episode: episodeTarget,
    snapshot,
    onSwitch: (choice, context, position, duration) => {
      const sp = new URLSearchParams(searchParams.toString());
      if (hSection) sp.set('hSection', hSection);
      sp.delete('resume'); sp.delete('resumeAt');
      sp.set('source', choice.source.key); sp.set('id', choice.item.vodId);
      sp.set('sourceUrl', choice.source.url); sp.set('detail', choice.source.detail || '');
      sp.set('index', String(choice.index)); sp.set('url', choice.url); sp.set('context', context);
      sp.set('position', String(position)); sp.set('duration', String(duration));
      router.replace(`/watch?${sp.toString()}`, { scroll: false });
    },
    onExhausted: () => { if (!playerApiRef.current) setSwitchOpen(true); },
  });
  const recoverSource = autoSource.recover;
  useEffect(() => {
    const playbackError = playbackQuery.isError || hgPlaybackQuery.isError;
    const emptyDirectory = detailQuery.isSuccess && !currentReference;
    if (allowed && automatic && !currentUrl && (detailQuery.isError || playbackError || emptyDirectory)) {
      recoverSource(playbackError ? '播放地址解析失败' : emptyDirectory ? '当前源没有播放地址' : '剧集目录加载失败');
    }
  }, [allowed, automatic, detailQuery.isError, detailQuery.isSuccess, playbackQuery.isError, hgPlaybackQuery.isError, currentReference, currentUrl, recoverSource]);
  const playbackUrl = (url: string) => hgReference ? url : (automatic || needsResolution) && url && !url.startsWith('/api/proxy') ? `/api/proxy?url=${encodeURIComponent(url)}` : url;

  const currentEpisodeLabel = (!missingEpisode && detailQuery.data?.episodeLabels?.[currentIndex]) || resumeLabel || '';
  const hOriginContext = adult ? searchParams.get('hOrigin') : null;
  const hOriginal = useMemo(() => {
    const item = hOriginContext ? loadPlaybackContext(hOriginContext)[0] : undefined;
    return item?.isAdult && adultSectionOf(item) === hSection ? item : undefined;
  }, [hOriginContext, hSection]);
  const hItem = useMemo<SearchResultItem | undefined>(() => {
    if (!allowed || !adult || !hSection || !source || !info || !vodId) return;
    return {
      name: info.title || videoTitle, vodId, sourceKey, sourceName: source.name, sourceUrl: source.url,
      isAdult: true, pic: info.cover, year: info.year, typeName: info.typeName, typeId: info.typeId,
      remarks: info.remarks, hgMetadata: info.hgMetadata, cmsMetadata: info.cmsMetadata,
      hSection: hSection === 'short' ? undefined : hSection,
    };
  }, [allowed, adult, hSection, source, info, vodId, videoTitle, sourceKey]);
  const hOrigin = hOriginal ?? hItem;
  const hId = hSection && hOrigin ? adultItemId(hSection, hOrigin) : undefined;
  const writeSharedHistory = !!hItem && !!adultItemSource(lanLibrary.data?.sources ?? [], hItem);
  const saveHProgress = useCallback(async (position: number, duration: number, ended = false) => {
    if (!currentUrl || !hId || !hItem || !hOrigin || !hSection || !Number.isFinite(duration) || duration <= 0
        || !Number.isFinite(position) || !ended && position < 0.5) return;
    const completed = ended || position >= duration - 0.35;
    const entry = { id: hId, section: hSection, item: hItem, origin: hOrigin, index: currentIndex,
      episodeCount: episodes.length, episodeLabel: currentEpisodeLabel, position: completed ? duration : position,
      duration, completed, watchedAt: Date.now() };
    if (writeSharedHistory) {
      try {
        await changeHistory({ entry });
        await adultLibrary.history.delete(entry.id);
        return;
      } catch { /* A transient LAN failure still lets this browser resume. */ }
    }
    await adultLibrary.history.put(entry);
  }, [currentUrl, hId, hItem, hOrigin, hSection, currentIndex, episodes.length, currentEpisodeLabel, writeSharedHistory, changeHistory]);

  const refreshPlayback = async (signal: AbortSignal) => {
    if (hgReference) {
      const refreshed = await api.hgPlayback(currentReference, signal, true);
      if (signal.aborted) return undefined;
      queryClient.setQueryData(hgPlaybackKey, refreshed);
      return playbackUrl(refreshed.url);
    }
    let reference = currentReference;
    if (!needsResolution && source && vodId) {
      const detail = await api.detail(vodId, source, signal, playbackKind, true, explicitHSection);
      const index = matchEpisode({ index: currentIndex, label: currentEpisodeLabel || undefined, count: episodes.length || Number(searchParams.get('count')) || 1 }, detail, playbackKind);
      if (index === undefined) return undefined;
      reference = detail.episodes[index];
    }
    return playbackUrl(await api.resolvePlayback(reference, signal, resolutionKind, true));
  };

  // 跳过片段按剧名记忆：换集不变，换源到同名资源也能命中。
  // 标题缺失（直连链接）时退回 source:vodId，至少保证本源本片可用。
  const skipMarkFallback = `${sourceKey}:${vodId || currentUrl}`;
  const markKey = useMemo(
    () => skipMarkKey(videoTitle, skipMarkFallback),
    [videoTitle, skipMarkFallback]
  );
  const skipMark = store.skipMarks[markKey];
  const markedCount = skipMark?.segments.length ?? 0;

  // 中段两步态的起点：页面层持有，面板按钮与 Shift+S/E 共用同一份状态
  const [pendingStart, setPendingStart] = useState<number | null>(null);
  // 换集清空中段两步态：起点属于上一集，不能和新集的位置拼成区间
  useEffect(() => setPendingStart(null), [sourceKey, vodId, currentIndex]);

  const goEpisode = useCallback(
    (index: number, fromEnd = false) => {
      if (adult && !fromEnd) {
        const player = playerApiRef.current;
        if (player) void saveHProgress(player.getCurrentTime(), player.getDuration()).catch(() => {});
      }
      const sp = new URLSearchParams(searchParams.toString());
      sp.delete('resume'); sp.delete('resumeAt');
      sp.set('index', String(index));
      sp.set('url', episodes[index] || directUrl);
      sp.delete('position'); sp.delete('duration');
      if (detailQuery.data?.episodeLabels?.[index]) sp.set('episode', detailQuery.data.episodeLabels[index]);
      else sp.delete('episode');
      sp.set('count', String(episodes.length));
      router.replace(`/watch?${sp.toString()}`, { scroll: false });
    },
    [router, searchParams, episodes, directUrl, detailQuery.data?.episodeLabels, adult, saveHProgress]
  );

  // 进度恢复优先级：URL position 参数 > IndexedDB 记录
  const getRestorePosition = useCallback(async () => {
    const urlPos = parseInt(searchParams.get('position') || '0', 10) || 0;
    if (urlPos > 0) {
      // 换源位置只消费一次，之后刷新/重启从最新的持久化进度恢复。
      if (vodId && !adult) void saveProgress(sourceKey, vodId, currentIndex, urlPos, snapshot().duration, currentEpisodeLabel).catch(() => {});
      const sp = new URLSearchParams(searchParams.toString()); sp.delete('position'); sp.delete('duration');
      router.replace(`/watch?${sp.toString()}`, { scroll: false });
      return urlPos;
    }
    if (adult) {
      const local = hId ? await adultLibrary.history.get(hId).catch(() => undefined) : undefined;
      const shared = queryClient.getQueryData<import('@/lib/lan-server').LanAdultLibrary>(LAN_ADULT_LIBRARY_KEY)
        ?.history?.find(row => row.id === hId);
      const entry = shared && (!local || shared.watchedAt >= local.watchedAt) ? shared : local;
      return entry && !entry.completed && hItem && hSection && entry.index === currentIndex
        && adultItemId(hSection, entry.item) === adultItemId(hSection, hItem) ? entry.position : 0;
    }
    if (!vodId) return 0;
    // Fetch the shared resume point before a newly opened device chooses its start position.
    await syncUserData().catch(() => {});
    const savedIndex = resuming ? indexParam : currentIndex;
    const [saved, remapped] = await db.progress.bulkGet([progressKeyOf(sourceKey, vodId, savedIndex), progressKeyOf(sourceKey, vodId, currentIndex)]);
    // Newer writes may already use the corrected index. Never consume another episode's clock.
    if (remapped?.episodeLabel && remapped.episodeLabel === currentEpisodeLabel && (!saved || remapped.updatedAt > saved.updatedAt)) return remapped.position;
    if (saved && (!saved.episodeLabel || saved.episodeLabel === (resuming ? resumeLabel : currentEpisodeLabel))) return saved.position;
    return resuming ? Number(searchParams.get('resumeAt')) || 0 : 0;
  // snapshot 通过播放器 ref 读取，不影响恢复回调身份。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, sourceKey, vodId, currentIndex, currentEpisodeLabel, resuming, indexParam, resumeLabel, router, adult, hId, hItem, hSection, queryClient]);

  // 写入观看历史（进入页面即记录，进度后续增量更新）
  useEffect(() => {
    if (adult || !allowed || !sourceKey || !currentUrl) return;
    const openedAt = Date.now();
    const timer = setTimeout(() => {
      const playing = snapshot();
      upsertHistory({
        sourceKey,
        sourceUrl: source?.url,
        vodId: vodId || currentUrl,
        title: videoTitle, titleAliases,
        year: searchParams.get('year') || detailQuery.data?.videoInfo.year,
        kind: videoKind,
        typeName: detailQuery.data?.videoInfo.typeName,
        episodeLabel: currentEpisodeLabel,
        pic: detailQuery.data?.videoInfo?.cover,
        episodeIndex: currentIndex,
        totalEpisodes: episodes.length,
        playbackPosition: playing.position,
        duration: playing.duration,
        timestamp: openedAt,
      }).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, adult, sourceKey, vodId, currentIndex, videoTitle, currentUrl, currentEpisodeLabel, searchParams, detailQuery.data, videoKind]);

  // 播放中与暂停时的进度落盘逻辑一致，共用同一回调
  const reportViewing = usePlaybackPresence(!adult && allowed && currentUrl ? videoTitle : '');
  const handleProgress = useCallback(
    (position: number, duration: number) => {
      if (adult) { void saveHProgress(position, duration).catch(() => {}); return; }
      if (needsResolution && !currentUrl) return;
      if (vodId) {
        if (position>0 && position<duration) reportViewing();
        saveProgress(sourceKey, vodId, currentIndex, position, duration, currentEpisodeLabel).catch(() => {});
        updateHistoryProgress(sourceKey, vodId || currentUrl, position, duration, { episodeIndex: currentIndex, episodeLabel: currentEpisodeLabel, totalEpisodes: episodes.length }).catch(() => {});
      }
    },
    [sourceKey, vodId, currentIndex, currentUrl, currentEpisodeLabel, episodes.length, needsResolution, adult, saveHProgress, reportViewing]
  );

  // 自动连播的 800ms 延迟切集要在卸载时取消，避免离开页面后跳转
  const autoNextTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => registerUpdateSaver(async () => {
    if (!allowed || !sourceKey || !currentUrl) return;
    if (autoNextTimer.current) clearTimeout(autoNextTimer.current);
    playerApiRef.current?.pause();
    const playing = snapshot();
    if (adult) return saveHProgress(playing.position, playing.duration);
    if (playing.position < 1 || !playing.duration) return;
    if (vodId) await saveProgress(sourceKey, vodId, currentIndex, playing.position, playing.duration, currentEpisodeLabel);
    await upsertHistory({ sourceKey, sourceUrl: source?.url, vodId: vodId || currentUrl, title: videoTitle, titleAliases, year: searchParams.get('year') || detailQuery.data?.videoInfo.year, kind: videoKind, typeName: detailQuery.data?.videoInfo.typeName, episodeLabel: currentEpisodeLabel, pic: detailQuery.data?.videoInfo.cover, episodeIndex: currentIndex, totalEpisodes: episodes.length, playbackPosition: playing.position, duration: playing.duration, timestamp: Date.now() });
  // snapshot reads the current player ref.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [allowed, adult, sourceKey, currentUrl, source?.url, vodId, videoTitle, searchParams, detailQuery.data, videoKind, currentEpisodeLabel, currentIndex, episodes.length, saveHProgress]);
  useEffect(() => () => {
    if (autoNextTimer.current) clearTimeout(autoNextTimer.current);
  }, []);

  const handleEnded = useCallback(() => {
    if (adult) { const playing = snapshot(); void saveHProgress(playing.position, playing.duration, true).catch(() => {}); }
    if (vodId && !adult) clearProgress(sourceKey, vodId, currentIndex).catch(() => {});
    if (!adult && detailQuery.data && vodId && !isPreviewLabel(currentEpisodeLabel) && !isExtraLabel(currentEpisodeLabel)) {
      const info = detailQuery.data.videoInfo;
      const work = friendWork({ title: videoTitle, kind: videoKind, year: searchParams.get('year') || info.year, cover: info.cover });
      if (work?.kind === 'movie' && episodes.length === 1 && !isPreviewLabel(info.remarks || '')) {
        void recordAchievementWork({ ...work, cover: info.cover, tags: achievementTags(info.typeName) }).catch(() => {});
        recordFriendsCompletion(work);
      }
      if (work?.kind === 'tv' || work?.kind === 'anime') {
        const number = followEpisodeNumber(currentEpisodeLabel);
        if (number) void findFollow({ ...work, kind: work.kind, year: work.year?.toString() }).then(follow => {
          if (follow?.availability.completed && follow.availability.totalEpisodes === number) {
            const completed = friendWork({ ...work, doubanId: follow.doubanId, bangumiId: follow.bangumiId });
            if (completed) {
              void recordAchievementWork({ ...completed, cover: info.cover || follow.cover, tags: achievementTags(info.typeName) }).catch(() => {});
              recordFriendsCompletion(completed);
            }
          }
        }).catch(() => {});
      }
    }
    if (store.autoplayNext && currentIndex < episodes.length - 1) {
      autoNextTimer.current = setTimeout(() => goEpisode(currentIndex + 1, true), 800);
    }
  // snapshot reads the current player ref.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.autoplayNext, currentIndex, episodes.length, goEpisode, sourceKey, vodId, adult, saveHProgress,
    detailQuery.data, currentEpisodeLabel, videoTitle, videoKind, searchParams]);

  // 快捷键（Shift+I/O/S/E）记录片段：校验后写入
  const handleRecordSegment = useCallback(
    (segment: SkipSegment) => {
      const duration = playerApiRef.current?.getDuration() ?? 0;
      const existing = useAppStore.getState().skipMarks[markKey]?.segments ?? [];
      const error = validateSegment(segment, duration, existing);
      if (error) {
        toast(error, 'error');
        return;
      }
      useAppStore.getState().setSkipMark(markKey, [...existing, segment]);
      const label =
        segment.type === 'opening' ? '片头结束' : segment.type === 'ending' ? '片尾开始' : '中段片段';
      // 中段命中时的表现取决于全局「自动跳过片段」，记完就说清楚，避免"标了却没反应"
      const hint =
        segment.type === 'middle'
          ? useAppStore.getState().autoSkipSegments
            ? '，命中时将自动跳过'
            : '，命中时显示跳过按钮'
          : '';
      toast(`已记录${label}${hint}`, 'success');
    },
    [markKey, toast]
  );

  const closePlayerPanels = useCallback(() => {
    setPlayerPanel(null); setSwitchOpen(false); setSkipPanelOpen(false);
    requestAnimationFrame(() => playerApiRef.current?.focus());
  }, []);
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (playerPanel || switchOpen || skipPanelOpen) {
        event.preventDefault(); event.stopImmediatePropagation(); closePlayerPanels();
      } else if (moreRef.current?.open) {
        event.preventDefault(); closeMoreMenu();
      }
    };
    const outside = (event: PointerEvent) => { if (moreRef.current?.open && !moreRef.current.contains(event.target as Node)) moreRef.current.open = false; };
    document.addEventListener('keydown', dismiss, true); document.addEventListener('pointerdown', outside);
    return () => { document.removeEventListener('keydown', dismiss, true); document.removeEventListener('pointerdown', outside); };
  }, [playerPanel, switchOpen, skipPanelOpen, closePlayerPanels, closeMoreMenu]);
  const openSources = () => { autoSource.cancel(); setPlayerPanel(null); setSkipPanelOpen(false); setSwitchOpen(true); };
  const openEpisodes = () => {
    setSwitchOpen(false); setSkipPanelOpen(false);
    if (expanded || compact) setPlayerPanel(previous => previous === 'episodes' ? null : 'episodes');
    else { setPlayerPanel(null); toggleSidebar(); }
  };
  const setAutomatic = (enabled: boolean) => {
    const sp = new URLSearchParams(searchParams.toString());
    sp.set('auto', enabled ? '1' : '0'); sp.set('position', String(snapshot().position));
    router.replace(`/watch?${sp.toString()}`, { scroll: false });
  };
  const pickEpisode = (index: number) => { goEpisode(index); closePlayerPanels(); };
  const episodeList = <PlayerEpisodeList count={episodes.length} current={currentIndex} labels={detailQuery.data?.episodeLabels} reversed={reversed} onReverse={() => setReversed(value => !value)} onPick={pickEpisode} loading={detailQuery.isLoading} error={detailQuery.isError} />;
  const sourcePanel = switchOpen && <SwitchSourceModal
    kind={playbackKind} titleAliases={titleAliases} hSection={hSection} embedded={!!overlayTarget} currentTitle={videoTitle} currentSourceKey={sourceKey} currentVodId={vodId}
    currentIndex={episodeTarget.index} currentYear={searchParams.get('year') || detailQuery.data?.videoInfo.year}
    episodeLabel={episodeTarget.label}
    episodeCount={episodeTarget.count}
    onSelect={(candidate, index) => {
      autoSource.cancel(); const saved = snapshot();
      const sp = new URLSearchParams(buildWatchUrl({ sourceKey: candidate.source.key, vodId: candidate.result.vodId, index, title: videoTitle, sourceUrl: candidate.source.url, detail: candidate.source.detail, kind: adult ? 'adult' : videoKind }).split('?')[1]);
      sp.set('auto', '0');
      if (titleAliases) for (const key of ['alias', 'bangumi', 'douban']) {
        for (const value of searchParams.getAll(key)) sp.append(key, value);
      }
      if (hSection) sp.set('hSection', hSection);
      if (adult) {
        sp.set('returnTo', returnPath);
        if (hOriginContext) sp.set('hOrigin', hOriginContext);
      }
      if (candidate.detail?.episodes[index]) sp.set('url', candidate.detail.episodes[index]);
      if (searchParams.get('context')) sp.set('context', searchParams.get('context')!);
      if (searchParams.get('year')) sp.set('year', searchParams.get('year')!);
      if (saved.position > 0) sp.set('position', String(saved.position));
      router.replace(`/watch?${sp.toString()}`, { scroll: false });
    }} onClose={closePlayerPanels} />;
  const playbackPanels = <>
    {expanded && <div className="player-screen-top" onClick={event => event.stopPropagation()}>
      <div><strong>{videoTitle}</strong><span>{currentEpisodeLabel || `第 ${currentIndex + 1} 集`} · {automatic ? '自动优选' : '手动选择'} · {source?.name}</span></div>
    </div>}
    {playerPanel === 'episodes' && <PlayerSidePanel title="选集" onClose={closePlayerPanels}>{episodeList}</PlayerSidePanel>}
    {playerPanel === 'rate' && overlayTarget && <PlayerRateMenu target={overlayTarget} rate={playbackRate} onClose={closePlayerPanels} onRate={value => { playerApiRef.current?.setPlaybackRate(value); setPlaybackRate(value); closePlayerPanels(); }} />}
    {playerPanel === 'settings' && <PlayerSidePanel title="播放设置" onClose={closePlayerPanels} guardKeys><PlayerPreferences
      aspect={aspect} automatic={automatic} markedCount={markedCount} audioStatus={audioStatus}
      onAspect={value => { playerApiRef.current?.setAspectRatio(value); setAspect(value); }}
      onAutomatic={setAutomatic} onMark={() => { setPlayerPanel(null); setSkipPanelOpen(true); }} /></PlayerSidePanel>}
    {sourcePanel}
    <SkipMarkPanel open={skipPanelOpen} onClose={closePlayerPanels} embedded={!!overlayTarget} markKey={markKey}
      pendingStart={pendingStart} onPendingStart={setPendingStart}
      getPlayerClock={() => {
        const player = playerApiRef.current;
        return player ? { currentTime: player.getCurrentTime(), duration: player.getDuration(), seek: player.seek, pause: player.pause, isPaused: player.isPaused } : null;
      }} />
  </>;

  if (!verified) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-faint text-sm">等待访问验证...</p>
      </div>
    );
  }

  if (adult && lanLibrary.active && !lanLibrary.data) {
    return <div className="flex min-h-screen items-center justify-center gap-3 px-4">
      <p className="text-sm text-muted">{lanLibrary.error ? '暂时无法读取 Mac 上的 H 片源' : '正在读取 Mac 上的 H 片源…'}</p>
      {lanLibrary.error && <button type="button" className="btn-ghost" onClick={() => void lanLibrary.refresh()}>重试</button>}
    </div>;
  }

  if (lanVod.active && !source && (lanVod.pending || lanVod.error)) {
    return <div className="flex min-h-screen items-center justify-center gap-3 px-4">
      <p className="text-sm text-muted">{lanVod.error ? '暂时无法读取 Mac 上的点播源' : '正在读取 Mac 上的点播源…'}</p>
      {lanVod.error && <button type="button" className="btn-ghost" onClick={() => void lanVod.retry()}>重试</button>}
    </div>;
  }

  if ((adult && (!adultPageEnabled || !allowedSource)) || (source && !adult && !allowedSource)) {
    return <div className="flex min-h-screen items-center justify-center px-4">
      <div className="text-center">
        <p className="mb-4 text-sm text-muted">{adult && !adultPageEnabled ? 'H 分页已关闭' : '点播源不符合当前分类'}</p>
        {returnToMine || <Link href={adult && adultPageEnabled ? returnPath : '/'} className="btn-primary">返回{adult && adultPageEnabled ? ' H' : '首页'}</Link>}
      </div>
    </div>;
  }

  if (!source) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center max-w-md">
          <h1 className="text-content font-medium mb-2">点播源不存在</h1>
          <p className="text-sm text-muted mb-4">
            {lanVod.active ? '请在 Mac 的「设置 → 点播源」检查该来源是否启用。'
              : <>该视频来自点播源「{sourceKey}」，但它可能已被删除。请在设置中重新添加后重试。</>}
          </p>
          {returnToMine || <Link href={buildCatalogUrl(videoKind)} className="btn-primary">返回{RECOMMEND_CATEGORIES.find((category) => category.id === videoKind)?.label || '首页'}</Link>}
        </div>
      </div>
    );
  }

  return (
    <div className="watch-page">
      <header className={desktopMedia ? 'watch-header mac-content-toolbar' : 'watch-header'}>
        <div className="watch-navigation"><BackButton kind={adult ? 'adult' : videoKind} returnPath={returnPath} /><HomeButton /></div>
        <div className="watch-heading"><h1 title={videoTitle}>{videoTitle}</h1><div className="watch-subtitle"><strong>{currentEpisodeLabel || (episodes.length ? `第 ${currentIndex + 1} 集` : '正在准备播放')}</strong><span>{automatic ? '自动优选' : '手动选择'} · {qualityLabel(store.qualityMap[qualityKey(sourceKey, vodId)]?.height) || '画质检测中'} · {source.name}</span></div></div>
        <div className="watch-tools">
          {!adult && <FollowButton item={{ ...animeIdentity, title: videoTitle, year: searchParams.get('year') || detailQuery.data?.videoInfo.year, cover: detailQuery.data?.videoInfo.cover, kind: videoKind }} availability={detailQuery.data ? availabilityFromDetail(detailQuery.data, { sourceKey, sourceName: source.name, sourceUrl: source.url, vodId, name: videoTitle, year: detailQuery.data.videoInfo.year }, videoKind) : undefined} />}
          {!adult && <FriendShareButton draft={(() => {
            const work = friendWork({ title: videoTitle, kind: videoKind, year: searchParams.get('year') || detailQuery.data?.videoInfo.year,
              cover: detailQuery.data?.videoInfo.cover });
            return work && { work, status: 'watching' as const };
          })()} />}
          <FollowNav />
          {desktopMedia && <details ref={moreRef} className="topbar-more watch-more" data-player-shortcut-guard>
            <summary aria-label="更多功能" data-tooltip="更多功能"><span aria-hidden>•••</span></summary>
            <div className="topbar-menu watch-more-menu" role="group" aria-label="更多功能选项">
              <ServerControl menu onOpen={closeMoreMenu} />
              <UpdateNav menu onOpen={closeMoreMenu} />
              {currentUrl && playbackFormat(currentUrl) === 'hls' && <button type="button" className="topbar-menu-action" onClick={() => {
                if (!currentUrl) return;
                enqueueDownload({ sourceKey, url: currentUrl, title: `${videoTitle}${episodes.length > 1 ? ` ${currentEpisodeLabel || `第${currentIndex + 1}集`}` : ''}`, format: 'MP4' });
                closeMoreMenu();
              }}><Icon name="download" />下载本集</button>}
            </div>
          </details>}
        </div>
      </header>
      <main className={`watch-workspace${sidebarVisible && !compact ? ' has-sidebar' : ''}`}>
        <section className="watch-viewing-area" aria-label="视频播放">
          <div className="watch-video-frame">
            {currentReference && !playbackQuery.isError && (!hgReference || currentUrl) ? (
                <PlayerShell
                  onAudioStatus={setAudioStatus}
                  onOverlayTarget={setOverlayTarget}
                  onExpandedChange={value => { setExpanded(value); setPlayerPanel(null); setSwitchOpen(false); setSkipPanelOpen(false); }}
                  playbackRate={playbackRate}
                  initialMuted={adult && adultMuted}
                  onMutedChange={adult ? setAdultMuted : undefined}
                  rateMenuOpen={playerPanel === 'rate'}
                  onOpenRate={() => { setSwitchOpen(false); setSkipPanelOpen(false); setPlayerPanel(previous => previous === 'rate' ? null : 'rate'); }}
                  onOpenEpisodes={openEpisodes}
                  onOpenSources={openSources}
                  onOpenSettings={() => { setSwitchOpen(false); setSkipPanelOpen(false); setPlayerPanel(previous => previous === 'settings' ? null : 'settings'); }}
                  panelOpen={!!playerPanel || switchOpen || skipPanelOpen}
                  sourceKey={sourceKey}
                  url={playbackUrl(currentUrl)}
                  // hg 的 CDN 鉴权在 auth_key 查询串里；浏览器再带 x-cdn-auth 会触发预检，CDN 对 OPTIONS 返回 403。
                  title={videoTitle}
                  adFilter={store.adFilter}
                  autoplayNext={store.autoplayNext}
                  skipMark={skipMark}
                  autoSkipSegments={store.autoSkipSegments}
                  pendingStart={pendingStart}
                  onPendingStart={setPendingStart}
                  onPlayerApi={(api) => { playerApiRef.current = api; }}
                  onRecordSegment={handleRecordSegment}
                  episodeKey={`${sourceKey}:${vodId}:${currentIndex}`}
                  cacheIdentity={desktopMedia ? { sourceKey, vodId, title: videoTitle, year: searchParams.get('year') || detailQuery.data?.videoInfo.year, pic: detailQuery.data?.videoInfo.cover, isAdult: adult } : undefined}
                  nextUrl={desktopMedia && !hgReference && currentIndex + 1 < episodes.length && !isAnimeEpisodeReference(episodes[currentIndex + 1]) ? playbackUrl(episodes[currentIndex + 1]) : undefined}
                  nextEpisodeKey={desktopMedia && currentIndex + 1 < episodes.length ? `${sourceKey}:${vodId}:${currentIndex + 1}` : undefined}
                  getRestorePosition={getRestorePosition}
                  onTimeUpdate={handleProgress}
                  onPause={handleProgress}
                  onEnded={handleEnded}
                  onRefreshPlayback={refreshPlayback}
                  onCancelSourceSwitch={autoSource.cancel}
                  onRequestSwitchSource={automatic ? autoSource.recover : () => setSwitchOpen(true)}
                  hasPrevEpisode={currentIndex > 0}
                  hasNextEpisode={episodes.length > 0 && currentIndex < episodes.length - 1}
                  onPrevEpisode={() => goEpisode(currentIndex - 1)}
                  onNextEpisode={() => goEpisode(currentIndex + 1)}
                  onQuality={(height) => {
                    // 播放实测是最权威的画质来源，回写后搜索列表里该「源 + 影片」直接显示
                    if (!sourceKey || !vodId) return;
                    useAppStore.getState().setQuality({
                      [qualityKey(sourceKey, vodId)]: { height, from: 'play', timestamp: Date.now() },
                    });
                  }}
                />
            ) : <div className="watch-player-empty">{(detailQuery.isLoading || (needsResolution && playbackQuery.isPending) || (hgReference && hgPlaybackQuery.isPending)) ? <Spinner size="lg" /> : <p>{detailQuery.isError || playbackQuery.isError || hgPlaybackQuery.isError ? '视频加载失败，请尝试其他资源' : '无可用播放地址'}</p>}<button type="button" className="btn-ghost" onClick={openSources}>选择播放源</button></div>}
            {overlayTarget && hOrigin && hSection && !expanded && !playerPanel && !switchOpen && !skipPanelOpen && createPortal(
              <div className="adult-player-tools" role="group" aria-label="H 播放工具">
                <AdultFavoriteButton item={hOrigin} section={hSection} candidates={hItem ? [hItem] : undefined} variant="rail" />
              </div>, overlayTarget)}
          </div>
          {autoSource.message && <p role="status" className="watch-source-status">{autoSource.message}</p>}
        </section>
        {sidebarVisible && !compact && <aside className="watch-sidebar" aria-label="选集栏"><header className="player-panel-heading"><h2>选集</h2><button type="button" onClick={toggleSidebar} aria-label="收起选集栏" data-tooltip="收起选集栏"><Icon name="close" /></button></header><div className="watch-sidebar-body">{episodeList}</div><p className="watch-sidebar-help">空格播放 / 暂停 · ← → 快进退<br />Alt + ← → 上下集 · F 全屏</p></aside>}
      </main>
      {overlayTarget ? createPortal(playbackPanels, overlayTarget) : playbackPanels}
    </div>
  );
}

function BackButton({ kind, returnPath }: { kind: FollowKind | 'adult'; returnPath: string }) {
  const router = useRouter();
  const category = RECOMMEND_CATEGORIES.find((category) => category.id === kind);
  const following = useFollowingPlayback();
  const mine = following.target === '/watch';
  const label = mine ? '返回我的' : `返回${kind === 'adult' ? ' H' : category?.label || '首页'}`;
  return (
    <button
      className="p-2 -ml-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      onClick={mine ? following.finish : () => router.replace(kind === 'adult' ? returnPath : buildCatalogUrl(kind), { scroll: kind !== 'adult' })}
      aria-label={label}
      data-tooltip={label}
      data-tooltip-align="start"
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
      </svg>
    </button>
  );
}

/** 首页按钮：直达首页，避免从外链进入时逐级 back */
function HomeButton() {
  return (
    <Link
      href="/"
      className="p-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      aria-label="回首页"
      data-tooltip="回首页"
    >
      <Icon name="home" className="w-5 h-5" />
    </Link>
  );
}
