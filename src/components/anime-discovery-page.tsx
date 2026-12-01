'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { isInDisabledSubscription, isSourceDisabled, resolveSource, useAppStore } from '@/lib/store';
import { sourcesForKind } from '@/lib/source-policy';
import { ANIME_WEEKDAYS, ANIME_SCHEDULE_SELECTIONS, animeDiscoverySection, animeScheduleDay, animeScheduleSelection, animeWeek, type AnimeScheduleSelection } from '@/lib/anime-calendar';
import type { AnimeRankingEntry, RecommendItem } from '@/lib/recommend-catalog';
import { Header } from './header';
import { SiteFooter } from './site-footer';
import { DetailModal } from './detail-modal';
import { DoubanCard } from './video-card';
import { AnimeDiscoveryLinks } from './anime-discovery-links';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { Icon } from './icon';
import { useAutoRecommendRatings } from './use-auto-recommend-ratings';
import { useLocalCalendarDate } from './use-local-calendar-date';
import { useToast } from './toast';

export function AnimeDiscoveryPage({ view }: { view: 'ranking' | 'schedule' }) {
  const router = useRouter(), { toast } = useToast();
  const params = useSearchParams();
  const [selected, setSelected] = useState<RecommendItem | null>(null);
  const customAPIs = useAppStore(state => state.customAPIs), envSources = useAppStore(state => state.envSources), selectedKeys = useAppStore(state => state.selectedKeys);
  const sourcePreferences = useAppStore(state => state.sourcePreferences), sourceHealth = useAppStore(state => state.sourceHealth), subscriptions = useAppStore(state => state.subscriptions);
  const sources = useMemo(() => sourcesForKind([...new Set(selectedKeys)].map(key => resolveSource({ customAPIs, envSources, sourcePreferences }, key))
    .filter((source): source is NonNullable<typeof source> => !!source && !isSourceDisabled({ sourceHealth }, source.key) && !isInDisabledSubscription({ subscriptions }, source.key)), 'anime'), [customAPIs, envSources, selectedKeys, sourcePreferences, sourceHealth, subscriptions]);
  const pick = (item: RecommendItem) => { if (!sources.length) { toast('请先添加并勾选点播源', 'warning'); return; } setSelected(item); };
  return <div className="min-h-screen flex flex-col">
    <Header showSearch catalogKind="anime" onCatalogKind={kind => router.push(kind === 'featured' ? '/' : `/?kind=${kind}`)} />
    <main className="cinema-home anime-discovery-page flex-1" role="tabpanel" id="recommend-catalog-panel" aria-labelledby="recommend-category-anime">
      <header className="anime-discovery-heading"><Link href="/?kind=anime" className="anime-back-link">← 返回动漫</Link><p className="section-kicker">动漫 · BANGUMI</p><h1>{view === 'ranking' ? '热度排行榜' : '新番时间表'}</h1></header>
      <AnimeDiscoveryLinks current={animeDiscoverySection(view, params.get('day'))} />
      {view === 'ranking' ? <AnimeRankingPanel onPick={pick} /> : <AnimeSchedulePanel onPick={pick} />}
    </main>
    <SiteFooter />
    <DetailModal navigationKey={params.toString()} key={selected?.id || 'closed'} item={null} lookupTitle={selected?.title} recommendation={selected || undefined} sources={sources} onClose={() => setSelected(null)} />
  </div>;
}

function DiscoverySkeleton({ label }: { label: string }) {
  return <div className="catalog-grid anime-discovery-skeleton" role="status" aria-label={label}>{Array.from({ length: 8 }, (_, i) => <div className="animate-pulse" key={i} />)}</div>;
}

