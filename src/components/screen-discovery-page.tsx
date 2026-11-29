'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { SCREEN_DISCOVERY_SECTIONS, screenDiscoveryCharts, screenDiscoverySelection, screenDiscoveryUrl, type ScreenKind } from '@/lib/screen-discovery';
import type { RecommendItem } from '@/lib/recommend-catalog';
import { isInDisabledSubscription, isSourceDisabled, resolveSource, useAppStore } from '@/lib/store';
import { sourcesForKind } from '@/lib/source-policy';
import { Header } from './header';
import { SiteFooter } from './site-footer';
import { DetailModal } from './detail-modal';
import { ScreenDiscoveryLinks } from './screen-discovery-links';
import { DiscoveryCards } from './screen-discovery-section';
import { useScreenDiscovery } from './use-screen-discovery';
import { InfiniteCatalogLoader } from './infinite-catalog-loader';
import { Icon } from './icon';
import { useToast } from './toast';

export function ScreenDiscoveryPage({ kind }: { kind: ScreenKind }) {
  const router = useRouter(), params = useSearchParams(), { toast } = useToast();
  const rawSection = params.get('section'), rawChart = params.get('chart'), selection = screenDiscoverySelection(kind, rawSection, rawChart);
  const section = SCREEN_DISCOVERY_SECTIONS[kind].find(section => section.id === selection.section)!;
  const label = kind === 'movie' ? '电影' : '剧集';
  const [selected, setSelected] = useState<RecommendItem | null>(null);
  const customAPIs = useAppStore(state => state.customAPIs), envSources = useAppStore(state => state.envSources), selectedKeys = useAppStore(state => state.selectedKeys);
  const sourcePreferences = useAppStore(state => state.sourcePreferences), sourceHealth = useAppStore(state => state.sourceHealth), subscriptions = useAppStore(state => state.subscriptions);
  const sources = useMemo(() => sourcesForKind([...new Set(selectedKeys)].map(key => resolveSource({ customAPIs, envSources, sourcePreferences }, key))
    .filter((source): source is NonNullable<typeof source> => !!source && !isSourceDisabled({ sourceHealth }, source.key) && !isInDisabledSubscription({ subscriptions }, source.key)), kind), [customAPIs, envSources, selectedKeys, sourcePreferences, sourceHealth, subscriptions, kind]);
  const { query, entries, warnings } = useScreenDiscovery(kind, selection), first = query.data?.pages[0];
  const pick = (item: RecommendItem) => { if (!sources.length) { toast('请先添加并勾选点播源', 'warning'); return; } setSelected(item); };
  useEffect(() => {
    if ((rawSection !== null && rawSection !== selection.section) || (rawChart !== null && rawChart !== selection.chart)) router.replace(screenDiscoveryUrl(kind, selection.section, selection.chart), { scroll: false });
  }, [kind, rawSection, rawChart, selection.section, selection.chart, router]);
  return <div className="min-h-screen flex flex-col">
    <Header showSearch catalogKind={kind} onCatalogKind={next => router.push(next === 'featured' ? '/' : `/?kind=${next}`)} />
    <main className="cinema-home screen-discovery-page flex-1" role="tabpanel" id="recommend-catalog-panel" aria-labelledby={`recommend-category-${kind}`}>
      <header className="screen-discovery-heading"><Link href={`/?kind=${kind}`} className="anime-back-link">← 返回{label}</Link><p className="section-kicker">{label} · 精选片单</p><h1>{section.title}</h1><p>{section.description}</p></header>
      <ScreenDiscoveryLinks kind={kind} current={selection.section} chart={selection.chart} />
      {selection.section === 'ranking' && kind === 'tv' && <nav className="screen-chart-tabs" aria-label="剧集榜单">{screenDiscoveryCharts(kind).map(chart => <Link key={chart.id} href={screenDiscoveryUrl(kind, 'ranking', chart.id)} aria-current={selection.chart === chart.id ? 'page' : undefined} scroll={false}>{chart.label}</Link>)}</nav>}
      <section aria-label={`${section.title}片单`}>
        <div className="discovery-page-toolbar"><p aria-live="polite">{first ? <>{first.rankLabel && <span>{first.rankLabel} · </span>}已展示 {entries.length} 部{first.sourceTotal !== undefined && ` · 来源共 ${first.sourceTotal} 条`}</> : '正在读取片单…'}</p><button type="button" className="btn-ghost" disabled={query.isFetching} onClick={() => void query.refetch()}><Icon name="refresh" className="w-4 h-4" />刷新{selection.section === 'ranking' ? '榜单' : '片单'}</button></div>
        {(warnings.length > 0 || query.isError) && <div className="anime-discovery-error" role="status"><div><p>{entries.length ? '部分内容暂未刷新，已保留可浏览的片单。' : '此栏目暂时无法加载，请稍后重试。'}</p>{warnings.length > 0 && <details><summary>查看详情</summary>{warnings.map(warning => <p key={warning}>{warning}</p>)}</details>}</div><button type="button" className="btn-ghost" disabled={query.isFetching} onClick={() => void query.refetch()}>重试</button></div>}
        {query.isPending ? <div className="catalog-grid" role="status" aria-label="正在加载推荐片单">{Array.from({ length: 12 }, (_, index) => <div key={index} className="discovery-poster-skeleton animate-pulse" />)}</div>
          : entries.length ? <div className="catalog-grid discovery-full-grid"><DiscoveryCards entries={entries} ranked={selection.section === 'ranking'} rankLabel={first?.rankLabel} onPick={pick} /></div>
            : !query.isError && <p className="catalog-empty">当前没有可展示的影片。</p>}
        {query.hasNextPage && <InfiniteCatalogLoader loading={query.isFetchingNextPage} error={query.isFetchNextPageError} auto={!!entries.length || (query.data?.pages.length || 0) < 2} onLoad={() => query.fetchNextPage()} />}
        {first && !query.hasNextPage && <p className="catalog-end">当前{selection.section === 'ranking' ? '榜单' : '片单'}已全部加载</p>}
      </section>
    </main>
    <SiteFooter />
    <DetailModal navigationKey={params.toString()} key={selected?.id || 'closed'} item={null} lookupTitle={selected?.title} recommendation={selected || undefined} sources={sources} onClose={() => setSelected(null)} />
  </div>;
}
