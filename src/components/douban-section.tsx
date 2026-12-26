'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import { RECOMMEND_CATEGORIES as CATEGORIES, CATALOG_REGIONS, DEFAULT_CATALOG_FILTERS, filterRecommendations, mergeRecommendations, readCatalogFilters, sortRecommendations, type CatalogFilters, type RecommendKind, type RecommendItem } from '@/lib/recommend-catalog';
import { BANGUMI_FORMATS, BANGUMI_ORIGINS, catalogYearOptions } from '@/lib/recommend-filters';
import { catalogCapabilities, hasBangumiConditions, providerSupportsGenre, transitionCatalogFilters } from '@/lib/recommend-filter-policy';
import { DoubanCard } from './video-card';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';
import { defaultAnime } from '@/lib/anime-recommendations';
import { CatalogHero } from './catalog-hero';
import { ContinueWatching } from './continue-watching';
import { Drawer } from './drawer';
import { Icon } from './icon';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { FeaturedRecommendations } from './featured-recommendations';
import { BangumiWeeklySchedule } from './bangumi-weekly-schedule';
import { MonthlyAnimeRecommendations } from './monthly-anime-recommendations';
import { AnimeDiscoveryLinks } from './anime-discovery-links';
import { ScreenDiscoverySection } from './screen-discovery-section';

const RATINGS = [{ value: '', label: '不限' }, ...[6, 7, 8, 9].map((n) => ({ value: String(n), label: `${n} 分及以上` }))];
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const PERSIST_KEY = 'libretv-recommend-catalog-v1';
type PerKind = Record<RecommendKind, CatalogFilters>;
const initialFilters = (): PerKind => ({ movie: { ...DEFAULT_CATALOG_FILTERS }, tv: { ...DEFAULT_CATALOG_FILTERS, kind: 'tv' }, anime: { ...DEFAULT_CATALOG_FILTERS, kind: 'anime' } });

/** Provider data is combined by the local backend; category filters persist independently. */
type CatalogProps = { onPick: (title: string, item?: RecommendItem) => void; kind: RecommendKind | 'featured'; onKindChange: (kind: RecommendKind | 'featured') => void };
export function RecommendSection({ onPick, kind, onKindChange }: CatalogProps) {
  const enabled = useAppStore((s) => s.doubanEnabled);
  return enabled ? kind === 'featured' ? <FeaturedRecommendations onPick={onPick} onBrowse={onKindChange} /> : <RecommendationCatalog onPick={onPick} kind={kind} /> : null;
}

