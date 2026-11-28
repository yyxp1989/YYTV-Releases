'use client';
import { lockBodyScroll } from '@/lib/body-scroll-lock';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { knownMediaKind } from '@/lib/history-catalog';
import { sourceSupportsKind } from '@/lib/source-policy';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceConfig, VideoDetail, VideoInfo } from '@/lib/types';
import { aggregateResults, matchingCandidates, sameTitle, type AggregatedGroup } from '@/lib/catalog';
import { choosePlayback, savePlaybackContext } from '@/lib/auto-playback';
import { buildWatchUrl } from '@/lib/utils';
import { formatRemarks } from '@/lib/remarks';
import { SmartImage } from './smart-image';
import { useAppStore, resolveSource } from '@/lib/store';
import { useToast } from './toast';
import { cn } from '@/lib/utils';
import { addSearchHistory, findFollow } from '@/lib/db';
import { copyToClipboard } from '@/lib/clipboard';
import { EmptyState, ErrorState, LoadingState } from './states';
import { useFocusTrap } from './use-focus-trap';
import { Icon } from './icon';
import { FollowButton } from './follow-button';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { availabilityFromDetail, inferFollowKind, isPreviewLabel } from '@/lib/following';
import { withEpisodeMetadata } from '@/lib/follow-episodes';
import { actorPlaybackCandidates } from '@/lib/actor-search-model';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';

/**
 * 详情弹窗：影片资料、播放入口及剧集目录。
 * 剧集点击 → /watch 路由（URL 携带定位参数，可分享、可后退）。
 */

