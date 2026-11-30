'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { RecommendSection } from '@/components/douban-section';
import { DetailModal } from '@/components/detail-modal';
import { AggregatedCard, aggregateResults } from '@/components/video-card';
import { useAppStore, resolveSource, isInDisabledSubscription, isSourceDisabled } from '@/lib/store';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceSearchOutcome } from '@/lib/types';
import { buildCatalogUrl, formatDisableTtl, validateSourceUrl } from '@/lib/utils';
import { useToast } from '@/components/toast';
import { EmptyState } from '@/components/states';
import { SiteFooter } from '@/components/site-footer';
import type { RecommendKind, RecommendItem } from '@/lib/recommend-catalog';
import { sourcesForKind } from '@/lib/source-policy';
import { knownMediaKind } from '@/lib/history-catalog';
import { ActorSearchResults } from '@/components/actor-search-results';
import { InfiniteCatalogLoader } from '@/components/infinite-catalog-loader';

/**
 * 首页：顶栏搜索（URL ?s= 驱动）与影院式聚合推荐。
 * 搜索状态由 React Query 管理，失败源在结果区顶部以非阻塞方式展示。
 */
/** 搜索结果分批渲染的批大小：一次挂载上千张卡片会明显掉帧 */
const RESULT_PAGE_SIZE = 60;