function RecommendationCatalog({ onPick, kind }: { onPick: (title: string, item?: RecommendItem) => void; kind: RecommendKind }) {
  const [filterOpen, setFilterOpen] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [perKind, setPerKind] = useState(initialFilters);
  const [hydrated, setHydrated] = useState(false);
  const filters = perKind[kind];
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PERSIST_KEY) || 'null');
      if (saved) {
        const restored = initialFilters();
        for (const category of CATEGORIES) if (saved.filters?.[category.id]) restored[category.id] = readCatalogFilters(new URLSearchParams({ ...saved.filters[category.id], kind: category.id }), true);
        setPerKind(restored);
        localStorage.setItem(PERSIST_KEY, JSON.stringify({ ...saved, filters: restored }));
      }
    } catch { /* An invalid saved filter must not prevent browsing. */ }
    try { localStorage.removeItem('libretv-catalog-layout-v1'); } catch { /* Retired layout preference. */ }
    setHydrated(true);
  }, []);
  useEffect(() => {
    if (hydrated) try { localStorage.setItem(PERSIST_KEY, JSON.stringify({ kind, filters: perKind })); } catch { /* Optional preference. */ }
  }, [kind, perKind, hydrated]);
  const update = (patch: Partial<CatalogFilters>) => setPerKind((previous) => ({ ...previous, [kind]: transitionCatalogFilters(previous[kind], patch) }));
  const resetFilters = () => update({ ...DEFAULT_CATALOG_FILTERS, kind });
  const resetButton = <button type="button" className="filter-reset" aria-label="重置筛选" data-tooltip="重置筛选" onClick={resetFilters}><Icon name="undo" className="w-4 h-4" /></button>;
  const changeSource = (source: string) => update({ source: source as CatalogFilters['source'] });
  const query = useInfiniteQuery({
    queryKey: ['recommend-catalog', filters], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.recommendations(filters, pageParam, signal),
    getNextPageParam: (last, pages) => {
      if (last.nextStart === undefined) return undefined;
      // A provider ignoring its cursor must not create an endless repeat loop.
      const previousIds = new Set(pages.slice(0, -1).flatMap((p) => p.items.map((x) => x.id)));
      if (last.items.length && last.items.every((x) => previousIds.has(x.id))) return undefined;
      return last.nextStart;
    },
    enabled: hydrated,
  });
  const rawItems = useMemo(() => mergeRecommendations(query.data?.pages.flatMap((p) => p.items) || []), [query.data]);
  const movieYear = kind === 'movie' ? String(new Date().getFullYear()) : '';
  const loadYearlyMovies = !!movieYear && !filters.year && filters.source !== 'hot-list';
  const yearFilters = { ...filters, year: movieYear, source: 'douban' as const, sort: 'heat' as const };
  const yearlyMovies = useQuery({
    queryKey: ['movie-hero-year', yearFilters], enabled: hydrated && loadYearlyMovies,
    queryFn: ({ signal }) => api.recommendations(yearFilters, 0, signal), staleTime: 10 * 60 * 1000, retry: false,
  });
  const ratedItems = useMemo(() => loadYearlyMovies && yearlyMovies.data?.items.length
    ? mergeRecommendations([...rawItems, ...yearlyMovies.data.items]) : rawItems, [rawItems, loadYearlyMovies, yearlyMovies.data]);
  const ratings = useAutoRecommendRatings(ratedItems, hydrated);
  const heroItems = filterRecommendations(ratings.items, filters);
  const mainIds = useMemo(() => new Set(rawItems.map(item => item.id)), [rawItems]);
  const items = sortRecommendations(ratedItems === rawItems ? heroItems : heroItems.filter(item => mainIds.has(item.id)), filters.sort);
  const ratingLoading = ratings.loading;
  const errors = [...new Set(query.data?.pages.flatMap((p) => p.feeds.filter((f) => f.error).map((f) => `${f.label}：${f.error}`)) || [])];
  const feeds = query.data?.pages[0]?.feeds || [];
  const yearOptions = useMemo(() => catalogYearOptions(), []);
  const anime = kind === 'anime';
  const capabilities = catalogCapabilities(filters);
  const calendar = capabilities.calendar;
  const bangumiOnly = anime && (hasBangumiConditions(filters) || !providerSupportsGenre(filters, 'douban'));
  const filterHelp = calendar ? '本周放送来自 Bangumi 当前时间表；查找历史年份、季度或题材，请切回“动画片库”。'
    : filters.source === 'hot-list' && filters.hotList === 'baidu_teleplay' ? '百度热播剧榜仅提供片名与封面，年份、地区和题材筛选已隐藏。'
      : filters.source === 'hot-list' ? `${anime ? '仅收录电影周榜中的动画电影，不使用剧集或综艺榜。' : '榜单仅覆盖当前上榜作品。'}年份等条件筛选当前上榜内容；查找历史片库可切换推荐来源。`
        : bangumiOnly ? '当前动漫条件只使用 Bangumi 提供的完整记录，其他来源不具备这些筛选信息。'
          : '按年份、地区和题材查找片库；向下滚动会继续加载影片。';
  const resultSummary = `已聚合 ${rawItems.length} 部 · 符合筛选 ${items.length} 部`;

  const cards = (list: typeof items) => list.map((item) => <DoubanCard key={item.id} item={{ ...item, providerLabels: item.providers.map((p) => p === 'douban' ? '豆瓣' : p === 'bangumi' ? 'Bangumi' : '榜单') }} onClick={() => onPick(item.title, item)} />);
  const filterContent = <>
          <div className="filter-fields">
            {capabilities.showSource ? <FilterSelect label="推荐来源" value={filters.source} options={capabilities.sources} onChange={changeSource} /> : <p className="filter-help">推荐来源：Bangumi 本周放送</p>}
            {capabilities.showTvType && <FilterSelect label="内容" value={filters.tvType} options={[{ value: '', label: '全部' }, { value: 'series', label: '电视剧' }, { value: 'variety', label: '综艺' }]} onChange={(tvType) => update({ tvType: tvType as CatalogFilters['tvType'] })} />}
            {capabilities.showMode && <FilterSelect label="浏览范围" value={filters.mode} options={[{ value: 'catalog', label: '动画片库' }, { value: 'calendar', label: '本周放送' }]} onChange={(mode) => update({ mode: mode as CatalogFilters['mode'] })} />}
            {capabilities.showYear && <FilterSelect label="年份" value={filters.year} options={yearOptions} onChange={(year) => update({ year })} />}
            {capabilities.showRegion && <RegionFilter value={filters.region} onChange={(region) => update({ region })} />}
            {capabilities.showGenre && <FilterSelect label="题材" value={filters.genre} options={options(capabilities.genres, '全部题材')} onChange={(genre) => update({ genre })} />}
            <FilterSelect label="豆瓣评分" value={filters.minDouban} options={RATINGS} onChange={(minDouban) => update({ minDouban })} />
            <FilterSelect label="IMDb 评分" value={filters.minImdb} options={RATINGS} onChange={(minImdb) => update({ minImdb })} />
          </div>
          <div className="filter-fields">
            <FilterSelect label="排序" value={filters.sort} options={capabilities.sorts} onChange={(sort) => update({ sort: sort as CatalogFilters['sort'] })} />
            {capabilities.showHotList && <FilterSelect label="榜单" value={filters.hotList} options={[{ value: '', label: '全部榜单' }, ...capabilities.hotLists.map((list) => ({ value: list.id, label: list.label }))]} onChange={(hotList) => update({ hotList })} />}
            {capabilities.collections.length > 0 && <FilterSelect label="豆瓣片单" value={filters.doubanTag} options={options(capabilities.collections, '默认片库')} onChange={(doubanTag) => update({ doubanTag })} />}
            {capabilities.showWeekday && <FilterSelect label="放送星期" value={filters.weekday} options={[{ value: '', label: '整周' }, ...WEEKDAYS.map((label, i) => ({ value: String(i + 1), label }))]} onChange={(weekday) => update({ weekday })} />}
            {capabilities.showNativeAnime && <>
              {capabilities.showQuarter && <FilterSelect label="季度" value={filters.quarter} options={[{ value: '', label: '全年' }, ...['冬季（1—3 月）', '春季（4—6 月）', '夏季（7—9 月）', '秋季（10—12 月）'].map((label, i) => ({ value: String(i + 1), label }))]} onChange={(quarter) => update({ quarter })} />}
              <FilterSelect label="动画形式" value={filters.format} options={options(BANGUMI_FORMATS, '全部形式')} onChange={(format) => update({ format })} />
              <FilterSelect label="改编来源" value={filters.origin} options={options(BANGUMI_ORIGINS, '全部来源')} onChange={(origin) => update({ origin })} />
            </>}
            {capabilities.showBangumiScore && <FilterSelect label="Bangumi 评分" value={filters.minBangumi} options={RATINGS} onChange={(minBangumi) => update({ minBangumi })} />}
          </div>
    <p className="filter-help">{kind === 'tv' && <>剧集包含电视剧与综艺，可通过“内容”筛选。<br /></>}{filterHelp}<br />评分自动更新，未知值显示“—”，评分筛选会排除未知值。排序作用于当前已加载的内容。</p>
  </>;
  return <section aria-label="聚合推荐" role="tabpanel" id="recommend-catalog-panel" aria-labelledby={`recommend-category-${kind}`}>
    <CatalogHero key={kind} scope={kind} balanceAnime={defaultAnime(filters)} items={heroItems} onPick={onPick} priorityYear={movieYear}
      loading={query.isPending || (loadYearlyMovies && yearlyMovies.isPending)} />
    <ContinueWatching kind={kind} />
    <div className="catalog-library">
      {anime && <><AnimeDiscoveryLinks /><BangumiWeeklySchedule onPick={onPick} /><MonthlyAnimeRecommendations onPick={onPick} /></>}
      {!anime && <ScreenDiscoverySection kind={kind as 'movie' | 'tv'} onPick={item => onPick(item.title, item)} />}
      <div className="catalog-toolbar"><div className="catalog-filter-actions">
        <button className="filter-toggle-desktop" type="button" aria-expanded={sidebarExpanded} aria-controls="catalog-filter-panel" onClick={() => setSidebarExpanded((previous) => !previous)}><Icon name="filter" className="w-4 h-4" />筛选<Icon name="chevronDown" className={cn('filter-chevron w-3 h-3', sidebarExpanded && 'is-expanded')} /></button>
        <button className="filter-toggle-compact" type="button" aria-expanded={filterOpen} aria-haspopup="dialog" onClick={() => setFilterOpen(true)}><Icon name="filter" className="w-4 h-4" />筛选<Icon name="chevronDown" className="w-3 h-3" /></button>
        {resetButton}
      </div><div className="catalog-heading"><div><p className="section-kicker">发现好片</p><h2>{calendar ? '本周放送' : '热门推荐'}</h2></div></div></div>
    <div className={cn('catalog-layout', sidebarExpanded && 'filters-expanded')}>
      <aside id="catalog-filter-panel" className="catalog-sidebar" aria-label="片库筛选" hidden={!sidebarExpanded}>{filterContent}</aside>
      <div className="catalog-results">
        <div className="catalog-summary" aria-live="polite"><span>{query.isPending ? '正在聚合推荐…' : resultSummary}{ratingLoading ? ' · IMDb 评分更新中' : ratings.retrying ? ' · 部分评分稍后自动重试' : ''}</span><span>{feeds.filter((f) => !f.error).map((f) => `${f.label} ${f.count}`).join(' · ')}</span></div>
        {errors.length > 0 && <div role="status" className="catalog-warning"><p>部分推荐来源暂未获取，其余内容可继续浏览。</p><details><summary>查看详情</summary>{errors.map((error) => <p key={error}>{error}</p>)}</details><button type="button" className="text-accent" onClick={() => void query.refetch()}>重试不可用来源</button></div>}
        {query.isPending ? <GridSkeleton /> : query.isError && !rawItems.length ? <div role="alert" className="catalog-empty"><p>{query.error.message}</p><button type="button" className="btn-ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>重试</button></div> : items.length ? <div className="primary-catalog"><div className="catalog-grid">{cards(items)}</div></div> : <p className="catalog-empty">{ratingLoading ? '正在核对真实评分，请稍候…' : '当前没有符合条件的影片，可调整筛选或继续加载。'}</p>}
        {query.hasNextPage && <InfiniteCatalogLoader loading={query.isFetchingNextPage || (ratingLoading && !items.length)} error={query.isFetchNextPageError} auto={!!items.length || (query.data?.pages.length || 0) < 2} onLoad={() => query.fetchNextPage()} />}
        {!query.hasNextPage && rawItems.length > 0 && <p className="catalog-end">当前来源与筛选范围已全部加载</p>}
      </div>
    </div>
    </div>
    <Drawer open={filterOpen} onClose={() => setFilterOpen(false)} title="片库筛选" width="max-w-sm" headerAction={resetButton}><div className="catalog-filter-drawer">{filterContent}</div></Drawer>
  </section>;
}
function options(values: readonly string[], all: string) { return [{ value: '', label: all }, ...values.map((value) => ({ value, label: value }))]; }
function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  return <label className="flex min-w-0 flex-col gap-1 text-xs text-muted"><span>{label}</span><span className="catalog-select-wrap"><select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} className="catalog-select">{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select><Icon name="chevronDown" className="catalog-select-arrow" /></span></label>;
}
function GridSkeleton() {
  return <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">{Array.from({ length: 16 }, (_, i) => <div key={i}><div className="aspect-[2/3] rounded-lg bg-chip animate-pulse" /><div className="h-3 mt-2 rounded bg-chip animate-pulse" /></div>)}</div>;
}

function RegionFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId();
  return <fieldset className="region-filter"><legend>地区</legend>{['', ...CATALOG_REGIONS].map((region) => <label key={region} className={cn(value === region && 'is-active')}><input type="radio" name={`region-${id}`} value={region} checked={value === region} onChange={() => onChange(region)} /><span>{region || '全部地区'}</span></label>)}</fieldset>;
}