export function DetailModal({ item: initialItem, candidates, lookupTitle, recommendation, sources, automatic = true, onClose, onPlaybackStart }: {
  item: SearchResultItem | null;
  candidates?: SearchResultItem[];
  lookupTitle?: string;
  recommendation?: RecommendItem;
  sources?: SourceConfig[];
  automatic?: boolean;
  onClose: () => void;
  onPlaybackStart?: () => void;
}) {
  const store = useAppStore();
  const mediaKind = recommendation?.kind || knownMediaKind(inferFollowKind(initialItem?.typeName));
  const router = useRouter();
  const { toast } = useToast();
  const [resolvedItem, setResolvedItem] = useState<SearchResultItem | null>(null);
  const [pool, setPool] = useState<SearchResultItem[]>([]);
  const [manualItem, setManualItem] = useState<SearchResultItem | null>(null);
  const [autoEnabled, setAutoEnabled] = useState(automatic);
  const [versions, setVersions] = useState<AggregatedGroup[]>([]);
  const [version, setVersion] = useState('');
  const [selecting, setSelecting] = useState<number | null>(null);
  const selectingRef = useRef(false);
  const selectionAbort = useRef<AbortController | null>(null);
  const open = Boolean(initialItem || lookupTitle);
  const item: SearchResultItem = resolvedItem || initialItem || { name: lookupTitle || '', sourceKey: '', sourceName: '', vodId: '' };
  const [detail, setDetail] = useState<VideoDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reversed, setReversed] = useState(false);
  // 手动换源或重试目录时保留已确认的资料，避免整张详情突然消失。
  const [summaryInfo, setSummaryInfo] = useState<VideoInfo | null>(null);
  const [retry, setRetry] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);

  // 打开时把焦点移入弹窗、Tab 圈闭在弹窗内、关闭后归还焦点
  useFocusTrap(open, panelRef);

  // 弹窗打开期间锁定背景滚动
  useEffect(() => {
    if (!open) return;
    return lockBodyScroll();
  }, [open]);

  useEffect(() => {
    setVersion(''); setManualItem(null); setAutoEnabled(automatic); setPool([]);
    setSummaryInfo(null); setReversed(false);
  }, [initialItem?.sourceKey, initialItem?.vodId, lookupTitle, automatic]);

  useEffect(() => {
    if (!open) { setDetail(null); setResolvedItem(null); setError(''); return; }
    const controller = new AbortController();
    setLoading(true); setError(''); setDetail(null); setResolvedItem(null); setVersions([]);
    void (async () => {
      try {
        let matches = candidates || (initialItem ? [initialItem] : []);
        if (lookupTitle) {
          const match = (list: SearchResultItem[]) => recommendation?.releaseYears ? actorPlaybackCandidates(list, recommendation) : matchingCandidates(list, lookupTitle, recommendation?.year);
          try {
            const result = await api.search(lookupTitle, sources || [], store.yellowFilter, { signal: controller.signal, kind: mediaKind });
            matches = [...new Map([...match(result.list), ...match(matches)].map(candidate => [`${candidate.sourceKey}:${candidate.vodId}`, candidate])).values()];
            if (!matches.length && recommendation?.titleAliases?.length) {
              for (const alias of recommendation.titleAliases.slice(0, 2)) {
                const alternate = await api.search(alias, sources || [], store.yellowFilter, { signal: controller.signal, kind: mediaKind });
                matches = match(alternate.list); if (matches.length) break;
              }
            }
          } catch { controller.signal.throwIfAborted(); if (!matches.length) throw new Error('点播源暂时无法查询，请稍后重试'); }
        }
        const hasPreferredSources = sources?.some(source => source.preferred === true && sourceSupportsKind(source, mediaKind));
        if (hasPreferredSources && automatic && !manualItem && !lookupTitle && initialItem && !matches.some(candidate => resolveSource(useAppStore.getState(), candidate.sourceKey, { url: candidate.sourceUrl })?.preferred === true)) {
          try {
            const result = await api.search(initialItem.name, sources || [], store.yellowFilter, { signal: controller.signal, kind: mediaKind });
            const fresh = matchingCandidates(result.list, initialItem.name, recommendation?.year || initialItem.year);
            matches = [...new Map([...fresh, ...matches].map(candidate => [`${candidate.sourceKey}:${candidate.vodId}`, candidate])).values()];
          } catch { controller.signal.throwIfAborted(); }
        }
        matches = matches.filter(candidate => { const source = resolveSource(useAppStore.getState(), candidate.sourceKey, { url: candidate.sourceUrl, name: candidate.sourceName }); return !!source && sourceSupportsKind(source, mediaKind); });
        if (!matches.length && lookupTitle && hasPreferredSources) { const fallback = await api.search(lookupTitle, sources || [], store.yellowFilter, { signal: controller.signal, kind: mediaKind, includeBackups: true }); matches = recommendation?.releaseYears ? actorPlaybackCandidates(fallback.list, recommendation) : matchingCandidates(fallback.list, lookupTitle, recommendation?.year); }
        const groups = aggregateResults(matches);
        if (groups.length > 1 && !version) { setVersions(groups); return; }
        const selected = version ? groups.find((group) => group.key === version) : groups[0];
        const list = selected?.items || [];
        if (!list.length) throw new Error('所选点播源暂未找到这部影片，请尝试其他片名或点播源');
        setPool(list);
        // 目录先从少量候选中取回；播放时另行验证所选集的真实分片。
        const directoryCandidates = manualItem ? [manualItem] : list;
        for (let offset = 0; offset < directoryCandidates.length; offset += 3) {
          try {
            const found: { candidate: SearchResultItem; info: VideoDetail }[] = [];
            const jobs = directoryCandidates.slice(offset, offset + 3).map(async (candidate) => {
              const source = resolveSource(useAppStore.getState(), candidate.sourceKey, { url: candidate.sourceUrl, name: candidate.sourceName });
              if (!source) throw new Error('源不存在');
              const info = await api.detail(candidate.vodId, source, controller.signal, mediaKind);
              if (!info.episodes.length || !sameTitle(info.videoInfo.title || candidate.name, candidate.name)) throw new Error('无匹配的剧集');
              const entry = { candidate, info }; found.push(entry); return entry;
            });
            await Promise.any(jobs);
            await Promise.race([Promise.allSettled(jobs), new Promise((resolve) => setTimeout(resolve, 250))]);
            const result = found.sort((a, b) => b.info.episodes.length - a.info.episodes.length)[0];
            if (!controller.signal.aborted) { setResolvedItem(result.candidate); setDetail(result.info); setSummaryInfo(result.info.videoInfo); }
            return;
          } catch { if (controller.signal.aborted) return; }
        }
        throw new Error('暂时无法获取剧集目录，请稍后重试或换源');
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '获取详情失败');
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => { controller.abort(); selectionAbort.current?.abort(); };
  }, [open, initialItem, candidates, lookupTitle, recommendation, sources, store.yellowFilter, mediaKind, version, manualItem, retry, automatic]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  const ratings = useAutoRecommendRatings(recommendation ? [recommendation] : [], open);
  const ratedRecommendation = ratings.items[0] || recommendation;
  const info = detail?.videoInfo || summaryInfo;
  const followIdentity = { title: recommendation?.title || item.name, year: recommendation?.year || info?.year || item.year, kind: recommendation?.kind || inferFollowKind(info?.typeName || item.typeName), cover: recommendation?.cover || info?.cover || item.pic, doubanId: recommendation?.doubanId, bangumiId: recommendation?.bangumiId };
  const followed = useLiveQuery(() => open ? findFollow(followIdentity) : undefined, [open, followIdentity.title, followIdentity.year, followIdentity.doubanId, followIdentity.bangumiId]);
  const episodeMetadata = useQuery({
    queryKey: ['follow-episodes', followIdentity.title, followIdentity.year, followIdentity.kind, followIdentity.doubanId],
    queryFn: ({ signal }) => api.followEpisodes(followIdentity, signal),
    enabled: open && !!followIdentity.title && !!followIdentity.year && followIdentity.kind !== 'movie',
    staleTime: 86400000, gcTime: 86400000, retry: false,
  });
  if (!open) return null;

  const episodes = detail ? (reversed ? [...detail.episodes].reverse() : detail.episodes) : [];
  const detailAvailability = detail ? withEpisodeMetadata(availabilityFromDetail(detail, item, followIdentity.kind), episodeMetadata.data) : undefined;
  const episodeTotal = [episodeMetadata.data?.totalEpisodes, followed?.availability.totalEpisodes, detailAvailability?.totalEpisodes].find(total => total && total >= (detailAvailability?.latestEpisode || 0));

  const play = async (index: number) => {
    if (!detail?.episodes[index] || selectingRef.current) return;
    selectingRef.current = true; setSelecting(index); setError('');
    const controller = new AbortController(); selectionAbort.current = controller;
    try {
      let selected = { item, source: resolveSource(useAppStore.getState(), item.sourceKey, { url: item.sourceUrl, name: item.sourceName }), index, url: detail.episodes[index] };
      const targetLabel = detailAvailability?.state === 'pv' ? detail.episodeLabels?.[index] && isPreviewLabel(detail.episodeLabels[index]) ? detail.episodeLabels[index] : 'PV / 预告' : detail.episodeLabels?.[index];
      if (autoEnabled) selected = await choosePlayback(pool, { index, label: targetLabel, count: detail.episodes.length }, { signal: controller.signal, kind: knownMediaKind(followIdentity.kind), year: recommendation?.releaseYears?.includes(item.year || '') ? item.year : followIdentity.year });
      if (controller.signal.aborted || !selected.source) return;
      const sp = new URLSearchParams(buildWatchUrl({ sourceKey: selected.item.sourceKey, vodId: selected.item.vodId, index: selected.index, title: selected.item.name, sourceUrl: selected.source.url, detail: selected.source.detail, episodeUrl: selected.url, kind: followIdentity.kind }).split('?')[1]);
      sp.set('auto', autoEnabled ? '1' : '0');
      sp.set('context', savePlaybackContext(pool));
      if (item.year) sp.set('year', item.year);
      if (targetLabel) sp.set('episode', targetLabel);
      sp.set('count', String(detail.episodes.length));
      void addSearchHistory(item.name).catch(() => {});
      onClose();
      onPlaybackStart?.();
      router.push(`/watch?${sp.toString()}`);
    } catch (err) {
      if (!controller.signal.aborted) toast(err instanceof Error ? err.message : '优选播放源失败', 'error');
    } finally { selectingRef.current = false; setSelecting(null); }
  };

  const copyLinks = async () => {
    if (!detail) return;
    const ok = await copyToClipboard(detail.episodes.join('\n'));
    if (ok) toast('播放链接已复制', 'success');
    else toast('复制失败，请检查浏览器权限', 'error');
  };

  // 备注与卡片同源，同样归一化，避免同一部剧在两处显示不同文案
  const remarks = formatRemarks(info?.remarks || item.remarks);
  const metaRows = [
    (info?.year || item.year || recommendation?.year) && ['年份', info?.year || item.year || recommendation?.year],
    (info?.area || item.area || recommendation?.regions.join(' / ')) && ['地区', info?.area || item.area || recommendation?.regions.join(' / ')],
    (info?.typeName || item.typeName || recommendation?.genres.join(' / ')) && ['类型', info?.typeName || item.typeName || recommendation?.genres.join(' / ')],
    episodeTotal && followIdentity.kind !== 'movie' && ['总集数', `共 ${episodeTotal} 集`],
    remarks && ['状态', remarks],
  ].filter(Boolean) as [string, string][];
  const singleResource = detail?.episodes.length === 1;
  const firstFeatureIndex = detail?.episodeLabels?.findIndex((label) => !isPreviewLabel(label)) ?? 0;
  const namedFeatureIndex = detailAvailability?.state === 'feature' ? detail?.episodeLabels?.indexOf(detailAvailability.latestLabel || '') ?? -1 : -1;
  const primaryIndex = Math.max(0, namedFeatureIndex >= 0 ? namedFeatureIndex : firstFeatureIndex);
  const primaryLabel = detailAvailability?.state === 'pv' ? '播放 PV / 预告' : followIdentity.kind === 'movie' ? '播放正片' : '开始播放';
  const posterUrls = Array.from(new Set([recommendation?.cover, info?.cover, item.pic, initialItem?.pic].filter(Boolean))) as string[];

  return (
    <div className="detail-overlay animate-fade-in" onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div ref={panelRef} tabIndex={-1} className="cinema-detail bg-surface-raised shadow-2xl animate-slide-up outline-none"
        role="dialog" aria-modal="true" aria-label={`${item.name} 详情`}>
        <div className="detail-header">
          <span title={item.name}>影片详情 · {item.name}</span>
          <button className="detail-close" onClick={onClose} aria-label="关闭">
            <Icon name="close" className="w-5 h-5" />
          </button>
        </div>

        <div className="detail-body" tabIndex={0} aria-label="影片资料与剧集">
          <div className="detail-overview">
            <DetailPoster key={`${posterUrls.join('|')}:${store.imageProxyMode}:${store.customImageProxy}`}
              urls={posterUrls} title={item.name} mode={store.imageProxyMode} customProxy={store.customImageProxy} />
            <div className="detail-summary">
              <h2>{item.name}</h2>
              {metaRows.length > 0 && <dl className="detail-metadata">{metaRows.map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}</dl>}
              <div className="detail-ratings" data-rating-key={ratings.items[0]?.ratingKey}>
                {ratedRecommendation?.doubanRating != null && <span>豆瓣 <strong>{ratedRecommendation.doubanRating.toFixed(1)}</strong></span>}
                {ratedRecommendation?.imdbRating != null && <span>IMDb <strong>{ratedRecommendation.imdbRating.toFixed(1)}</strong></span>}
                {ratedRecommendation?.bangumiRating != null && <span>Bangumi <strong>{ratedRecommendation.bangumiRating.toFixed(1)}</strong></span>}
              </div>
              <div className="detail-actions">
                {!error && versions.length === 0 && <button className="detail-play" disabled={!detail || loading || selecting !== null}
                  onClick={() => void play(primaryIndex)}>
                  <Icon name="play" className="w-5 h-5" />
                  {selecting !== null ? '正在优选…' : loading ? '正在加载…' : primaryLabel}
                </button>}
                <FollowButton item={followIdentity} availability={detailAvailability} />
              </div>
              <p className="detail-source-hint">{autoEnabled ? `${pool.length ? `${pool.length} 个来源 · ` : ''}自动优选清晰流畅的播放源` : `手动来源 · ${manualItem?.sourceName || item.sourceName}`}</p>
            </div>
          </div>

          {info?.desc && <details className="detail-disclosure detail-synopsis">
            <summary tabIndex={0}><span className="detail-disclosure-heading">剧情简介 <span className="detail-expand">展开全文</span><Icon name="chevronDown" className="w-4 h-4" /></span>
              <span className="detail-synopsis-preview">{info.desc}</span>
            </summary>
            <p className="detail-synopsis-full">{info.desc}</p>
          </details>}
          {(info?.director || info?.actor) && <details className="detail-disclosure detail-credits">
            <summary tabIndex={0}><span className="detail-disclosure-heading">演职人员 <Icon name="chevronDown" className="w-4 h-4" /></span></summary>
            <dl>{info.director && <div><dt>导演</dt><dd>{info.director}</dd></div>}{info.actor && <div><dt>主演</dt><dd>{info.actor}</dd></div>}</dl>
          </details>}

          {pool.length > 0 && <details className="detail-disclosure detail-source-options">
            <summary tabIndex={0}><span className="detail-disclosure-heading">播放来源与更多操作 <Icon name="chevronDown" className="w-4 h-4" /></span></summary>
            <label className="detail-source-select">播放来源
              <select className="input" aria-label="播放来源" disabled={selecting !== null}
                value={autoEnabled ? 'auto' : `${(manualItem || item).sourceKey}:${(manualItem || item).vodId}`}
                onChange={(event) => {
                  const value = event.target.value; setAutoEnabled(value === 'auto');
                  setManualItem(value === 'auto' ? null : pool.find((candidate) => `${candidate.sourceKey}:${candidate.vodId}` === value) || null);
                }}>
                <option value="auto">自动优选（推荐）</option>
                {pool.map((candidate) => <option key={`${candidate.sourceKey}:${candidate.vodId}`} value={`${candidate.sourceKey}:${candidate.vodId}`}>{candidate.sourceName}（手动）</option>)}
              </select>
            </label>
            {detail && <button className="detail-secondary" onClick={copyLinks}><Icon name="link" className="w-4 h-4" />复制播放链接</button>}
          </details>}

          <div className="detail-directory" aria-busy={loading || selecting !== null}>
            {loading && <LoadingState label="正在获取剧集信息…" />}
            {!loading && error && <ErrorState message={error} onRetry={() => {
              panelRef.current?.focus(); setRetry((value) => value + 1);
            }} retryLabel="重新加载" />}
            {!loading && versions.length > 0 && <div className="space-y-3"><p className="text-base text-muted">找到同名的不同版本，请选择年份</p>{versions.map((group) => <button key={group.key} className="detail-secondary w-full" onClick={() => {
              setSummaryInfo(null); setManualItem(null); setVersion(group.key);
            }}>{group.name} · {group.year || '年份未知'}</button>)}</div>}
            {selecting !== null && <p role="status" className="detail-play-status">正在优选播放源…</p>}
            {!loading && !error && detail && (episodes.length ? <>
              {!singleResource && <>
                <div className="detail-episode-heading"><h3>选集 <span>当前来源 · {episodes.length} 条资源</span></h3>
                  <button className="detail-secondary" onClick={() => setReversed((value) => !value)}
                    aria-label={reversed ? '切换为正序排列' : '切换为倒序排列'}>
                    <Icon name="arrowDown" className={cn('w-4 h-4 transition-transform', reversed && 'rotate-180')} />
                    {reversed ? '正序排列' : '倒序排列'}
                  </button>
                </div>
                <div className="detail-episode-grid">{episodes.map((_, index) => {
                  const realIndex = reversed ? detail.episodes.length - 1 - index : index;
                  return <button key={realIndex} className="detail-episode" disabled={selecting !== null} onClick={() => void play(realIndex)}>
                    {detail.episodeLabels?.[realIndex] || `第 ${realIndex + 1} 集`}
                  </button>;
                })}</div>
              </>}
            </> : <EmptyState icon="alert" title="未找到播放资源" description="该视频可能暂时无法播放，请尝试其他视频" />)}
          </div>
        </div>
      </div>
    </div>
  );
}

function DetailPoster({ urls, title, mode, customProxy }: {
  urls: string[]; title: string; mode: 'direct' | 'proxy' | 'custom'; customProxy: string;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const url = urls.find((candidate) => !failed.includes(candidate));
  return <div className="detail-poster">
    {url ? <SmartImage key={url} url={url} mode={mode} customProxy={customProxy} alt={title} loading="eager"
      className="w-full h-full object-cover" onExhausted={() => setFailed((previous) => previous.includes(url) ? previous : [...previous, url])} />
      : <div className="detail-poster-placeholder" role="img" aria-label={`${title} 暂无封面`}><span>YY<span>TV</span></span><small>暂无封面</small></div>}
  </div>;
}
