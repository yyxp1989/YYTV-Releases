'use client';

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { useAppStore } from '@/lib/store';
import { qualityKey } from '@/lib/quality';
import { compactRemarks, formatRemarks } from '@/lib/remarks';
import { cn } from '@/lib/utils';
import { SmartImage } from './smart-image';
import { FollowButton } from './follow-button';
import type { FollowKind } from '@/lib/following';
import { QualityBadge } from './quality-badge';
import { useQualityProbe } from './use-quality-probe';
import { useInView } from './use-in-view';

import type { AggregatedGroup } from '@/lib/catalog';
import { adultItemTags, uniqueAdultTags } from '@/lib/adult-catalog';
import { castNames } from '@/lib/actor-identity';
export { aggregateResults } from '@/lib/catalog';

const catalogCardLabel = (label: string) => label === '里番动漫' ? '里番' : label;

/**
 * 聚合影片卡片：
 * - 单源：点击直接打开该源详情（与旧体验一致）；
 * - 多源：默认进入统一选集并自动优选；用户需要时再展开手动来源。
 */
export function AggregatedCard({
  group,
  onOpen,
  sources,
  showQuality = true,
  showAdultBadge = true,
  catalogSection,
  ranking,
}: {
  group: AggregatedGroup;
  onOpen: (item: SearchResultItem, candidates?: SearchResultItem[], manual?: boolean) => void;
  /** 完整源配置：探测画质需要 source.url / source.detail，搜索结果里只带 sourceUrl */
  sources?: SourceConfig[];
  showQuality?: boolean;
  showAdultBadge?: boolean;
  catalogSection?: 'movie' | 'anime';
  ranking?: { position: number; metricLabel?: string; metricValue?: number };
}) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [failedImages, setFailedImages] = useState<string[]>([]);
  const [expanded, setExpanded] = useState(false);
  const synopsisId = useId();
  const showCatalogMetadata = !!catalogSection;
  const poster = [group.pic, ...(showCatalogMetadata ? group.items.map(item => item.cmsMetadata?.alternateCover) : [])]
    .find((url): url is string => !!url && !failedImages.includes(url));

  const multi = group.items.length > 1;
  const adult = useMemo(() => group.items.some((i) => i.isAdult), [group.items]);
  const hg = group.items.find(item => item.hgMetadata)?.hgMetadata;
  const cms = showCatalogMetadata ? group.items.find(item => item.cmsMetadata?.score !== undefined)?.cmsMetadata : undefined;
  const score = hg?.score ?? cms?.score;
  const typeLabel = showCatalogMetadata && group.typeName ? catalogCardLabel(group.typeName) : group.typeName;
  const tags = showCatalogMetadata ? uniqueAdultTags(group.items.flatMap(adultItemTags).map(catalogCardLabel))
    .filter(tag => tag !== typeLabel || typeLabel !== '里番') : hg?.tags ?? [];
  const productionCompany = showCatalogMetadata ? group.items.find(item => item.cmsMetadata?.productionCompany)?.cmsMetadata?.productionCompany : undefined;
  const synopsis = showCatalogMetadata ? group.items.find(item => item.desc)?.desc : undefined;
  const previewSynopsis = catalogSection === 'anime' ? synopsis : undefined;
  const actors = catalogSection === 'movie' ? castNames(group.items.map(item => item.actor || '').join('、')) : [];
  const posterClass = showCatalogMetadata ? 'adult-media-cover' : 'relative flex-shrink-0 w-[105px] sm:w-[120px] aspect-[2/3] bg-chip';

  const { qualities, probing, progress, prime, probe, probeQueued, retry } = useQualityProbe(sources);

  // 收起态就要有结论：先读缓存（展开时才真正探测）。
  // 用稳定的来源标识追踪流式新增结果，避免依赖数组身份。
  // 搜索页重渲染可能重建分组对象，
  // 用数组做依赖会让这个 effect 每帧触发，进而 setState 死循环。
  const groupSourcesKey = group.items.map((item) => `${item.sourceKey}:${item.vodId}`).join('|');
  useEffect(() => {
    if (showQuality) prime(group.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showQuality, group.key, groupSourcesKey]);

  // 单源卡片没有「展开」这一步：进入视口 500ms 后交给全局队列（并发 2），
  // 首屏能先亮，又不会把一屏十几张卡同时打向源站
  const { ref: inViewRef, inView } = useInView<HTMLDivElement>(!multi);
  useEffect(() => {
    if (showQuality && !multi && inView) probeQueued(group.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showQuality, multi, inView, group.key]);

  const activate = () => onOpen(group.items[0], group.items);

  const singleItem = multi ? undefined : group.items[0];
  const singleKey = singleItem ? qualityKey(singleItem.sourceKey, singleItem.vodId) : undefined;

  // 展开面板按画质降序（同级保持原有源顺序）：探到一个更好的就往上走，
  // 用户不必自己横向比较三行灰字。没探到 / 未探到的排在最后。
  const heightOf = (item: SearchResultItem) => qualities[qualityKey(item.sourceKey, item.vodId)]?.height ?? 0;
  const sortedItems = useMemo(() => {
    const height = (item: SearchResultItem) => qualities[qualityKey(item.sourceKey, item.vodId)]?.height ?? 0;
    return group.items
      .map((item, index) => ({ item, index }))
      .sort((a, b) => height(b.item) - height(a.item) || a.index - b.index)
      .map((entry) => entry.item);
  }, [group.items, qualities]);
  const bestHeight = sortedItems.reduce((max, item) => Math.max(max, heightOf(item)), 0);
  // 并列最高时只强调排在第一的那一行：三个源里框两个等于没有推荐
  const firstBest = sortedItems.find((item) => bestHeight > 0 && heightOf(item) === bestHeight);
  const bestKey = firstBest ? qualityKey(firstBest.sourceKey, firstBest.vodId) : undefined;
  // 各源集数一致时（常见：同剧多源同步更新）只在表头说一次，逐行不再重复
  const remarksList = sortedItems.map((item) => compactRemarks(item.remarks));
  const sharedRemarks =
    remarksList.length > 0 && remarksList.every((label) => label && label === remarksList[0])
      ? remarksList[0]
      : undefined;
  const sourceSummary = <>
    <span className="tag bg-chip text-muted truncate min-w-0 max-w-[80%]">
      {multi ? `${group.items.length} 个来源` : group.items[0].sourceName}
    </span>
    {ranking?.metricValue !== undefined && ranking.metricLabel && <span className="text-xs text-muted tabular-nums text-right" title={ranking.metricLabel}>
      {ranking.metricLabel} {ranking.metricValue.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
    </span>}
  </>;
  const manualSourceButton = multi && (
    <button type="button" className="btn-ghost btn-sm shrink-0" aria-expanded={expanded}
      onClick={() => { setExpanded(!expanded); if (!expanded && showQuality) probe(group.items); }}>手动选源</button>
  );

  return (
    <div
      ref={inViewRef}
      data-rank={ranking?.position}
      className={cn('card', showCatalogMetadata ? 'adult-media-card hover:border-accent/50' : !multi && 'hover:scale-[1.02] hover:shadow-md',
        multi && expanded && 'ring-1 ring-accent/40')}
    >
      {/* 不用 h-full：展开面板需要撑高卡片，等高裁切会让面板不可见 */}
      <div
        className={cn('flex cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60',
          showCatalogMetadata ? 'flex-col' : 'h-full')}
        role="button"
        tabIndex={0}
        aria-label={`${ranking ? `第 ${ranking.position} 名，` : ''}${group.name}，${showCatalogMetadata ? '查看详情' : '自动优选播放'}`}
        aria-describedby={previewSynopsis ? synopsisId : undefined}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        }}
      >
        <div className={cn(posterClass, !poster && (showCatalogMetadata ? 'is-empty' : 'flex items-center justify-center'))}>
          {poster ? <>
            <SmartImage
              key={poster}
              url={poster}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={group.name}
              className={showCatalogMetadata ? undefined : 'absolute inset-0 h-full w-full object-cover'}
              onExhausted={() => setFailedImages(current => current.includes(poster) ? current : [...current, poster])}
            />
            {!showCatalogMetadata && <div className="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent" />}
          </> : (
            <svg className="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16m10-16v16M3 6a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm8 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6z" />
            </svg>
          )}
          {previewSynopsis && (
            <div className="adult-media-synopsis">
              <p id={synopsisId} className="line-clamp-4">{previewSynopsis}</p>
            </div>
          )}
          {multi && (
            <span className="absolute top-1.5 left-1.5 tag bg-black/70 text-accent font-medium">
              {group.items.length} 源
            </span>
          )}
        </div>

        <div className="p-2.5 flex flex-col flex-grow min-w-0">
          <div className="flex-grow">
            {ranking && <p className="mb-1 text-sm font-medium tabular-nums text-muted">第 {ranking.position} 名</p>}
            <h3 className="font-semibold text-base text-content mb-1.5 line-clamp-2" title={group.name}>
              {group.name}
            </h3>
            {actors.length > 0 && <p className="truncate text-sm text-muted mb-1.5" title={actors.join('、')}>{actors.slice(0, 3).join('、')}</p>}
            {productionCompany && <p className="truncate text-sm text-muted mb-1.5" title={productionCompany}>制作公司 · {productionCompany}</p>}
            <div className="flex flex-wrap gap-1 mb-1.5">
              {typeLabel && <span className="tag bg-accent/15 text-accent">{typeLabel}</span>}
              {group.year && <span className="tag bg-purple-500/15 text-purple-600 dark:text-purple-300">{group.year}</span>}
              {score !== undefined && <span className="tag text-muted" title="片源评分">{score.toFixed(1)}</span>}
              {showAdultBadge && adult && <span className="tag bg-pink-500/15 text-pink-600 dark:text-pink-400">(18+)</span>}
              {/* 单源卡片没有展开列表，画质只能在这里露出；失败态可点重试 */}
              {showQuality && singleKey && (
                <QualityBadge
                  entry={qualities[singleKey]}
                  loading={probing[singleKey]}
                  onRetry={singleItem ? () => retry([singleItem]) : undefined}
                />
              )}
            </div>
            {!!tags.length && <p className="truncate text-sm text-muted mb-1" title={tags.join(' · ')}>{tags.slice(0, 3).join(' · ')}</p>}
            {catalogSection !== 'anime' && (synopsis || group.remarks || !showCatalogMetadata) &&
              <p className="text-sm text-muted line-clamp-2 mb-2">{synopsis || group.remarks || '暂无介绍'}</p>}
          </div>
          {!showCatalogMetadata && <div className="flex items-center justify-between gap-1.5 mt-auto pt-1.5 border-t border-line">
            {sourceSummary}
            {multi && (
              <span className="flex items-center gap-1 shrink-0">
                {/* 收起态先给结论：最高画质比「N 个来源」更影响要不要点开 */}
                {progress.best && (
                  <span
                    className="tag bg-accent/15 text-accent font-medium"
                    title={
                      progress.known < progress.total
                        ? `已探到 / 实测的最高画质（${progress.known}/${progress.total} 个来源已有结论）`
                        : '已探到 / 实测的最高画质'
                    }
                  >
                    {progress.best}
                  </span>
                )}
                <svg
                  className={cn('w-4 h-4 text-faint transition-transform', expanded && 'rotate-180')}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </span>
            )}
          </div>}
        </div>
      </div>

      {showCatalogMetadata ? (
        <div className="flex items-center justify-between gap-2 border-t border-line px-2.5 py-1.5">
          {sourceSummary}
          {manualSourceButton}
        </div>
      ) : multi && (
        <div className="border-t border-line px-2.5 py-1.5 flex items-center justify-between text-sm text-faint">
          <span>自动优选清晰流畅的来源</span>
          {manualSourceButton}
        </div>
      )}
      {multi && expanded && (
        <div className="border-t border-line p-2.5 animate-fade-in">
          <div className="flex items-baseline justify-between gap-2 mb-1.5">
            <p className="text-[10px] text-faint">
              选择来源
              {sharedRemarks ? ` · 均 ${sharedRemarks}` : ''}
            </p>
            {progress.total > 0 &&
              (progress.done < progress.total ? (
                <p className="text-[10px] text-faint tabular-nums">
                  探测中 {progress.done}/{progress.total}
                </p>
              ) : (
                // 探完后「3/3」已经没有信息量，换成用户真正要的结论
                <p className="text-[10px] text-accent tabular-nums">
                  {progress.best ? `最高 ${progress.best}` : '未能探到画质'}
                  {progress.failed > 0 ? ` · ${progress.failed} 源未探到` : ''}
                </p>
              ))}
          </div>
          {/*
            单列全宽行：两列在卡片实际宽度（约 330px）下每列只剩 148px，
            源名必截断，且源数为奇数时必然留半行空。一行内「源名 / 画质 / 集数 / 播放」
            四段排开，信息密度更高也更容易纵向扫读。
          */}
          <div className="flex flex-col gap-1.5">
            {sortedItems.map((item) => {
              const itemKey = qualityKey(item.sourceKey, item.vodId);
              const label = compactRemarks(item.remarks);
              const isBest = itemKey === bestKey;
              return (
                <div
                  key={`${item.sourceKey}_${item.vodId}`}
                  role="button"
                  tabIndex={0}
                  className={cn(
                    'group flex w-full min-w-0 items-center gap-2 rounded-lg border px-2.5 py-2',
                    'text-sm transition-all cursor-pointer',
                    'bg-chip hover:border-accent hover:bg-accent/10',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
                    isBest ? 'border-accent/50' : 'border-line',
                    item.isAdult && 'border-pink-500/30'
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(item, [item], true);
                  }}
                  onKeyDown={(e) => {
                    // 不拦冒泡会连带触发整卡的 activate（外层 div 也在监听 Enter/Space）
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    e.stopPropagation();
                    onOpen(item, [item], true);
                  }}
                  aria-label={`使用 ${item.sourceName} 播放${label && !sharedRemarks ? `，${label}` : ''}`}
                >
                  <span className="font-medium text-content truncate flex-1 min-w-0">{item.sourceName}</span>
                  {showQuality && <QualityBadge
                    entry={qualities[itemKey]}
                    loading={probing[itemKey]}
                    onRetry={() => retry([item])}
                    // 定宽 + 等宽数字：三行的 360P / 540P / 1080P 左缘对齐，不随字符数抖动
                    className="min-w-[3.25rem] justify-center tabular-nums"
                  />}
                  {/* 集数一致时已提到表头，逐行不再重复 */}
                  {!sharedRemarks && label && (
                    <span className="text-faint shrink-0 tabular-nums">{label}</span>
                  )}
                  <svg
                    className="w-3.5 h-3.5 text-accent shrink-0 transition-transform group-hover:translate-x-0.5"
                    fill="currentColor"
                    viewBox="0 0 24 24"
                    aria-hidden
                  >
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** 影片卡片：封面加载失败时逐级降级到占位图（未聚合的单一结果使用） */
export function VideoCard({ item, onClick }: { item: SearchResultItem; onClick: () => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  const showImg = !!item.pic && !imgFailed;

  return (
    <div
      className="card cursor-pointer hover:scale-[1.02] hover:shadow-md h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          // 阻止空格触发页面滚动（AggregatedCard 已是此写法，此处对齐）
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className="flex h-full">
        {showImg ? (
          <div className="relative flex-shrink-0 w-[105px] sm:w-[120px] aspect-[2/3] bg-chip">
            <SmartImage
              url={item.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={item.name}
              className="h-full w-full object-cover"
              onExhausted={() => setImgFailed(true)}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent" />
          </div>
        ) : (
          <div className="flex-shrink-0 w-[105px] sm:w-[120px] aspect-[2/3] bg-chip flex items-center justify-center">
            <svg className="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16m10-16v16M3 6a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm8 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6z" />
            </svg>
          </div>
        )}

        <div className="p-2.5 flex flex-col flex-grow min-w-0">
          <div className="flex-grow">
            <h3 className="font-semibold text-base text-content mb-1.5 line-clamp-2" title={item.name}>
              {item.name}
            </h3>
            <div className="flex flex-wrap gap-1 mb-1.5">
              {item.typeName && <span className="tag bg-accent/15 text-accent">{item.typeName}</span>}
              {item.year && <span className="tag bg-purple-500/15 text-purple-600 dark:text-purple-300">{item.year}</span>}
            </div>
            <p className="text-sm text-muted line-clamp-2 mb-2">{formatRemarks(item.remarks) || '暂无介绍'}</p>
          </div>
          <div className="flex items-center justify-between mt-auto pt-1.5 border-t border-line">
            <span className="tag bg-chip text-muted truncate max-w-[80%]">{item.sourceName}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Independent live scores, with a focus/hover preview that does not move adjacent cards. */
export function DoubanCard({ item, onClick, posterBadge }: { item: { title: string; cover: string; rating?: string; year?: string; kind?: FollowKind; doubanId?: string; bangumiId?: string; regions?: string[]; providerLabels?: string[]; doubanRating?: number; imdbRating?: number; bangumiRating?: number; ratingKey?: string; imdbState?: 'ready' | 'unavailable' | 'retry' }; onClick: () => void; posterBadge?: ReactNode }) {
  const mode = useAppStore((s) => s.imageProxyMode), customProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [item.cover]);
  return <div className="poster-tile"><div data-rating-key={item.ratingKey} className="card poster-card" role="button" tabIndex={0} aria-label={`${item.title}，查看详情与选集`} onClick={onClick} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onClick(); } }}>
    <div className="poster-art">{item.cover && !imgFailed ? <SmartImage url={item.cover} mode={mode} customProxy={customProxy} alt="" className="poster-image" onExhausted={() => setImgFailed(true)} /> : <div className="poster-placeholder"><span>YY<span>TV</span></span><p>{item.title}</p></div>}
      {posterBadge}
      <div className="poster-hover" aria-hidden><span className="poster-play">▶</span><span>详情与选集</span></div>
      {item.rating && <span className="poster-original-rating">★ {item.rating}</span>}
    </div>
    <div className="poster-caption"><h3 title={item.title}>{item.title}</h3><p className="poster-meta" title={[item.year, item.regions?.join(' / ')].filter(Boolean).join(' · ')}>{[item.year, item.regions?.join(' / ')].filter(Boolean).join(' · ') || '年份 / 地区未知'}</p>
      {item.providerLabels && <><div className="poster-scores"><span>豆瓣 <strong>{item.doubanRating?.toFixed(1) || '—'}</strong></span><span title={item.imdbState === 'retry' ? '稍后自动重试' : item.imdbState === 'unavailable' ? '暂无评分或无法准确匹配' : 'IMDb 评分自动更新'}>IMDb <strong>{item.imdbRating?.toFixed(1) || (item.ratingKey && !item.imdbState ? '…' : '—')}</strong></span>{item.bangumiRating !== undefined && <span>Bangumi <strong>{item.bangumiRating.toFixed(1)}</strong></span>}</div><p className="poster-providers">{item.providerLabels.join(' / ')}</p></>}
    </div>
  </div><FollowButton item={item} compact className="poster-follow" /></div>;
}