function AnimeRankingPanel({ onPick }: { onPick: (item: RecommendItem) => void }) {
  const filterAdult = useAppStore(state => state.yellowFilter), queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: ['anime-ranking', filterAdult], initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.animeRanking(pageParam, filterAdult, signal),
    getNextPageParam: (last, pages) => {
      const seen = new Set(pages.slice(0, -1).flatMap(page => page.entries.map(entry => entry.item.id)));
      return last.entries.length && last.entries.every(entry => seen.has(entry.item.id)) ? undefined : last.nextOffset;
    }, staleTime: 600000, gcTime: 3600000, retry: 1,
  });
  const entries = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages.flatMap(page => page.entries) || []).filter(entry => { if (seen.has(entry.item.id)) return false; seen.add(entry.item.id); return true; });
  }, [query.data]);
  const rawItems = useMemo(() => entries.map(entry => entry.item), [entries]);
  const ratings = useAutoRecommendRatings(rawItems, true), rated = new Map(ratings.items.map(item => [item.id, item]));
  const first = query.data?.pages[0];
  return <section aria-label="完整动漫热度排行榜">
    <div className="anime-page-toolbar"><div><p>按近 30 天在看人数排序</p><span>{first ? `已展示 ${entries.length} 部 · 当前榜单 ${first.total} 条` : '向下滚动浏览完整榜单'}</span></div><button type="button" className="btn-ghost" disabled={query.isFetching} onClick={() => void queryClient.resetQueries({ queryKey: ['anime-ranking', filterAdult], exact: true })}><Icon name="refresh" className="w-4 h-4" />刷新榜单</button></div>
    {query.isPending ? <DiscoverySkeleton label="正在加载热度排行榜" /> : query.isError && !query.data ? <DiscoveryError message="热度排行榜暂时无法加载" loading={query.isFetching} onRetry={() => void query.refetch()} />
      : entries.length ? <div className="catalog-grid anime-ranking-grid">{entries.map((entry: AnimeRankingEntry) => {
        const item = rated.get(entry.item.id) || entry.item;
        return <article className="anime-ranking-card" key={entry.item.id} aria-label={`热度第 ${entry.rank} 名 ${item.title}`}>
          <span className={`anime-rank-number${entry.rank <= 3 ? ' is-top' : ''}`} aria-hidden="true">{String(entry.rank).padStart(2, '0')}</span>
          <DoubanCard item={{ ...item, providerLabels: ['Bangumi'] }} onClick={() => onPick(entry.item)} />
          <p className="anime-rank-heat">{entry.heat !== undefined ? <><strong>{entry.heat.toLocaleString('zh-CN')}</strong> 人在看</> : '暂无在看人数'}</p>
        </article>;
      })}</div> : !query.hasNextPage && <p className="catalog-empty">当前没有可展示的榜单条目。</p>}
    {query.hasNextPage && <InfiniteCatalogLoader loading={query.isFetchingNextPage} error={query.isFetchNextPageError} auto={!!entries.length || (query.data?.pages.length || 0) < 2} onLoad={() => query.fetchNextPage()} />}
    {first && !query.hasNextPage && <p className="catalog-end">当前热度榜已全部加载</p>}
  </section>;
}