export default function HomePage() {
  return (
    <Suspense>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const urlQuery = searchParams.get('s') || '';
  // 精确订阅所需字段（对齐 live 页的做法）：搜索流式期间逐源写健康度、
  // 打开设置抽屉/历史面板等无关 store 变化，都不应触发首页整树重渲染
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const sourcePreferences = useAppStore((s) => s.sourcePreferences);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const catalogKind = knownMediaKind(searchParams.get('kind')) || 'featured';
  const changeCatalogKind = (kind: RecommendKind | 'featured') => router.push(buildCatalogUrl(kind), { scroll: false });
  const recommendationsEnabled = useAppStore((s) => s.doubanEnabled);
  const [detailSelection, setDetailSelection] = useState<{ item: SearchResultItem; candidates?: SearchResultItem[]; manual?: boolean } | null>(null);
  const [recommendationTitle, setRecommendationTitle] = useState('');
  const [recommendation, setRecommendation] = useState<RecommendItem | null>(null);
  /** 流式搜索中已结算的源（data 就绪前用于增量渲染） */
  const [streamedOutcomes, setStreamedOutcomes] = useState<SourceSearchOutcome[]>([]);
  // 源名回显：失败/停用提示里显示友好名称而非裸 key
  const sourceName = (key: string) =>
    customAPIs.find((a) => a.key === key)?.name ??
    envSources.find((a) => a.key === key)?.name ??
    key;

  const enabledSources = useMemo(() => {
    // selectedKeys 可能含历史残留的重复 key：按 key 去重，避免同源重复搜索
    const seen = new Set<string>();
    return selectedKeys
      .map((key) => resolveSource({ customAPIs, envSources, sourcePreferences }, key))
      .filter((s): s is NonNullable<typeof s> => {
        if (!s || !validateSourceUrl(s.url) || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      })
      // 自动停用期内的源不参与搜索（到期自动恢复）
      .filter((s) => !isSourceDisabled({ sourceHealth }, s.key))
      // 所属订阅被整体停用的源同样跳过（无损：各源勾选状态保留，重新启用即恢复）
      .filter((s) => !isInDisabledSubscription({ subscriptions }, s.key));
  }, [customAPIs, envSources, sourcePreferences, selectedKeys, sourceHealth, subscriptions]);
  const selectedSources = useMemo(() => sourcesForKind(enabledSources, catalogKind), [enabledSources, catalogKind]);
  const detailSources = useMemo(() => sourcesForKind(enabledSources, recommendation?.kind || catalogKind), [enabledSources, recommendation?.kind, catalogKind]);
  const disabledSources = useMemo(
    () => selectedKeys.filter((key) => isSourceDisabled({ sourceHealth }, key)),
    [selectedKeys, sourceHealth]
  );
  // 来自已关闭订阅的源：勾选状态还在，但本次搜索用不到，必须明确告知
  const offSubscriptionSources = useMemo(
    () =>
      selectedKeys.filter(
        (key) => !isSourceDisabled({ sourceHealth }, key) && isInDisabledSubscription({ subscriptions }, key)
      ),
    [selectedKeys, sourceHealth, subscriptions]
  );

  const actorSearchKey = ['actor-search', urlQuery.slice(0, 100), selectedSources] as const;
  const actorSearch = useInfiniteQuery({
    queryKey: actorSearchKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => api.actorSearch(pageParam ? { cursor: pageParam } : { wd: urlQuery.slice(0, 100), sources: selectedSources }, signal),
    getNextPageParam: page => page.nextCursor,
    enabled: Boolean(urlQuery) && catalogKind !== 'anime',
    staleTime: 15 * 60_000,
    gcTime: 20 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  const isActorSearch = Boolean(actorSearch.data?.pages[0]?.person) && catalogKind !== 'anime';
  const resolvingActor = Boolean(urlQuery) && catalogKind !== 'anime' && actorSearch.isPending;
  // A slow or unavailable people index must never hold ordinary title results hostage.
  const [titleSearchReady, setTitleSearchReady] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTitleSearchReady(urlQuery), 1200);
    return () => clearTimeout(timer);
  }, [urlQuery]);
  const actorMode = useRef(isActorSearch);
  actorMode.current = isActorSearch;
  const titleSearchKey = useMemo(() => ['search', catalogKind, urlQuery, selectedKeys, yellowFilter, sourcePreferences, customAPIs, envSources], [catalogKind, urlQuery, selectedKeys, yellowFilter, sourcePreferences, customAPIs, envSources]);
  useEffect(() => {
    if (isActorSearch) void queryClient.cancelQueries({ queryKey: titleSearchKey, exact: true });
  }, [isActorSearch, queryClient, titleSearchKey]);
  const searchQuery = useQuery({
    queryKey: titleSearchKey,
    // 与 runSearch 的截断规则保持一致：顶栏搜索 / 手动构造长链接不会绕过上限
    queryFn: ({ signal }) => {
      setStreamedOutcomes([]);
      return api.search(urlQuery.slice(0, 100), selectedSources, yellowFilter, {
        signal, kind: knownMediaKind(catalogKind),
        // 逐源结算即更新：结果边搜边渲染，同时滚动健康度
        onSource: (outcome) => {
          if (actorMode.current) return;
          setStreamedOutcomes((prev) => [...prev, outcome]);
          for (const ev of useAppStore.getState().recordSourceHealth([outcome])) {
            toast(
              ev.permanent
                ? `「${sourceName(ev.key)}」多次失败，已停止参与搜索，可在设置中恢复`
                : `「${sourceName(ev.key)}」连续超时/失败，已停用 ${formatDisableTtl(ev.ttlMs ?? 0)}`,
              'warning'
            );
          }
        },
      });
    },
    enabled: Boolean(urlQuery) && selectedSources.length > 0 && (!resolvingActor || titleSearchReady === urlQuery) && !isActorSearch,
    // 5 分钟内从播放页返回时直接使用缓存，不重新搜索（服务端另有 60s 结果缓存兜底）
    staleTime: 300_000,
  });

  const isSearching = Boolean(urlQuery) && searchQuery.isFetching && !searchQuery.data;
  // 聚合数据未就绪时，用已结算源的结果增量渲染（健康源不再等坏源超时）
  const streamedList = useMemo(
    () => streamedOutcomes.flatMap((o) => o.list),
    [streamedOutcomes]
  );
  const list = useMemo(
    () => searchQuery.data?.list ?? (isSearching ? streamedList : []),
    [searchQuery.data, isSearching, streamedList]
  );
  const failures =
    searchQuery.data?.failures ??
    streamedOutcomes
      .filter((o) => !o.ok)
      .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));
  // 跨源同名聚合：同名影片合并为一张卡片，展开后可选择具体来源
  const groups = useMemo(() => aggregateResults(list), [list]);

  // 分批渲染：新一次搜索（groups 变化）时重置回首批
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const visibleGroups = useMemo(() => groups.slice(0, visibleCount), [groups, visibleCount]);
  useEffect(() => setVisibleCount(RESULT_PAGE_SIZE), [groups]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header showSearch initialQuery={urlQuery} catalogKind={urlQuery || recommendationsEnabled ? catalogKind : undefined} onCatalogKind={changeCatalogKind} />

      <main className={urlQuery ? 'search-layout flex-1' : 'cinema-home flex-1'}>
        {/* 搜索结果 */}
        {urlQuery && isActorSearch && <ActorSearchResults key={`${urlQuery}:${catalogKind}`} query={actorSearch} initialKind={catalogKind === 'movie' || catalogKind === 'tv' ? catalogKind : undefined}
          onRestart={() => queryClient.resetQueries({ queryKey: actorSearchKey, exact: true })}
          onPick={work => {
            if (!sourcesForKind(enabledSources, work.kind).length) { toast('请先添加并勾选点播源', 'warning'); return; }
            setDetailSelection(work.candidates.length ? { item: work.candidates[0], candidates: work.candidates } : null);
            setRecommendation(work); setRecommendationTitle(work.title);
          }} />}
        {urlQuery && !isActorSearch && (
          <section aria-label="搜索结果" className="mb-10"><h1 className="text-2xl font-semibold mb-5">搜索结果</h1>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm text-muted">
                “<span className="text-content">{urlQuery}</span>” 的搜索结果
                {resolvingActor ? <span className="text-faint">（正在查询影片与演员…）</span> : isSearching ? (
                  <span className="text-faint">
                    （已就绪 {streamedOutcomes.length}/{selectedSources.length} 个源…）
                  </span>
                ) : (
                  searchQuery.data && (
                    <span className="text-faint">
                      （{groups.length} 部影片 · {list.length} 条结果{failures.length > 0 && `，${failures.length} 个源失败`}）
                    </span>
                  )
                )}
              </h2>
            </div>

            {actorSearch.isError && catalogKind !== 'anime' && <p className="actor-search-notice">演员作品索引暂时无法查询，以下为点播源搜索结果。<button type="button" className="btn-ghost btn-sm" onClick={() => void actorSearch.refetch()}>重试作品查询</button></p>}

            {failures.length > 0 && (
              <div className="mb-3 text-xs bg-chip rounded-lg px-3 py-2 flex flex-wrap gap-x-3 gap-y-1">
                <span className="text-faint">{isSearching ? '以下源暂时无响应：' : '部分点播源请求失败：'}</span>
                {failures.map((f) => (
                  <span key={f.sourceKey} className={f.timedOut ? 'text-warning' : 'text-faint'}>
                    {f.timedOut ? '⏱' : '✗'} {sourceName(f.sourceKey)}
                    {f.timedOut ? ' 超时' : ''}
                  </span>
                ))}
              </div>
            )}

            {disabledSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {disabledSources.length} 个源因连续超时/失败已暂停参与搜索（临时停用的到期自动恢复，
                长期停用的需在设置中手动恢复）：{disabledSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {offSubscriptionSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {offSubscriptionSources.length} 个源所属的订阅已停用，未参与本次搜索（在设置 → 数据源订阅中可重新启用）：
                {offSubscriptionSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {resolvingActor && !list.length ? <ResultsSkeleton /> : selectedSources.length === 0 ? (
              <NoSourceGuide hasSources={customAPIs.length > 0 || envSources.length > 0} />
            ) : list.length > 0 ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
                  {visibleGroups.map((group) => (
                    <AggregatedCard
                      key={group.key}
                      group={group}
                      sources={selectedSources}
                      onOpen={(item, candidates, manual) => { setRecommendationTitle(''); setRecommendation(null); setDetailSelection({ item, candidates, manual }); }}
                    />
                  ))}
                </div>
                {groups.length > visibleCount && <InfiniteCatalogLoader loading={false} error={false} auto onLoad={async () => setVisibleCount(v => v + RESULT_PAGE_SIZE)} />}
              </>
            ) : isSearching ? (
              <ResultsSkeleton />
            ) : (
              <EmptyState
                icon="search"
                title="没有找到匹配的结果"
                description="请尝试其他关键词或更换点播源"
                className="!py-16"
              />
            )}
          </section>
        )}

        {/* 首页推荐（有搜索时隐藏） */}
        {!urlQuery && (
          <RecommendSection kind={catalogKind} onKindChange={changeCatalogKind}
            onPick={(title, metadata) => {
              if (!sourcesForKind(enabledSources, metadata?.kind || catalogKind).length) { toast('请先添加并勾选点播源', 'warning'); return; }
              setDetailSelection(null);
              setRecommendationTitle(title); setRecommendation(metadata || null);
            }}
          />
        )}
        {!urlQuery && !recommendationsEnabled && <div className="search-layout py-24"><EmptyState icon="search" title="今晚，想看点什么？" description="在顶部搜索影片，发现你想看的故事。" /><button type="button" className="btn-primary mx-auto flex" onClick={() => document.getElementById('global-search')?.focus()}>搜索影片</button></div>}
      </main>

      <SiteFooter />

      <DetailModal navigationKey={searchParams.toString()} key={recommendationTitle || (detailSelection ? `${detailSelection.item.sourceKey}:${detailSelection.item.vodId}` : 'closed')} item={detailSelection?.item || null} candidates={detailSelection?.candidates} automatic={!detailSelection?.manual} recommendation={recommendation || undefined} lookupTitle={recommendationTitle || undefined} sources={detailSources} onClose={() => { setDetailSelection(null); setRecommendationTitle(''); }} />
    </div>
  );
}

function ResultsSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: 6 }).map((_, i) => (
        // 结构对齐真实结果卡（左侧缩略图 + 右侧文字块），避免占位与真实卡片形状不符
        <div key={i} className="card flex h-28 overflow-hidden">
          <div className="w-[105px] sm:w-[120px] shrink-0 bg-chip animate-pulse" />
          <div className="flex-1 p-2.5 space-y-2">
            <div className="h-4 w-3/4 rounded bg-chip animate-pulse" />
            <div className="h-3 w-1/2 rounded bg-chip animate-pulse" />
            <div className="h-3 w-full rounded bg-chip animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 无点播源 / 未勾选点播源时的引导（替代旧版首屏静默空白） */
function NoSourceGuide({ hasSources = false }: { hasSources?: boolean }) {
  return (
    <div className="border border-dashed border-line rounded-xl p-10 text-center max-w-lg mx-auto">
      <h3 className="text-content font-medium mb-2">{hasSources ? '尚未勾选点播源' : '先添加一个点播源'}</h3>
      <p className="text-sm text-muted leading-relaxed">
        {hasSources ? (
          <>点击右上角「设置」，勾选要参与搜索的点播源后重新搜索。</>
        ) : (
          <>
            YYTV 支持自定义采集站。点击右上角「设置 → 添加 API」，填入一个
            Apple CMS 采集站地址（如 <code className="text-accent text-xs">https://example.com/api.php/provide/vod</code>），
            勾选后即可开始搜索。
          </>
        )}
      </p>
    </div>
  );
}
