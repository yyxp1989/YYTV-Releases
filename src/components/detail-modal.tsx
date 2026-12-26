'use client';
import { lockBodyScroll } from '@/lib/body-scroll-lock';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { knownMediaKind } from '@/lib/history-catalog';
import { NO_MATCHING_VOD_SOURCES } from '@/lib/vod-source-tags';
import { sourceSupportsKind, sourcesForKind } from '@/lib/source-policy';
import { useLanVodSources } from './use-vod-sources';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceConfig, VideoDetail, VideoInfo } from '@/lib/types';
import { aggregateResults, catalogYear, matchingCandidates, sameTitle, type AggregatedGroup } from '@/lib/catalog';
import { choosePlayback, enabledPlaybackSources, NoPlayableEpisodeError, playbackCandidateKey, savePlaybackContext, tryAnimeSourceSearch } from '@/lib/auto-playback';
import { buildWatchUrl, formatTime } from '@/lib/utils';
import { captureAdultBrowsePosition } from '@/lib/adult-navigation';
import { adultSectionOf, displayAdultTags, hasAdultCatalogMetadata, type AdultSection } from '@/lib/adult-catalog';
import { adultAnimeSourceEpisodes, animeSeriesPlaybackLinks, animeUnboundEpisodes, animePlaybackLinks, readAnimePlaybackLinks, type AnimePlaybackLink } from '@/lib/adult-anime-links';
import { adultContentMatcher } from '@/lib/adult-content-filters';
import { adultItemId, adultItemSource, adultLibrary } from '@/lib/adult-library';
import { splitAdultAnimeTitle } from '@/lib/adult-anime-episode';
import { confirmedAdultAnimeEpisodes, manualAdultPlaybackIndex } from '@/lib/adult-manual-playback';
import { adultMetadataLabel, adultMetadataCover, applyAdultMetadata, numberedMovieMetadata, type AdultMetadataCandidate } from '@/lib/adult-metadata';
import { movieNumberQuery } from '@/lib/adult-movie-number';
import { belongsToHSection, sourceSupportsHSection } from '@/lib/adult-source-policy';
import { isHgEpisodeReference } from '@/lib/hg-episode-reference';
import { isHgSource } from '@/lib/hg-source';
import { formatRemarks } from '@/lib/remarks';
import { SmartImage } from './smart-image';
import { useAppStore, resolveSource, vodSourceAvailability } from '@/lib/store';
import { useToast } from './toast';
import { cn } from '@/lib/utils';
import { addSearchHistory, findFollow, findManualWatch, setManualWatch } from '@/lib/db';
import { achievementTags } from '@/lib/achievements';
import { recordAchievementWork } from '@/lib/achievement-storage';
import { friendWork, recordFriendsCompletion } from '@/lib/friends';
import { FriendShareButton } from './friends-panel';
import { manualWatchEpisodeNumbers } from '@/lib/manual-watched';
import { copyToClipboard } from '@/lib/clipboard';
import { EmptyState, ErrorState, Spinner } from './states';
import { useFocusTrap } from './use-focus-trap';
import { Icon } from './icon';
import { FollowButton } from './follow-button';
import { AdultFavoriteButton } from './adult-favorite-button';
import { AdultMetadataEditor } from './adult-metadata-editor';
import { AdultSourcePoster } from './adult-source-poster';
import { AdultSourceInfoDialog } from './adult-source-info-dialog';
import type { RecommendItem, RecommendKind } from '@/lib/recommend-catalog';
import { availabilityFromDetail, inferFollowKind, isPreviewLabel } from '@/lib/following';
import { withEpisodeMetadata } from '@/lib/follow-episodes';
import { animeSearchAliases, animeTitleKey } from '@/lib/season-title';
import { actorPlaybackCandidates } from '@/lib/actor-search-model';
import { castNames } from '@/lib/actor-identity';
import { javDbTagByKey } from '@/lib/javdb-tag-directory';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';
import { useDesktopMedia } from './use-desktop-media';
import { useLanAdultCatalog, useLanAdultLibrary } from './lan-adult-library';

interface DetailProgress {
  stage: string;
  completed: number;
  total: number;
  activity?: string;
}

/**
 * 详情弹窗：影片资料、播放入口及剧集目录。
 * 剧集点击 → /watch 路由（URL 携带定位参数，可分享、可后退）。
 */