function AnimeSchedulePanel({ onPick }: { onPick: (item: RecommendItem) => void }) {
  const date = useLocalCalendarDate(), params = useSearchParams(), router = useRouter();
  const rawSelection = params.get('day'), selection = animeScheduleSelection(rawSelection);
  const day = animeScheduleDay(selection, date), today = animeScheduleDay('today', date), week = animeWeek(date), weekStart = week[0]?.date;
  const datesRef = useRef<HTMLDivElement>(null);
  const [switching, startSwitch] = useTransition();
  const requestedSelection = useRef<AnimeScheduleSelection | null>(null);
  useEffect(() => { if (!switching) requestedSelection.current = null; }, [switching, selection]);
  useEffect(() => {
    if (rawSelection !== null && rawSelection !== selection) router.replace(`/anime/schedule?day=${selection}`, { scroll: false });
  }, [rawSelection, selection, router]);
  useEffect(() => {
    const container = datesRef.current;
    if (!container) return;
    const revealSelection = () => {
      const selected = container.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      if (!selected) return;
      const bounds = container.getBoundingClientRect(), button = selected.getBoundingClientRect();
      if (button.left < bounds.left) container.scrollBy({ left: button.left - bounds.left - 4 });
      else if (button.right > bounds.right) container.scrollBy({ left: button.right - bounds.right + 4 });
    };
    revealSelection();
    const observer = new ResizeObserver(revealSelection); observer.observe(container);
    return () => observer.disconnect();
  }, [selection, weekStart]);
  const query = useQuery({ queryKey: ['bangumi-weekly-schedule'], queryFn: ({ signal }) => api.bangumiSchedule(signal), staleTime: 600000, gcTime: 3600000, refetchInterval: 600000, retry: 1 });
  const days = week.filter(value => day === 'all' || value.weekday === day).map(value => ({ ...value, items: query.data?.days.find(d => d.weekday === value.weekday)?.items || [] }));
  const rawItems = useMemo(() => [...new Map((query.data?.days.filter(value => day === 'all' || value.weekday === day).flatMap(value => value.items) || []).map(item => [item.id, item])).values()], [query.data, day]);
  const ratings = useAutoRecommendRatings(rawItems, !!date), rated = new Map(ratings.items.map(item => [item.id, item]));
  const setDay = (value: AnimeScheduleSelection) => {
    if (value === (requestedSelection.current || selection)) return;
    requestedSelection.current = value;
    startSwitch(() => router.push(`/anime/schedule?day=${value}`, { scroll: false }));
  };
  const navigateDay = (event: KeyboardEvent<HTMLButtonElement>, value: AnimeScheduleSelection) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = ANIME_SCHEDULE_SELECTIONS.indexOf(value), count = ANIME_SCHEDULE_SELECTIONS.length;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (index + (event.key === 'ArrowLeft' ? count - 1 : 1)) % count;
    datesRef.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus({ preventScroll: true });
    setDay(ANIME_SCHEDULE_SELECTIONS[next]);
  };
  return <section aria-label="动漫新番放送时间表">
    <div className="anime-page-toolbar"><div><p>{date && week.length ? `${week[0].date} — ${week[6].date}` : '本周放送安排'}</p><span>按 Bangumi 每周放送安排展示，片源上线时间可能不同</span></div><button type="button" className="btn-ghost" disabled={query.isFetching} onClick={() => void query.refetch()}><Icon name="refresh" className="w-4 h-4" />刷新时间表</button></div>
    <div ref={datesRef} className="anime-schedule-tabs" role="group" aria-label="放送日期" aria-busy={switching}>
      <button type="button" aria-pressed={selection === 'today'} onClick={() => setDay('today')} onKeyDown={event => navigateDay(event, 'today')}>今日更新</button>
      {week.map(value => { const selected = String(value.weekday) as AnimeScheduleSelection; return <button key={value.weekday} type="button" aria-pressed={selection === selected} onClick={() => setDay(selected)} onKeyDown={event => navigateDay(event, selected)}><span>{ANIME_WEEKDAYS[value.weekday - 1]}{value.weekday === today && ' · 今天'}</span><small>{value.date.slice(5).replace('-', '/')}</small></button>; })}
      <button type="button" aria-pressed={selection === 'all'} onClick={() => setDay('all')} onKeyDown={event => navigateDay(event, 'all')}>整周</button>
    </div>
    {query.isError && <DiscoveryError message={query.data ? '时间表暂未刷新，显示上次获取的安排' : '新番时间表暂时无法加载'} loading={query.isFetching} onRetry={() => void query.refetch()} />}
    {query.isPending || !date ? <DiscoverySkeleton label="正在加载新番时间表" /> : query.data ? days.map(value => <section className="anime-schedule-day" key={value.weekday} aria-label={`${ANIME_WEEKDAYS[value.weekday - 1]}放送片单`}>
      <header><h2>{value.weekday === today ? '今日更新' : ANIME_WEEKDAYS[value.weekday - 1]}<time dateTime={value.date}>{value.date}</time></h2><span>{value.items.length} 部</span></header>
      {value.items.length ? <div className="catalog-grid">{value.items.map(item => <DoubanCard key={item.id} item={{ ...(rated.get(item.id) || item), providerLabels: ['Bangumi', ANIME_WEEKDAYS[value.weekday - 1]] }} onClick={() => onPick(item)} />)}</div>
        : <p className="anime-schedule-empty">{query.isError && !query.data ? '放送安排暂不可用，请稍后重试。' : '当天暂无放送安排，可切换其他星期或查看整周。'}</p>}
    </section>) : null}
  </section>;
}

function DiscoveryError({ message, loading, onRetry }: { message: string; loading: boolean; onRetry: () => void }) {
  return <div role="status" className="anime-discovery-error"><p>{message}</p><button type="button" className="btn-ghost" disabled={loading} onClick={onRetry}>{loading ? '正在重试…' : '重试'}</button></div>;
}