export function DetailModal({ item: initialItem, candidates, lookupTitle, recommendation, catalogKind, hSection, sources, automatic = true, savedCatalog = false, boundEpisode, boundMetadata, verifiedCatalogTags, navigationKey, onClose, onPlaybackStart, onActorOpen, onAnimeRelatedOpen }: {
  item: SearchResultItem | null;
  candidates?: SearchResultItem[];
  lookupTitle?: string;
  recommendation?: RecommendItem;
  catalogKind?: RecommendKind | 'adult';
  hSection?: AdultSection;
  sources?: SourceConfig[];
  automatic?: boolean;
  savedCatalog?: boolean;
  boundEpisode?: number;
  boundMetadata?: AdultMetadataCandidate;
  verifiedCatalogTags?: string[];
  navigationKey?: string;
  onClose: () => void;
  onPlaybackStart?: () => void;
  onActorOpen?: (name: string) => void;
  onAnimeRelatedOpen?: (item: SearchResultItem, link: AnimePlaybackLink) => void;
}) {
  const store = useAppStore();
  const mediaKind = recommendation?.kind || catalogKind || knownMediaKind(inferFollowKind(initialItem?.typeName));
  const inAdult = mediaKind === 'adult';
  const animeLookup = mediaKind === 'anime' && !savedCatalog && !recommendation?.releaseYears;
  const lanLibrary = useLanAdultLibrary();
  const lanVod = useLanVodSources(Boolean(initialItem || lookupTitle) && !inAdult);
  const sharedSources = (inAdult ? lanLibrary.active : lanVod.active) ? sources : undefined;
  const router = useRouter();
  const pathname = usePathname();
  const view = JSON.stringify([pathname, navigationKey]);
  const previousView = useRef(view);
  const { toast } = useToast();
  const [resolvedItem, setResolvedItem] = useState<SearchResultItem | null>(null);
  const [pool, setPool] = useState<SearchResultItem[]>([]);
  const [manualItem, setManualItem] = useState<SearchResultItem | null>(null);
  const [autoEnabled, setAutoEnabled] = useState(automatic);
  const [versions, setVersions] = useState<AggregatedGroup[]>([]);
  const [version, setVersion] = useState('');
  const [selecting, setSelecting] = useState<number | null>(null);
  const [savingWatched, setSavingWatched] = useState(false);
  const selectingRef = useRef(false);
  const selectionAbort = useRef<AbortController | null>(null);
  const open = Boolean(initialItem || lookupTitle);
  const missingSavedSource = savedCatalog && !candidates?.some(item => sources?.some(source => source.key === item.sourceKey));
  const item: SearchResultItem = resolvedItem || initialItem || { name: lookupTitle || '', sourceKey: '', sourceName: '', vodId: '' };
  const [detail, setDetail] = useState<VideoDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<DetailProgress | null>(null);
  const [error, setError] = useState('');
  const [reversed, setReversed] = useState(false);
  const [streamedSynopsis, setStreamedSynopsis] = useState<string>();
  // 手动换源或重试目录时保留已确认的资料，避免整张详情突然消失。
  const [summaryInfo, setSummaryInfo] = useState<VideoInfo | null>(null);
  const [retry, setRetry] = useState(0);
  const [sourcePreview, setSourcePreview] = useState(false);
  const [animeMatchOpen, setAnimeMatchOpen] = useState(false);
  const matchButton = useRef<HTMLButtonElement>(null);
  const closeAnimeMatch = () => {
    setAnimeMatchOpen(false);
    requestAnimationFrame(() => (matchButton.current ?? panelRef.current)?.focus({ preventScroll: true }));
  };
  const sourceTitleButton = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const desktop = useDesktopMedia();
  // 从「我的」打开的详情需要盖在关注弹窗上方。
  const catalogPopup = desktop && !onPlaybackStart;

  useFocusTrap(open && !sourcePreview && !animeMatchOpen, panelRef);
  useLayoutEffect(() => {
    const changed = previousView.current !== view;
    previousView.current = view;
    if (open && changed) onClose();
  }, [open, onClose, view]);

  useLayoutEffect(() => {
    if (!open || !catalogPopup) return;
    const titlebar = document.querySelector('.mac-titlebar');
    const overlay = panelRef.current?.parentElement;
    if (!titlebar || !overlay) return;
    const align = () => { overlay.style.top = `${titlebar.getBoundingClientRect().height}px`; };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(titlebar);
    return () => observer.disconnect();
  }, [open, catalogPopup]);

  useLayoutEffect(() => {
    if (!open || !catalogPopup) return;
    const closeFromTitlebar = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.mac-titlebar')) onClose();
    };
    window.addEventListener('click', closeFromTitlebar, true);
    return () => window.removeEventListener('click', closeFromTitlebar, true);
  }, [open, catalogPopup, onClose]);

  useEffect(() => {
    if (open) return lockBodyScroll();
  }, [open]);

  useEffect(() => {
    setVersion(''); setManualItem(null); setAutoEnabled(automatic); setPool([]);
    setSummaryInfo(null); setReversed(false); setSourcePreview(false); setAnimeMatchOpen(false);
  }, [initialItem?.sourceKey, initialItem?.vodId, lookupTitle, automatic]);

  useEffect(() => {
    if (!open || missingSavedSource) {
      setDetail(null); setResolvedItem(null); setError(''); setPool([]); setLoading(false); return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const searchSources = sourcesForKind(sources || [], mediaKind);
    if (!searchSources.length && lanVod.pending) {
      setLoading(true); setError(''); setProgress(null); return;
    }
    if (!searchSources.length && lanVod.error) {
      setLoading(false); setError('暂时无法读取 Mac 上的点播源'); return;
    }
    const eligibleKeys = new Set(searchSources.map(source => source.key));
    const sourceFor = (candidate: SearchResultItem) => sharedSources
      ? adultItemSource(sharedSources, candidate)
      : resolveSource(useAppStore.getState(), candidate.sourceKey, { url: candidate.sourceUrl, name: candidate.sourceName });
    const isEligible = (candidate: SearchResultItem, keys = eligibleKeys) => {
      if (sources && !keys.has(candidate.sourceKey)) return false;
      const source = sourceFor(candidate);
      return !!source && (hSection ? sourceSupportsHSection(source, hSection) &&
        ((savedCatalog && !candidate.typeId && !candidate.typeName) || belongsToHSection(candidate, source, hSection)) : sourceSupportsKind(source, mediaKind));
    };
    const synopsisYear = recommendation?.year || initialItem?.year;
    let finished = false;
    const report = (value: DetailProgress) => {
      if (!signal.aborted && !finished) setProgress(value);
    };
    let lookupFailed = false;
    const lookup = async (title: string, stage: string, includeBackups = false, availableSources = searchSources) => {
      const total = availableSources.length;
      const checked = new Set<string>();
      report({ stage, completed: 0, total });
      const request = (requestSignal: AbortSignal) => api.search(title, availableSources, store.yellowFilter, {
        signal: requestSignal, kind: mediaKind, includeBackups, hSection,
        onSource: outcome => {
          const source = availableSources.find(source => source.key === outcome.sourceKey);
          if (!source) return;
          checked.add(source.key);
          report({ stage, completed: checked.size, total, activity: `刚查完 ${source.name}` });
          if (synopsisYear && !signal.aborted) {
            const match = outcome.list.find(candidate => candidate.year === synopsisYear && candidate.desc && sameTitle(candidate.name, lookupTitle || initialItem?.name || ''));
            if (match) setStreamedSynopsis(previous => previous || match.desc);
          }
        },
      });
      const result = animeLookup ? await tryAnimeSourceSearch(request, signal) : await request(signal);
      if (!result) lookupFailed = true;
      return result?.list ?? [];
    };
    setLoading(true); setProgress(null); setError(''); setDetail(null); setResolvedItem(null); setVersions([]); setStreamedSynopsis(undefined);
    void (async () => {
      try {
        let matches = (candidates || (initialItem ? [initialItem] : [])).filter(candidate => isEligible(candidate));
        const originalTitle = lookupTitle || initialItem?.name;
        const title = savedCatalog || (!lookupTitle && matches.length) ? undefined : originalTitle;
        if (title && !searchSources.length && !matches.length) throw new Error(NO_MATCHING_VOD_SOURCES);
        const aliases = originalTitle && animeLookup && automatic && !manualItem && !version
          ? animeSearchAliases(originalTitle, recommendation?.titleAliases) : [];
        const match = (list: SearchResultItem[], query = title) => recommendation?.releaseYears ? actorPlaybackCandidates(list, recommendation)
          : matchingCandidates(list, query || '', synopsisYear);
        if (title) {
          try {
            const result = await lookup(title, '查找播放源');
            matches = [...new Map([...match(result), ...match(matches)].map(candidate => [playbackCandidateKey(candidate), candidate])).values()];
            if (!animeLookup && !matches.length && recommendation?.titleAliases?.length) {
              for (const alias of recommendation.titleAliases.slice(0, 2)) {
                const alternate = await lookup(alias, '按别名查找播放源');
                matches = match(alternate, alias); if (matches.length) break;
              }
            }
          } catch { controller.signal.throwIfAborted(); if (!matches.length) throw new Error('点播源暂时无法查询，请稍后重试'); }
        }
        signal.throwIfAborted();
        const hasPreferredSources = searchSources.some(source => source.preferred === true);
        if (!inAdult && hasPreferredSources && automatic && !manualItem && !lookupTitle && initialItem && !matches.some(candidate => sourceFor(candidate)?.preferred === true)) {
          try {
            const result = await lookup(initialItem.name, '查找优先源');
            const fresh = matchingCandidates(result, initialItem.name, recommendation?.year || initialItem.year);
            matches = [...new Map([...fresh, ...matches].map(candidate => [`${candidate.sourceKey}:${candidate.vodId}`, candidate])).values()];
          } catch { controller.signal.throwIfAborted(); }
        }
        matches = matches.filter(candidate => isEligible(candidate));
        let searchedBackups = false;
        if (!matches.length && title && hasPreferredSources) {
          matches = match(await lookup(title, '查找其他已绑定的源', true)).filter(candidate => isEligible(candidate));
          searchedBackups = true;
        }
        const nextAlias = async (seen: Set<string>, available = searchSources) => {
          const keys = new Set(available.map(source => source.key));
          for (let alias = aliases.shift(); alias; alias = aliases.shift()) {
            signal.throwIfAborted();
            const alternate = await lookup(alias, '按别名查找播放源 · ' + alias, true, available);
            const fresh = match(alternate, alias).filter(candidate =>
              isEligible(candidate, keys) && !seen.has(playbackCandidateKey(candidate)));
            if (fresh.length) return fresh;
          }
          return [];
        };
        if (!matches.length && aliases.length) {
          matches = await nextAlias(new Set());
          searchedBackups = true;
        }
        signal.throwIfAborted();
        const groups = savedCatalog ? [] : aggregateResults(matches, {
          separateSameSourceTitles: inAdult,
          titleKey: animeLookup ? candidate => animeTitleKey(candidate.name) : undefined,
        });
        if (groups.length > 1 && !version) { setVersions(groups); return; }
        const selected = version ? groups.find((group) => group.key === version) : groups[0];
        const list = savedCatalog ? matches : selected?.items || [];
        if (!list.length) throw new Error(lookupFailed ? '点播源暂时无法查询，请稍后重试'
          : '所选点播源暂未找到这部影片，请尝试其他片名或点播源');
        setPool(list);
        const selectedManual = manualItem && isEligible(manualItem) && list.some(candidate => candidate.sourceKey === manualItem.sourceKey && candidate.vodId === manualItem.vodId) ? manualItem : null;
        const candidateSynopsis = (selectedManual ? [selectedManual] : list).find(candidate => candidate.desc)?.desc;
        if (candidateSynopsis) setStreamedSynopsis(candidateSynopsis);
        // 目录先从少量候选中取回；播放时另行验证所选集的真实分片。
        const directoryCandidates = selectedManual ? [selectedManual] : [...list];
        let checked = 0;
        for (let offset = 0; offset < directoryCandidates.length;) {
          signal.throwIfAborted();
          const batch = new AbortController();
          const directorySignal = AbortSignal.any([signal, batch.signal]);
          let graceTimer: ReturnType<typeof setTimeout> | undefined;
          const pending = new Set(directoryCandidates.slice(offset, offset + 3));
          offset += pending.size;
          const updateDirectoryProgress = () => {
            const names = [...new Set(Array.from(pending, candidate => candidate.sourceName).filter(Boolean))];
            report({
              stage: '读取选集目录', completed: checked, total: directoryCandidates.length,
              activity: names.length ? `正在读取 ${names.join('、')}` : undefined,
            });
          };
          updateDirectoryProgress();
          try {
            const found: { candidate: SearchResultItem; info: VideoDetail }[] = [];
            const jobs = Array.from(pending, async candidate => {
              try {
                const source = sourceFor(candidate);
                if (!source) throw new Error('源不存在');
                const info = await api.detail(candidate.vodId, source, directorySignal, mediaKind, false, hSection);
                const legacy = savedCatalog && !candidate.typeId && !candidate.typeName;
                if (!info.episodes.length || (!legacy && !sameTitle(info.videoInfo.title || candidate.name, candidate.name))) throw new Error('无匹配的剧集');
                const playable = legacy ? { ...candidate, name: info.videoInfo.title || candidate.name,
                  typeId: info.videoInfo.typeId, typeName: info.videoInfo.typeName, year: info.videoInfo.year } : candidate;
                const entry = { candidate: playable, info }; found.push(entry); return entry;
              } finally {
                pending.delete(candidate);
                checked++;
                updateDirectoryProgress();
              }
            });
            await Promise.any(jobs);
            await Promise.race([Promise.allSettled(jobs), new Promise((resolve) => { graceTimer = setTimeout(resolve, 250); })]);
            const result = found.sort((a, b) => b.info.episodes.length - a.info.episodes.length)[0];
            if (!controller.signal.aborted) {
              setResolvedItem(result.candidate); setDetail(result.info); setSummaryInfo(result.info.videoInfo);
              if (savedCatalog) setPool(list.map(candidate => playbackCandidateKey(candidate) === playbackCandidateKey(result.candidate) ? result.candidate : candidate));
            }
            return;
          } catch { if (signal.aborted) return; }
          finally { clearTimeout(graceTimer); batch.abort(); }
          if (offset >= directoryCandidates.length && automatic && !savedCatalog && !selectedManual && hSection !== 'short') {
            const title = selected?.name || directoryCandidates[0].name;
            const year = selected?.year || synopsisYear;
            const seen = new Set(directoryCandidates.map(playbackCandidateKey));
            const fallbackSources = sharedSources ?? enabledPlaybackSources(mediaKind, hSection);
            const fallbackKeys = new Set(fallbackSources.map(source => source.key));
            let extra: SearchResultItem[] = [];
            if (!searchedBackups) {
              searchedBackups = true;
              const all = await lookup(title, '补查播放源', true, fallbackSources);
              extra = matchingCandidates(all, title, year).filter(candidate =>
                isEligible(candidate, fallbackKeys) && !seen.has(playbackCandidateKey(candidate)));
            }
            if (!extra.length && !version && aliases.length) extra = await nextAlias(seen, fallbackSources);
            directoryCandidates.push(...extra);
            if (extra.length) setPool([...directoryCandidates]);
          }
        }
        throw new Error('暂时无法获取剧集目录，请稍后重试或换源');
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '获取详情失败');
      } finally {
        finished = true;
        if (!signal.aborted) setLoading(false);
      }
    })();
    return () => { controller.abort(); selectionAbort.current?.abort(); };
  }, [open, missingSavedSource, savedCatalog, initialItem, candidates, lookupTitle, recommendation, sources, sharedSources, lanVod.pending, lanVod.error, store.yellowFilter, mediaKind, hSection, inAdult, animeLookup, version, manualItem, retry, automatic]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || animeMatchOpen) return;
      if (catalogPopup && Array.from(document.querySelectorAll('[aria-modal="true"], [role="alertdialog"]')).some(modal => modal !== panelRef.current)) return;
      onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose, catalogPopup, animeMatchOpen]);

  const ratings = useAutoRecommendRatings(recommendation ? [recommendation] : [], open);
  const ratedRecommendation = ratings.items[0] || recommendation;
  const info = detail?.videoInfo || summaryInfo;
  const section = inAdult ? hSection ?? adultSectionOf(initialItem ?? item) : undefined;
  const richCatalog = hasAdultCatalogMetadata(section);
  const metadataId = open && richCatalog && item.vodId ? adultItemId(section, item) : undefined;
  const savedMetadata = useLiveQuery(async () => metadataId ? adultLibrary.metadata.get(metadataId) : undefined, [metadataId]);
  const metadataRecord = savedMetadata?.id === metadataId ? savedMetadata : undefined;
  const localAnimeLinks = useLiveQuery(async () => open && section === 'anime' && metadataId
    ? readAnimePlaybackLinks() : undefined, [open, section, metadataId]);
  const sharedAnime = useLanAdultCatalog(open && section === 'anime').data?.anime;
  const animeLinks = useMemo(() => sharedAnime ? animePlaybackLinks(sharedAnime)
    : section === 'anime' && lanLibrary.data?.animeLinks.length
      ? new Map([...(localAnimeLinks ?? []), ...lanLibrary.data.animeLinks]) : localAnimeLinks,
  [sharedAnime, section, lanLibrary.data?.animeLinks, localAnimeLinks]);
  const currentAnimeLinks = metadataId ? animeLinks?.get(metadataId) : undefined;
  const isBlocked = adultContentMatcher(store.adultContentFilters);
  const visibleAnimeLinks = currentAnimeLinks?.filter(({ match }) =>
    !isBlocked({ name: match.title, cmsMetadata: { tags: match.tags } }));
  const match = boundMetadata ?? visibleAnimeLinks?.[0]?.match ?? (metadataRecord?.state === 'bound' ? metadataRecord.match : undefined);
  const movieMetadata = section === 'movie' ? numberedMovieMetadata(match) : undefined;
  const displayInfo = applyAdultMetadata({
    ...item, pic: info?.cover || item.pic, desc: info?.desc || item.desc,
    actor: info?.actor || item.actor, year: info?.year || item.year, totalEpisodes: info?.totalEpisodes || item.totalEpisodes,
    cmsMetadata: { ...item.cmsMetadata, ...info?.cmsMetadata },
  }, match, richCatalog ? section : undefined);
  const displayTitle = savedCatalog ? match?.title || displayInfo.name : displayInfo.name;
  const synopsisYear = recommendation?.year || initialItem?.year;
  const synopsisIdentity = {
    title: recommendation?.title || initialItem?.name || lookupTitle || '',
    originalTitle: recommendation?.originalTitle,
    year: synopsisYear && /^(?:18|19|20)\d{2}$/.test(synopsisYear) ? synopsisYear : undefined,
    doubanId: recommendation?.doubanId,
    bangumiId: recommendation?.bangumiId,
  };
  const querySynopsis = !inAdult && !!synopsisIdentity.title && !!(synopsisIdentity.year || synopsisIdentity.doubanId || synopsisIdentity.bangumiId);
  const catalogSynopsis = useQuery({
    queryKey: ['catalog-synopsis', synopsisIdentity],
    queryFn: ({ signal }) => api.synopsis(synopsisIdentity, signal),
    enabled: open && querySynopsis,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const synopsisPending = querySynopsis && catalogSynopsis.isPending && catalogSynopsis.fetchStatus !== 'paused';
  const animeSynopsis = section === 'anime' ? match?.synopsis : undefined;
  const synopsis = catalogSynopsis.data?.synopsis || (!synopsisPending ? animeSynopsis || displayInfo.desc || streamedSynopsis : undefined);
  const synopsisProvider = catalogSynopsis.data?.provider === 'bangumi' ? 'Bangumi' : catalogSynopsis.data?.provider === 'douban' ? '豆瓣'
    : (animeSynopsis || match?.synopsis && !info?.desc && !item.desc) && match ? match.synopsisProvider || adultMetadataLabel(match.provider) : '点播源';
  const followIdentity = { titleAliases: animeLookup && recommendation
    ? animeSearchAliases(recommendation.title, [item.name, ...(recommendation.titleAliases ?? [])]) : undefined, title: recommendation?.title || item.name, year: recommendation?.year || info?.year || item.year, kind: recommendation?.kind || inferFollowKind(info?.typeName || item.typeName), cover: recommendation?.cover || info?.cover || item.pic, doubanId: recommendation?.doubanId, bangumiId: recommendation?.bangumiId };
  const followed = useLiveQuery(() => open && !inAdult ? findFollow(followIdentity) : undefined, [open, inAdult, followIdentity.title, followIdentity.year, followIdentity.kind, followIdentity.doubanId, followIdentity.bangumiId]);
  const versionYear = catalogYear(version.split('|')[1]);
  const originalYear = catalogYear(recommendation?.year || initialItem?.year);
  const sameVersion = !versionYear || !originalYear || versionYear === originalYear;
  const watchIdentity = {
    title: recommendation?.title || initialItem?.name || lookupTitle || '',
    year: versionYear || originalYear,
    kind: inAdult ? undefined : mediaKind,
    doubanId: sameVersion ? recommendation?.doubanId : undefined,
    bangumiId: sameVersion ? recommendation?.bangumiId : undefined,
    titleAliases: sameVersion ? recommendation?.titleAliases : undefined,
    sourceKey: sameVersion ? initialItem?.sourceKey : undefined,
    vodId: sameVersion ? initialItem?.vodId : undefined,
  };
  const watchKey = JSON.stringify(watchIdentity);
  const watchState = useLiveQuery(async () => open && !inAdult && watchIdentity.title
    ? { key: watchKey, mark: await findManualWatch(watchIdentity) } : null, [open, inAdult, watchKey]);
  const episodeMetadata = useQuery({
    queryKey: ['follow-episodes', followIdentity.title, followIdentity.year, followIdentity.kind, followIdentity.doubanId],
    queryFn: ({ signal }) => api.followEpisodes(followIdentity, signal),
    enabled: open && !inAdult && !!followIdentity.title && !!followIdentity.year && followIdentity.kind !== 'movie',
    staleTime: 86400000, gcTime: 86400000, retry: false,
  });
  if (!open) return null;

  const collection = section === 'anime' && match ? splitAdultAnimeTitle(match.title).collection : undefined;
  // 已保存的合集绑定可能携带旧解析器写入的末尾集号。
  const fixedEpisode = collection ? undefined : boundEpisode;
  const fixedPlayback = !!collection || fixedEpisode !== undefined;
  const collectionDirectory = detail && collection ? confirmedAdultAnimeEpisodes(detail, collection, item.name) : undefined;
  const sourceAnimeDirectory = detail && section === 'anime' ? adultAnimeSourceEpisodes(detail, item.name) : [];
  const animeEpisodeList = sourceAnimeDirectory.length ? sourceAnimeDirectory : undefined;
  const boundIndex = detail && fixedEpisode !== undefined ? manualAdultPlaybackIndex(detail, fixedEpisode, item.name) : undefined;
  const detailAvailability = detail ? withEpisodeMetadata(availabilityFromDetail(detail, item, followIdentity.kind), episodeMetadata.data) : undefined;
  const episodeTotal = [episodeMetadata.data?.totalEpisodes, followed?.availability.totalEpisodes, detailAvailability?.totalEpisodes].find(total => total && total >= (detailAvailability?.latestEpisode || 0));
  const manualMark = watchState?.key === watchKey ? watchState.mark : null;
  const episodeNumbers = detail && detailAvailability?.state !== 'pv' ? manualWatchEpisodeNumbers(detail) : [];
  const episodeDirectory = animeEpisodeList ?? detail?.episodes.map((_, index) => ({ index, number: episodeNumbers[index] })) ?? [];
  const listedEpisodes = reversed ? [...episodeDirectory].reverse() : episodeDirectory;
  const metadataEpisode = splitAdultAnimeTitle(match?.title || '').episode;
  const highlightedEpisodes = new Set([fixedEpisode ?? metadataEpisode, ...(collection ?? [])]
    .filter((episode): episode is number => episode !== undefined));
  const availableEpisodeNumbers = episodeNumbers.filter((number): number is number => number !== undefined);
  const markedEpisodeNumbers = manualMark?.episodes ? new Set(manualMark.episodes) : undefined;
  const markedWatched = manualMark !== null && availableEpisodeNumbers.every(number => !markedEpisodeNumbers || markedEpisodeNumbers.has(number));
  const shareWork = !inAdult ? friendWork({ ...followIdentity, ...watchIdentity, cover: followIdentity.cover,
    imdbId: sameVersion ? recommendation?.imdbId : undefined }) : undefined;
  const waitingForIdentity = loading && !initialItem && !watchIdentity.year && !watchIdentity.doubanId && !watchIdentity.bangumiId;
  const toggleWatched = async () => {
    if (savingWatched || watchState?.key !== watchKey || waitingForIdentity) return;
    setSavingWatched(true);
    try {
      const reference = sameVersion && initialItem && initialItem.sourceKey ? initialItem : undefined;
      await setManualWatch({
        ...watchIdentity,
        kind: watchIdentity.kind || knownMediaKind(followIdentity.kind),
        cover: followIdentity.cover,
        reference,
      }, !markedWatched, availableEpisodeNumbers);
      if (!markedWatched && shareWork) {
        recordFriendsCompletion(shareWork);
        void recordAchievementWork({
          ...shareWork, tags: [...(ratedRecommendation?.genres || []), ...achievementTags(detail?.videoInfo.typeName)],
          imdbRating: sameVersion ? ratedRecommendation?.imdbRating : undefined,
          imdbVotes: sameVersion ? ratedRecommendation?.imdbVotes : undefined,
        }, 'manual').catch(() => {});
      }
    } catch {
      toast('暂时无法保存观看状态，请重试。', 'error');
    } finally {
      setSavingWatched(false);
    }
  };

  const play = async (index: number) => {
    if (!detail?.episodes[index] || selectingRef.current ||
      (fixedPlayback && !sourceAnimeDirectory.some(episode => episode.index === index))) return;
    selectingRef.current = true; setSelecting(index); setError('');
    const controller = new AbortController(); selectionAbort.current = controller;
    try {
      const store = useAppStore.getState();
      const source = sharedSources ? adultItemSource(sharedSources, item)
        : resolveSource(store, item.sourceKey, { url: item.sourceUrl, name: item.sourceName });
      let selected = { item, source, index, url: detail.episodes[index] };
      const targetLabel = detailAvailability?.state === 'pv' ? detail.episodeLabels?.[index] && isPreviewLabel(detail.episodeLabels[index]) ? detail.episodeLabels[index] : 'PV / 预告' : detail.episodeLabels?.[index];
      const canStartHg = inAdult && isHgSource(source) && isHgEpisodeReference(selected.url)
        && sourceSupportsHSection(source, hSection) && (sharedSources || vodSourceAvailability(store, source) === 'available')
        && pool.some(candidate => playbackCandidateKey(candidate) === playbackCandidateKey(item));
      if (!fixedPlayback && autoEnabled && (!canStartHg || pool.length > 1)) {
        try {
          selected = await choosePlayback(pool, { index, label: targetLabel, count: detail.episodes.length }, {
            signal: controller.signal, kind: mediaKind || knownMediaKind(followIdentity.kind), hSection, sources: sharedSources, title: item.name,
            titleAliases: animeLookup && sameVersion ? [
              ...(recommendation ? [recommendation.title, ...(recommendation.titleAliases ?? [])] : []),
              ...(initialItem ? [initialItem.name] : []),
            ] : undefined,
            year: versionYear || (recommendation?.releaseYears?.includes(item.year || '') ? item.year : followIdentity.year),
          });
        } catch (error) {
          // HG uses fresh playback addresses. A server probe miss must not block the exact episode already selected from its directory.
          if (!canStartHg || !(error instanceof NoPlayableEpisodeError)) throw error;
        }
      }
      if (controller.signal.aborted || !selected.source) return;
      const sp = new URLSearchParams(buildWatchUrl({ sourceKey: selected.item.sourceKey, vodId: selected.item.vodId, index: selected.index, title: selected.item.name, sourceUrl: selected.source.url, detail: selected.source.detail, episodeUrl: selected.url, kind: inAdult ? 'adult' : mediaKind ?? followIdentity.kind }).split('?')[1]);
      if (hSection) sp.set('hSection', hSection);
      sp.set('auto', autoEnabled && !fixedPlayback ? '1' : '0');
      const context = savePlaybackContext(inAdult && initialItem ? [initialItem, ...pool.filter(candidate =>
        playbackCandidateKey(candidate) !== playbackCandidateKey(initialItem))] : [selected.item, ...pool.filter(candidate =>
        playbackCandidateKey(candidate) !== playbackCandidateKey(selected.item))]);
      sp.set('context', context);
      if (inAdult && initialItem) sp.set('hOrigin', context);
      if (animeLookup && sameVersion && recommendation) {
        for (const alias of animeSearchAliases(selected.item.name, [recommendation.title, ...(recommendation.titleAliases ?? [])])) sp.append('alias', alias);
        if (recommendation.bangumiId) sp.set('bangumi', recommendation.bangumiId);
        if (recommendation.doubanId) sp.set('douban', recommendation.doubanId);
      }
      const year = item.year || (sameVersion ? recommendation?.year : undefined);
      if (year) sp.set('year', year);
      if (targetLabel) sp.set('episode', targetLabel);
      sp.set('count', String(detail.episodes.length));
      if (inAdult && pathname === '/adult') sp.set('returnTo', captureAdultBrowsePosition());
      if (!inAdult) void addSearchHistory(item.name).catch(() => {});
      onClose();
      onPlaybackStart?.();
      router.push(`/watch?${sp.toString()}`);
    } catch (err) {
      if (!controller.signal.aborted) toast(err instanceof Error ? err.message : '优选播放源失败', 'error');
    } finally { selectingRef.current = false; setSelecting(null); }
  };

  const copyLinks = async () => {
    if (!detail || (boundEpisode !== undefined && boundIndex === undefined)) return;
    const ok = await copyToClipboard(boundIndex === undefined ? detail.episodes.join('\n') : detail.episodes[boundIndex]);
    if (ok) toast('播放链接已复制', 'success');
    else toast('复制失败，请检查浏览器权限', 'error');
  };

  // 备注与卡片同源，同样归一化，避免同一部剧在两处显示不同文案
  const sourceRemarks = info?.remarks || item.remarks;
  const remarks = formatRemarks(section === 'anime' ? sourceRemarks?.normalize('NFKC') : sourceRemarks);
  const sameSource = !info || info.sourceKey === item.sourceKey;
  const catalogHg = sameSource ? item.hgMetadata : undefined;
  const detailHg = info?.hgMetadata;
  const favoriteItem = initialItem && info && sameSource && item.vodId === initialItem.vodId
    ? { ...initialItem, pic: info.cover || initialItem.pic, hgMetadata: detailHg || initialItem.hgMetadata }
    : initialItem;
  const hg = richCatalog && detailHg && catalogHg ? {
    ...catalogHg, ...detailHg, counts: { ...catalogHg.counts, ...detailHg.counts },
  } : detailHg ?? catalogHg;
  const catalogCms = richCatalog && sameSource ? item.cmsMetadata : undefined;
  const detailCms = richCatalog ? info?.cmsMetadata : undefined;
  const cms = richCatalog ? displayInfo.cmsMetadata ?? {} : {};
  const verifiedMatchTags = [
    ...(verifiedCatalogTags ?? []), ...(match?.tags ?? []),
    ...(match?.javDbTagKeys ?? []).flatMap(key => {
      const tag = javDbTagByKey(key);
      return tag ? [tag.label] : [];
    }),
  ];
  const rawTags = verifiedMatchTags.length ? verifiedMatchTags :
    [...(hg?.tags ?? []), ...(catalogHg?.tags ?? []), ...(cms.tags ?? []), ...(catalogCms?.tags ?? [])];
  const tags = inAdult ? displayAdultTags(rawTags) : [...new Set(rawTags)];
  const lastEpisodeDate = hg?.lastEpisodeDate ?? catalogHg?.lastEpisodeDate;
  const finishState = info?.isEnd ?? item.isEnd;
  const hgStatus = finishState === true ? '已完结' : finishState === false ? ['更新中', remarks].filter(Boolean).join(' · ') : remarks;
  const status = hg ? hgStatus : remarks || (section === 'anime' && finishState === true ? '已完结' : undefined);
  const counts = hg?.counts ?? catalogHg?.counts;
  const stats = [
    ['热度', counts?.popularity], ['播放', counts?.plays ?? catalogHg?.counts?.plays], ['点赞', counts?.likes],
    ['收藏', counts?.collections], ['评论', counts?.comments],
    ['浏览', cms.views], ['评分人数', cms.score !== undefined ? cms.scoreVotes : undefined],
  ].filter((row): row is [string, number] => typeof row[1] === 'number');
  const sourceScore = hg?.score ?? catalogHg?.score ?? cms.score;
  const animeSeason = section === 'anime' && match?.season
    ? ({ WINTER: '冬季', SPRING: '春季', SUMMER: '夏季', FALL: '秋季' } as Record<string, string>)[match.season] : undefined;
  const completedAnime = section === 'anime' && fixedEpisode === undefined ? /^全(\d+)集$/.exec(remarks ?? '') : null;
  const displayTotal = collection?.length ?? (section === 'anime' ? match?.episodes : undefined) ?? episodeTotal ??
    (hg || section === 'anime' ? displayInfo.totalEpisodes : undefined) ?? (completedAnime ? Number(completedAnime[1]) : undefined);
  const director = info?.director || cms.director;
  const metaRows = [
    (displayInfo.year || recommendation?.year) && ['年份', displayInfo.year || recommendation?.year],
    (info?.area || item.area || recommendation?.regions.join(' / ')) && ['地区', info?.area || item.area || recommendation?.regions.join(' / ')],
    (info?.typeName || item.typeName || recommendation?.genres.join(' / ')) && ['类型', info?.typeName || item.typeName || recommendation?.genres.join(' / ')],
    displayTotal && (section === 'anime' || followIdentity.kind !== 'movie') && ['总集数', `共 ${displayTotal} 集`],
    status && ['状态', status],
    section !== 'movie' && section !== 'anime' && cms.alternateTitle && cms.alternateTitle !== displayInfo.name && cms.alternateTitle !== item.name && ['别名', cms.alternateTitle],
    (movieMetadata?.number || section === 'anime' && match?.provider === 'javdb' && match.number) && ['番号', movieNumberQuery(match?.number || '')],
    cms.releaseDate && [section === 'anime' ? match?.provider === 'javdb' ? '发行日期' : '首播日期' : '上映日期', cms.releaseDate],
    animeSeason && match?.year && ['首播季度', match.year + ' 年' + animeSeason],
    cms.language && ['语言', cms.language],
    cms.duration && ['时长', cms.duration],
    cms.productionCompany && ['制作公司', cms.productionCompany],
    cms.series && ['系列', cms.series],
    hg?.author && ['创作者', hg.author],
    hg?.createdDate && ['收录日期', hg.createdDate],
    (lastEpisodeDate || cms.updatedDate) && ['最近更新', lastEpisodeDate || cms.updatedDate],
    hg?.durationSeconds && ['参考时长', formatTime(hg.durationSeconds)],
  ].filter(Boolean) as [string, string][];
  const firstFeatureIndex = detail?.episodeLabels?.findIndex((label) => !isPreviewLabel(label)) ?? 0;
  const namedFeatureIndex = detailAvailability?.state === 'feature' ? detail?.episodeLabels?.indexOf(detailAvailability.latestLabel || '') ?? -1 : -1;
  const primaryIndex = collection ? collectionDirectory?.[0]?.index
    : fixedEpisode !== undefined ? boundIndex
      : Math.max(0, namedFeatureIndex >= 0 ? namedFeatureIndex : firstFeatureIndex);
  const unavailableBinding = fixedPlayback && primaryIndex === undefined;
  const singleResource = !collection && episodeDirectory.length === 1 && !unavailableBinding;
  const primaryLabel = fixedEpisode !== undefined ? `播放第 ${fixedEpisode} 集` : collection ? '开始播放' :
    detailAvailability?.state === 'pv' ? '播放 PV / 预告' : followIdentity.kind === 'movie' ? '播放正片' : '开始播放';
  const rawCast = displayInfo.actor;
  const actors = onActorOpen ? castNames(movieMetadata?.cast?.length ? movieMetadata.cast.join('、') :
    [rawCast, item.actor, initialItem?.actor, ...pool.map(candidate => candidate.actor)].filter(Boolean).join('、')) : [];
  const metadataPoster = richCatalog && match ? adultMetadataCover(section, match.cover) : undefined;
  const posterUrls = Array.from(new Set([recommendation?.cover, savedCatalog ? metadataPoster : undefined,
    info?.cover, item.pic, initialItem?.pic, detailCms?.alternateCover, catalogCms?.alternateCover,
    displayInfo.pic, metadataPoster].filter(Boolean))) as string[];
  const sourceInfo = info?.sourceKey === item.sourceKey ? info : undefined;
  const sourceTitle = richCatalog && item.sourceKey && item.vodId ? sourceInfo?.title || item.name : undefined;
  const sourceTitleButtonContent = sourceTitle && <div><dt>片源原名</dt><dd>
    <button ref={sourceTitleButton} type="button" className="adult-source-original-title" aria-haspopup="dialog"
      onClick={() => setSourcePreview(true)}>{sourceTitle}</button>
  </dd></div>;
  const animeSourceStats = [
    ['片源集数', detail?.episodes.length ? '共 ' + detail.episodes.length + ' 集' : undefined],
    ['浏览', (detailCms?.views ?? catalogCms?.views)?.toLocaleString('zh-CN')],
    ['片源评分', match ? (detailCms?.score ?? catalogCms?.score)?.toFixed(1) : undefined],
    ['评分人数', (detailCms?.scoreVotes ?? catalogCms?.scoreVotes)?.toLocaleString('zh-CN')],
  ].filter((row): row is [string, string] => !!row[1]);
  const currentEpisode = splitAdultAnimeTitle(match?.title || '').episode;
  const relatedEpisodes = [...(fixedEpisode === undefined ? currentEpisode === undefined ? [] : [currentEpisode] : [fixedEpisode]),
    ...(collection ?? [])];
  const relatedLinks = match?.series
    ? animeSeriesPlaybackLinks(animeLinks, match, relatedEpisodes)
    : visibleAnimeLinks?.filter(link => link.episode !== undefined && !relatedEpisodes.includes(link.episode)) ?? [];
  const relatedAnime = section === 'anime' && onAnimeRelatedOpen
    ? relatedLinks.filter(link => !isBlocked({ name: link.match.title, cmsMetadata: { tags: link.match.tags } }))
      .filter(link => adultItemId('anime', link.item) !== adultItemId('anime', item) ||
        (detail && manualAdultPlaybackIndex(detail, link.episode, item.name) !== undefined))
      .flatMap(link => {
        const source = adultItemSource(sources ?? [], link.item);
        return source ? [{ ...link, item: { ...link.item, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url } }] : [];
      })
    : [];
  const availableAnime = section === 'anime' && detail && currentAnimeLinks && !loading
    ? animeUnboundEpisodes(detail, sourceTitle || item.name, currentAnimeLinks) : [];
  const playbackSources = pool.length > 0 && <details className="detail-disclosure detail-source-options">
    <summary tabIndex={0}><span className="detail-disclosure-heading">播放来源 <span className="detail-source-count">{pool.length} 个</span><Icon name="chevronDown" className="w-4 h-4" /></span></summary>
    {boundMetadata ? <p className="mt-2 text-sm text-muted">{item.sourceName}</p> : <label className="detail-source-select">播放来源
      <select className="input" aria-label="播放来源" disabled={selecting !== null}
        value={autoEnabled ? 'auto' : `${(manualItem || item).sourceKey}:${(manualItem || item).vodId}`}
        onChange={(event) => {
          const value = event.target.value; setAutoEnabled(value === 'auto');
          setManualItem(value === 'auto' ? null : pool.find((candidate) => `${candidate.sourceKey}:${candidate.vodId}` === value) || null);
        }}>
        <option value="auto">自动优选（推荐）</option>
        {pool.map((candidate) => <option key={`${candidate.sourceKey}:${candidate.vodId}`} value={`${candidate.sourceKey}:${candidate.vodId}`}>{candidate.sourceName}（手动）</option>)}
      </select>
    </label>}
    {section !== 'anime' && detail && (boundEpisode === undefined || boundIndex !== undefined) &&
      <button className="detail-secondary" onClick={copyLinks}><Icon name="link" className="w-4 h-4" />复制播放链接</button>}
  </details>;

  return <>
    {!lanLibrary.active && animeMatchOpen && metadataId && section === 'anime' && <AdultMetadataEditor key={metadataId}
      id={metadataId} section={section} item={{ ...item, name: sourceTitle || item.name }} animeEpisodes={availableAnime} onClose={closeAnimeMatch} />}
    {sourcePreview && sourceTitle && <AdultSourceInfoDialog item={item} info={sourceInfo} episodeCount={detail?.episodes.length}
      status={section === 'anime' ? status : undefined} onClose={() => {
      setSourcePreview(false);
      requestAnimationFrame(() => sourceTitleButton.current?.focus({ preventScroll: true }));
    }} />}
    <div className={cn('detail-overlay', desktop ? 'desktop-detail-overlay' : 'animate-fade-in', catalogPopup && 'is-catalog-popup')} onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div ref={panelRef} tabIndex={-1} className={cn('cinema-detail bg-surface-raised outline-none', !desktop && 'shadow-2xl animate-slide-up')}
        role="dialog" aria-modal={sourcePreview || animeMatchOpen ? undefined : true} inert={sourcePreview || animeMatchOpen} aria-label={`${displayTitle} 详情`}>
        <div className="detail-header">
          <span>{desktop ? '详情' : `影片详情 · ${displayTitle}`}</span>
          <button className="detail-close" onClick={onClose} aria-label="关闭">
            <Icon name="close" className="w-5 h-5" />
          </button>
        </div>

        <div className="detail-body" tabIndex={0} aria-label="影片资料与剧集">
          <div className="detail-overview">
            <DetailPoster key={`${posterUrls.join('|')}:${store.imageProxyMode}:${store.customImageProxy}`}
              urls={posterUrls} title={displayTitle} mode={store.imageProxyMode} customProxy={store.customImageProxy} contain={richCatalog} />
            <div className="detail-summary">
              <h2>{displayTitle}</h2>
              {(metaRows.length > 0 || actors.length > 0 || section !== 'anime' && sourceTitle) && <dl className="detail-metadata">{metaRows.map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
                {section !== 'anime' && sourceTitleButtonContent}
                {actors.length > 0 && <div className="detail-cast"><dt>主演</dt><dd>
                  {actors.map(name => <button type="button" key={name} aria-label={`查看 ${name} 的影片`} onClick={() => onActorOpen?.(name)}>{name}</button>)}
                </dd></div>}
              </dl>}
              <div className="detail-ratings" data-rating-key={ratings.items[0]?.ratingKey}>
                {sourceScore !== undefined && <span>{section === 'anime' && match?.provider === 'javdb' && match.score !== undefined ? 'JavDB 评分' : '片源评分'} <strong>{sourceScore.toFixed(1)}</strong></span>}
                {ratedRecommendation?.doubanRating != null && <span>豆瓣 <strong>{ratedRecommendation.doubanRating.toFixed(1)}</strong></span>}
                {ratedRecommendation?.imdbRating != null && <span>IMDb <strong>{ratedRecommendation.imdbRating.toFixed(1)}</strong></span>}
                {ratedRecommendation?.bangumiRating != null && <span>Bangumi <strong>{ratedRecommendation.bangumiRating.toFixed(1)}</strong></span>}
              </div>
              {(tags.length > 0 || hg?.original || hg?.hot) && <div className="detail-hg-tags" role="group" aria-label="片目标签">
                {hg?.original && <span className="tag bg-chip text-muted">原创</span>}
                {hg?.hot && <span className="tag bg-chip text-muted">热门</span>}
                {tags.map(tag => <span key={tag} className="tag bg-chip text-muted">{tag}</span>)}
              </div>}
              {section === 'anime' && <dl className="detail-metadata detail-anime-source" aria-label="片源数据">
                {item.sourceName && <div><dt>片源</dt><dd>{item.sourceName}</dd></div>}
                {sourceTitle !== displayTitle && sourceTitleButtonContent}
                {animeSourceStats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>}
              <div className="detail-actions">
                {!lanLibrary.active && availableAnime.length > 0 && <button ref={matchButton} type="button" className="detail-secondary" aria-haspopup="dialog"
                  onClick={() => setAnimeMatchOpen(true)}><Icon name="link" className="w-4 h-4" />匹配片库</button>}
                {!missingSavedSource && !error && versions.length === 0 && <button className="detail-play"
                  disabled={!detail || loading || selecting !== null || primaryIndex === undefined}
                  onClick={() => { if (primaryIndex !== undefined) void play(primaryIndex); }}>
                  <Icon name="play" className="w-5 h-5" />
                  {selecting !== null ? '正在优选…' : loading ? '正在加载…' : primaryLabel}
                </button>}
                {section && favoriteItem && <AdultFavoriteButton item={favoriteItem} section={section}
                  candidates={candidates} variant="detail" />}
                {!inAdult && <FollowButton item={followIdentity} availability={detailAvailability} />}
                {shareWork && <FriendShareButton beforeOpen={onClose}
                  draft={{ work: shareWork, status: markedWatched ? 'watched' : followed?.progress ? 'watching' : followed ? 'following' : 'shared' }} />}
                {!inAdult && watchIdentity.title && versions.length === 0 && <button type="button" className="detail-secondary detail-watched"
                  aria-pressed={markedWatched} disabled={savingWatched || watchState?.key !== watchKey || waitingForIdentity}
                  title={markedWatched ? '取消手动标记' : undefined} onClick={() => void toggleWatched()}>
                  <Icon name="check" className="w-4 h-4" />{markedWatched ? '已看完' : '标记已看完'}
                </button>}
              </div>
              {!autoEnabled && <p className="detail-source-hint">手动来源 · {manualItem?.sourceName || item.sourceName}</p>}
            </div>
          </div>

          {synopsis ? <details className="detail-disclosure detail-synopsis">
            <summary tabIndex={0}><span className="detail-disclosure-heading">剧情简介 <small className="detail-synopsis-source">{synopsisProvider}</small><span className="detail-expand">展开全文</span><Icon name="chevronDown" className="w-4 h-4" /></span>
              <span className="detail-synopsis-preview">{synopsis}</span>
            </summary>
            <p className="detail-synopsis-full">{synopsis}</p>
          </details> : <section className="detail-disclosure detail-synopsis" aria-label="剧情简介">
            <span className="detail-disclosure-heading">剧情简介</span>
            <p className="detail-synopsis-full" role="status">{synopsisPending || loading ? '正在获取简介…' : '暂无剧情简介'}</p>
          </section>}
          {(director || (rawCast && !actors.length)) && <details className="detail-disclosure detail-credits">
            <summary tabIndex={0}><span className="detail-disclosure-heading">演职人员 <Icon name="chevronDown" className="w-4 h-4" /></span></summary>
            <dl>{director && <div><dt>导演</dt><dd>{director}</dd></div>}{rawCast && !actors.length && <div><dt>主演</dt><dd>{rawCast}</dd></div>}</dl>
          </details>}
          {!lanLibrary.active && metadataId && section === 'movie' && !boundMetadata && <AdultMetadataEditor key={metadataId} id={metadataId} section={section}
            item={item} record={metadataRecord} />}

          {section !== 'anime' && stats.length > 0 && <details className="detail-disclosure detail-credits">
            <summary><span className="detail-disclosure-heading">片源数据 <Icon name="chevronDown" className="w-4 h-4" /></span></summary>
            <dl>{stats.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count.toLocaleString('zh-CN')}</dd></div>)}</dl>
          </details>}

          {section !== 'anime' && playbackSources}

          <div className="detail-directory">
            {!loading && detail && unavailableBinding &&
              <EmptyState variant="plain" title={fixedEpisode !== undefined ? `当前片源无法确认第 ${fixedEpisode} 集` : '当前片源无法确认合集集数'}
                description="可返回片库调整绑定。" />}
            {missingSavedSource && <EmptyState variant="plain" title="暂无可用播放源" description="启用对应的点播源后可播放。" />}
            {loading && <div className="detail-load-state" role="status">
              <div className="detail-load-heading">
                <Spinner size="sm" className="detail-load-spinner" />
                <span>{progress?.stage || '准备查询播放源'}</span>
                {progress && progress.total > 0 && <span className="detail-load-count">已检查 {progress.completed} / {progress.total}</span>}
              </div>
              {progress && progress.total > 0 && <progress aria-label={progress.stage} value={progress.completed} max={progress.total} />}
              {progress?.activity && <p>{progress.activity}</p>}
            </div>}
            {!loading && error && <ErrorState message={error} onRetry={() => {
              panelRef.current?.focus(); setRetry((value) => value + 1);
            }} retryLabel="重新加载" />}
            {!loading && versions.length > 0 && <div className="space-y-3"><p className="text-base text-muted">找到同名的不同版本，请选择年份</p>{versions.map((group) => <button key={group.key} className="detail-secondary w-full" onClick={() => {
              setSummaryInfo(null); setManualItem(null); setVersion(group.key);
            }}>{group.name} · {group.year || '年份未知'}</button>)}</div>}
            {selecting !== null && <p role="status" className="detail-play-status">正在优选播放源…</p>}
            {!loading && !error && detail && (listedEpisodes.length && (!fixedPlayback || sourceAnimeDirectory.length) ? <>
              {!singleResource && <>
                <div className="detail-episode-heading"><h3>选集 <span>{item.sourceName || '当前来源'} · {listedEpisodes.length} 条资源</span></h3>
                  <button className="detail-secondary" onClick={() => setReversed((value) => !value)}
                    aria-label={reversed ? '切换为正序排列' : '切换为倒序排列'}>
                    <Icon name="arrowDown" className={cn('w-4 h-4 transition-transform', reversed && 'rotate-180')} />
                    {reversed ? '正序排列' : '倒序排列'}
                  </button>
                </div>
                <div className="detail-episode-grid">{listedEpisodes.map(({ index: realIndex, number }) => {
                  const label = detail.episodeLabels?.[realIndex] || `第 ${realIndex + 1} 集`;
                  const displayNumber = number ?? realIndex + 1;
                  const accessibleLabel = inAdult ? `第 ${displayNumber} 集` : label;
                  const duration = inAdult ? detail.episodeDurations?.[realIndex] : undefined;
                  const watched = manualMark !== null && number !== undefined && (!markedEpisodeNumbers || markedEpisodeNumbers.has(number));
                  const current = number !== undefined && highlightedEpisodes.has(number);
                  return <button type="button" key={realIndex} className="detail-episode" disabled={selecting !== null}
                    aria-label={watched ? `${accessibleLabel} · 已看完` : inAdult ? accessibleLabel : undefined}
                    aria-current={current ? 'true' : undefined}
                    title={duration ? `${accessibleLabel} · ${formatTime(duration)}` : undefined} data-completed={watched ? '' : undefined} onClick={() => void play(realIndex)}>
                    {inAdult ? displayNumber : label}
                  </button>;
                })}</div>
              </>}
            </> : !unavailableBinding && <EmptyState icon="alert" title="未找到播放资源" description="该视频可能暂时无法播放，请尝试其他视频" />)}
          </div>
          {relatedAnime.length > 0 && <section className="detail-disclosure" aria-label="关联集数">
            <h3 className="detail-disclosure-heading">关联集数</h3>
            <ul className="detail-anime-episode-rail">{relatedAnime.map(link => <li key={link.key}>
              <button type="button" className="detail-anime-episode-card" onClick={() => onAnimeRelatedOpen?.(link.item, link)}>
                <AdultSourcePoster url={adultMetadataCover('anime', link.match.cover) || item.pic} title={link.match.title} />
                <small>第 {link.episode} 集</small><strong>{link.match.title}</strong>
                <small>{link.item.sourceName}</small>
              </button>
            </li>)}</ul>
          </section>}
          {section === 'anime' && playbackSources}
        </div>
      </div>
    </div>
  </>;
}

function DetailPoster({ urls, title, mode, customProxy, contain }: {
  urls: string[]; title: string; mode: 'direct' | 'proxy' | 'custom'; customProxy: string; contain: boolean;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const url = urls.find((candidate) => !failed.includes(candidate));
  return <div className="detail-poster">
    {url ? <SmartImage key={url} url={url} mode={mode} customProxy={customProxy} alt={title} loading="eager"
      className={cn('w-full h-full', contain ? 'object-contain' : 'object-cover')} onExhausted={() => setFailed((previous) => previous.includes(url) ? previous : [...previous, url])} />
      : <div className="detail-poster-placeholder" role="img" aria-label={`${title} 暂无封面`}><span>YY<span>TV</span></span><small>暂无封面</small></div>}
  </div>;
}
