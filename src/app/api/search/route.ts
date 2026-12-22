import { isAdultSection, isHgCatalogTag, hasAdultCatalogMetadata, type AdultSection } from '@/lib/adult-catalog';
import { actorInCast, isSupplement } from '@/lib/actor-identity';
import { belongsToHSection, hCategoryIds, sourceSupportsHSection } from '@/lib/adult-source-policy';
import { itemMovieNumber, movieNumber } from '@/lib/adult-movie-number';
import { prepareAdultMovieNameMatch } from '@/lib/adult-playback-title-match';
import { searchAnimeSource } from '@/lib/anime-provider';
import { setTimeout as delay } from 'node:timers/promises';
import { inferFollowKind } from '@/lib/following';
import { animeAdapter, sourceSupportsKind, sourcesForKind } from '@/lib/source-policy';
import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { cmsApiUrl, filterAdultResults, filterRelevantResults, normalizeTitle, parseSearchList } from '@/lib/cms-parser';
import { getCache, setCache } from '@/lib/fetch-utils';
import { cmsPageOk, readCmsPage } from '@/lib/cms-service';
import { withHostLimit } from '@/lib/host-gate';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { isHgSource } from '@/lib/hg-source';
import { hgHome, hgSearch } from '@/lib/hg-edge';
import { hgItemsToSearchResults } from '@/lib/hg-mapping';
import type { SearchResponse, SearchResultItem, SearchStreamEvent, SourceConfig, SourceSearchOutcome } from '@/lib/types';

export const runtime = 'nodejs';

interface SearchBody {
  wd: string;
  sources: SourceConfig[];
  kind?: string;
  includeBackups?: boolean;
  browsePage?: number;
  hgTag?: string;
  hSection?: AdultSection;
  castOnly?: boolean;
  exactMovieNumber?: boolean;
  fuzzyMovieTitle?: boolean;
}

/** 搜索结果短缓存：同一关键词 + 同一组源在 TTL 内直接返回（播放页返回搜索页等场景） */
const SEARCH_CACHE_TTL = 60 * 1000;

/** 缓存键：wd + 成人过滤 + 排序后的源地址集合（直接用完整字符串，避免哈希碰撞串缓存） */
function searchCacheKey(wd: string, sources: SourceConfig[], filterAdult: boolean, kind?: string): string {
  const urls = JSON.stringify(sources.map(s => [s.key, s.url.replace(/\/+$/, ''), s.preferred === true, s.isAdult === true, s.adultOnly === true, s.adultCatalog, s.hCatalogs, s.disabledVodKinds, s.disabledVodClassIds, s.hg?.origin, s.hg?.version])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  return `search:${kind || "general"}:${wd}\n${filterAdult ? 1 : 0}\n${urls}`;
}

/**
 * 每个源最多抓取的页数。
 * 第一页响应会带回 pagecount（源站真实总页数），实际抓取页数 = min(pagecount, 该值)。
 * 默认 5；页与页之间并行请求，单页失败只丢弃该页。
 */
const SEARCH_MAX_PAGES = (() => {
  const n = parseInt(process.env.SEARCH_MAX_PAGES || '5', 10);
  if (!Number.isFinite(n)) return 5;
  return Math.min(50, Math.max(1, n));
})();

/**
 * 单源总死线（毫秒）：该源所有分页请求必须在时限内完成，到点中断在途请求并标记超时。
 * 没有它时慢源最坏要等「首页 8s + 后续页并行 8s」，拖垮整体响应。
 * 环境变量 SEARCH_SOURCE_TIMEOUT_MS 可配，默认 10s。
 */
const SEARCH_SOURCE_TIMEOUT_MS = (() => {
  const n = parseInt(process.env.SEARCH_SOURCE_TIMEOUT_MS || '10000', 10);
  if (!Number.isFinite(n)) return 10000;
  return Math.min(60000, Math.max(3000, n));
})();

/** AbortSignal.timeout / 源级死线中断均以 TimeoutError 语义呈现（直接抛出或挂在 cause 上） */
function isTimeoutError(err: unknown): boolean {
  const candidates: unknown[] = [err, err instanceof Error ? err.cause : undefined];
  return candidates.some((e) => e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'));
}

/**
 * 服务端聚合搜索：并行请求所有选中源，任一源失败不影响整体。
 * 每个源先取第一页并读取 pagecount，再并行抓取后续页（上限 SEARCH_MAX_PAGES），
 * 整源受 SEARCH_SOURCE_TIMEOUT_MS 总死线约束。
 * 旧版在浏览器里打满 N 个请求（暴露用户 IP、无法缓存、超时失控），现全部上移。
 */
async function searchSource(source: SourceConfig, wd: string, requestSignal: AbortSignal, browsePage?: number, hgTag?: string, hSection?: AdultSection, castOnly = false, exactNumber?: string): Promise<SourceSearchOutcome> {
  const start = Date.now();
  const finish = (outcome: Omit<SourceSearchOutcome, 'ms'>): SourceSearchOutcome => ({
    ...outcome,
    ms: Date.now() - start,
  });

  if (!/^https?:\/\//.test(source.url || '')) {
    return finish({ sourceKey: source.key, ok: false, list: [], error: '无效的源地址' });
  }
  // 用户可控地址发起服务端请求，必须先过 SSRF 校验（协议白名单 + 内网/保留地址）
  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) {
    return finish({ sourceKey: source.key, ok: false, list: [], error: verdict.reason });
  }

  // 死线到点中断该源所有在途分页请求，避免后台继续空耗
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, requestSignal]);
  const expiresAt = Date.now() + SEARCH_SOURCE_TIMEOUT_MS;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<SourceSearchOutcome>((resolve) => {
    deadlineTimer = setTimeout(() => {
      controller.abort(new DOMException('源搜索超时', 'TimeoutError'));
      resolve(
        finish({
          sourceKey: source.key,
          ok: false,
          list: [],
          error: `请求超时（>${Math.round(SEARCH_SOURCE_TIMEOUT_MS / 1000)}s）`,
          timedOut: true,
        })
      );
    }, SEARCH_SOURCE_TIMEOUT_MS);
  });

  const base = source.url.replace(/\/+$/, '');
  const fetchPage = async (page: number, timeoutMs = 8000, category?: string, keyword = wd) => {
    const api = cmsApiUrl(base, { ac: 'videolist', ...(keyword && { wd: keyword }), ...(category && { t: category }), pg: String(page) });
    const read = async () => {
      signal.throwIfAborted();
      const result = await readCmsPage(api, 'search', timeoutMs, signal, !hSection && !browsePage && !source.isAdult && !source.adultOnly);
      if (!cmsPageOk(result)) throw new Error(`HTTP ${result.status}`);
      if (result.error) throw new Error(result.error);
      return { payload: result.body as { pagecount?: unknown }, videos: result.videos };
    };
    return hSection || browsePage ? withHostLimit(base, read) : read();
  };

  const firstPage = async (category?: string, keyword = wd) => {
    for (let attempt = 0; ; attempt++) {
      try {
        signal.throwIfAborted();
        // Leave room for one retry inside the existing per-source deadline.
        const { payload: first, videos } = await fetchPage(1, Math.min(4500, Math.max(1, expiresAt - Date.now())), category, keyword);
        const list = parseSearchList(first, source, videos);
        if (attempt || list.length || (exactNumber && exactNumber !== keyword) || expiresAt - Date.now() < 500) return { first, list };
      } catch (error) {
        signal.throwIfAborted();
        // Access denied, missing endpoints and other permanent client errors need intervention.
        const permanent = error instanceof Error && /^HTTP 4\d\d$/.test(error.message) && !/^HTTP (408|429)$/.test(error.message);
        if (attempt || permanent || expiresAt - Date.now() < 500) throw error;
      }
      await delay(200, undefined, { signal });
    }
  };

  const scoped = (items: SearchResultItem[]) => !hSection ? items : items.filter(item => belongsToHSection(item, source, hSection))
    .map(item => hasAdultCatalogMetadata(hSection) ? { ...item, hSection } : item);

  const readSearchPages = async (category?: string, keyword = wd) => {
    const { first, list } = await firstPage(category, keyword);
    const rawPageCount = parseInt(String((first as { pagecount?: unknown }).pagecount ?? '1'), 10);
    const pageCount = Math.min(Number.isFinite(rawPageCount) ? Math.max(1, rawPageCount) : 1, SEARCH_MAX_PAGES);
    const extraPages = await Promise.all(Array.from({ length: pageCount - 1 }, async (_, i) => {
      try {
        const { payload, videos } = await fetchPage(i + 2, 8000, category, keyword);
        return parseSearchList(payload, source, videos);
      }
      catch { return []; }
    }));
    return scoped([...list, ...extraPages.flat()]);
  };

  const run = async (): Promise<SourceSearchOutcome> => {
    if (isHgSource(source)) {
      const verdict = await checkUpstreamAllowed(source.hg.origin);
      if (!verdict.ok) throw new Error(verdict.reason);
      const list = browsePage ? await hgHome(source.hg.origin, { page: browsePage, tag: hgTag, size: 30, signal })
        : await hgSearch(source.hg.origin, wd, { size: 30, signal });
      const hasMore = browsePage ? (list.pagination?.pages === undefined ? list.items.length === 30 : browsePage < list.pagination.pages) : undefined;
      return { sourceKey: source.key, ok: true, list: scoped(hgItemsToSearchResults(list.items, source)), hasMore };
    }
    if (animeAdapter(source)) {
      const list = browsePage ? [] : await searchAnimeSource(source, wd, signal);
      return { sourceKey: source.key, ok: true, list: source.isAdult || source.adultOnly ? list.map(item => ({ ...item, isAdult: true })) : list,
        hasMore: browsePage ? false : undefined };
    }
    if (browsePage || hasAdultCatalogMetadata(hSection)) {
      const ids = Array.isArray(source.adultCatalog?.ids) ? [...new Set(source.adultCatalog.ids.filter(id => typeof id === 'string' && /^\d{1,16}$/.test(id)))] : [];
      const sectionIds = hasAdultCatalogMetadata(hSection) ? hCategoryIds(source, hSection) : undefined;
      const categories = sectionIds ? sectionIds.length ? sectionIds : [undefined]
        : source.isAdult || source.adultOnly || !ids.length ? [undefined] : ids;
      const sourceCacheKey = searchCacheKey('', [source], false, 'adult');
      const readCatalogPage = async (id: string | undefined, page: number) => {
        const cacheKey = `adult-category:${sourceCacheKey}|${hSection ?? ''}|${id ?? ''}|${page}`;
        const cached = getCache<{ list: SearchResultItem[]; hasMore: boolean }>(cacheKey);
        if (cached) return cached;
        const { payload, videos } = await fetchPage(page, 8000, id, '');
        const list = scoped(parseSearchList(payload, source, videos));
        const pageCount = parseInt(String(payload?.pagecount ?? ''), 10);
        const result = { list, hasMore: Number.isFinite(pageCount) ? page < pageCount : list.length > 0 };
        if (!signal.aborted) setCache(cacheKey, result, SEARCH_CACHE_TTL);
        return result;
      };
      const outcomes = await Promise.allSettled(categories.map(async id => {
        if (browsePage) return readCatalogPage(id, browsePage);
        const rows = await readSearchPages(id).catch(error => {
          if (castOnly && error instanceof Error && /^HTTP (?:400|422)$/.test(error.message)) return [];
          throw error;
        });
        if (exactNumber && exactNumber !== wd && !rows.some(item => itemMovieNumber(item) === exactNumber)) {
          return { list: await readSearchPages(id, exactNumber), hasMore: false };
        }
        if (!castOnly) return { list: rows, hasMore: false };
        const credited = (item: SearchResultItem) => !!item.actor && actorInCast(wd, item.actor)
          && !isSupplement(item.name, item.typeName, item.remarks);
        const matches = rows.filter(credited);
        if (matches.length) return { list: matches, hasMore: false };
        // Some CMS endpoints only search titles. Reuse the class catalogue to confirm credited films.
        const first = await readCatalogPage(id, 1);
        const second = first.hasMore ? await readCatalogPage(id, 2).catch(() => undefined) : undefined;
        return { list: [...first.list, ...(second?.list ?? [])].filter(credited), hasMore: false };
      }));
      const pages = outcomes.flatMap(page => page.status === 'fulfilled' ? [page.value] : []);
      if (!pages.length) throw new Error('H 类目暂时无法读取');
      const incomplete = pages.length < categories.length;
      return { sourceKey: source.key, ok: true, list: pages.flatMap(page => page.list), hasMore: incomplete || pages.some(page => page.hasMore),
        error: incomplete ? '部分 H 类目暂未响应' : undefined, timedOut: outcomes.some(page => page.status === 'rejected' && isTimeoutError(page.reason)) };
    }
    return { sourceKey: source.key, ok: true, list: await readSearchPages() };
  };

  try {
    // 死线先到时 run 仍会在后台被 abort 并 reject，必须先挂 catch 防未处理 rejection
    const runPromise = run()
      .then(finish)
      .catch((err: unknown): SourceSearchOutcome =>
        finish({
          sourceKey: source.key,
          ok: false,
          list: [],
          error: err instanceof Error ? err.message : '请求失败',
          timedOut: isTimeoutError(err),
        })
      );
    return await Promise.race([runPromise, deadline]);
  } catch (err) {
    return finish({
      sourceKey: source.key,
      ok: false,
      list: [],
      error: err instanceof Error ? err.message : '请求失败',
      timedOut: isTimeoutError(err),
    });
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
  }
}

/** 合并 + 去重 + 过滤 + 排序，stream 与非 stream 两种模式共用 */
type SearchFilters = {
  exactNumber?: string;
  titleScore?: ReturnType<typeof prepareAdultMovieNameMatch>;
  allows?: (item: SearchResultItem) => boolean;
};

function aggregateOutcomes(outcomes: SourceSearchOutcome[], wd: string, adult: boolean, movie: SearchFilters): SearchResponse {
  const seen = new Set<string>();
  let list = outcomes.flatMap((o) => o.list).filter((item) => {
    const key = `${item.sourceKey}_${item.vodId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  list = adult ? list.filter(item => item.isAdult) : filterAdultResults(list, true);
  // 部分源站做分词/OR 模糊搜索（搜「摔跤吧！爸爸」返回一堆「爸爸XXX」），按关键词过滤
  const { exactNumber, titleScore, allows } = movie;
  if (allows) list = list.filter(allows);
  if (exactNumber) list = list.filter(item => itemMovieNumber(item) === exactNumber);
  else if (titleScore) list = list.filter(item => !!titleScore(item));
  else if (wd) list = filterRelevantResults(list, wd);

  // 精确命中（忽略标点差异）排在最前，其余按名称（与旧版一致），名称相同按源名
  const exact = normalizeTitle(wd);
  if (wd) list.sort((a, b) => {
    const aExact = normalizeTitle(a.name || '') === exact ? 0 : 1;
    const bExact = normalizeTitle(b.name || '') === exact ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const nameCompare = (a.name || '').localeCompare(b.name || '', 'zh-Hans-CN');
    if (nameCompare !== 0) return nameCompare;
    return (a.sourceName || '').localeCompare(b.sourceName || '', 'zh-Hans-CN');
  });

  const failures = outcomes
    .filter(o => !o.ok || o.error)
    .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));

  const paginated = outcomes.some(outcome => outcome.hasMore !== undefined);
  return { list, failures, ...(paginated ? { hasMore: outcomes.some(outcome => outcome.hasMore === true) } : {}) };
}

/** 先查用户启用的优先源；手动换源和更新检查可明确要求检查全部。 */
async function collectOutcomes(sources: SourceConfig[], wd: string, adult: boolean, requestSignal: AbortSignal, includeBackups: boolean, onSource: ((outcome: SourceSearchOutcome) => void) | undefined, browsePage: number | undefined, hgTag: string, hSection: AdultSection | undefined, castOnly: boolean, movie: SearchFilters): Promise<SourceSearchOutcome[]> {
  const preferred = !includeBackups ? sources.filter(source => source.preferred === true) : [];
  const first = preferred.length ? preferred : sources, outcomes: SourceSearchOutcome[] = [];
  const run = async (batch: SourceConfig[]) => {
    let cursor = 0;
    const worker = async () => {
      while (!requestSignal.aborted && cursor < batch.length) {
        const source = batch[cursor++];
        const outcome = await searchSource(source, wd, requestSignal, browsePage, hgTag, hSection, castOnly, movie.exactNumber);
        if (requestSignal.aborted) return;
        outcomes.push(outcome);
        onSource?.(outcome);
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, batch.length) }, worker));
  };
  await run(first);
  if (!requestSignal.aborted && preferred.length && !aggregateOutcomes(outcomes, wd, adult, movie).list.length) await run(sources.filter(source => source.preferred !== true));
  return outcomes;
}

/**
 * 服务端聚合搜索：
 * - 默认返回完整 JSON（换源流程使用）；
 * - `?stream=1` 以 NDJSON 逐源推送（完成一个推一条，健康源的结果不再等坏源超时），
 *   最终推送聚合后的 done 事件并写入短缓存。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: SearchBody;
  try {
    body = (await req.json()) as SearchBody;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求格式错误');
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }

  const adult = body.kind === 'adult';
  if (adult && req.headers.get('x-yytv-lan-h-disabled') === '1') {
    return NextResponse.json({ error: '局域网 H 分页未开启' }, { status: 404 });
  }
  const hSection = adult && isAdultSection(body.hSection) ? body.hSection : undefined;
  if (body.hSection !== undefined && !hSection) return NextResponse.json({ error: 'H 分类无效' }, { status: 400 });
  const hgTag = adult && typeof body.hgTag === 'string' ? body.hgTag.trim() : '';
  if (hgTag && !isHgCatalogTag(hgTag)) {
    return NextResponse.json({ error: '片目标签无效' }, { status: 400 });
  }
  const browsePage = adult && typeof body.browsePage === 'number' && Number.isSafeInteger(body.browsePage)
    && body.browsePage > 0 ? body.browsePage : undefined;
  const wd = typeof body.wd === 'string' ? body.wd.trim() : '';
  const castOnly = body.castOnly === true;
  if (castOnly && (hSection !== 'movie' || browsePage || !wd)) {
    return NextResponse.json({ error: '演员筛选仅用于 H 影片搜索' }, { status: 400 });
  }
  if ((!wd && !browsePage) || wd.length > 100) {
    return NextResponse.json({ error: '搜索关键词无效' }, { status: 400 });
  }
  const exactNumber = body.exactMovieNumber === true ? movieNumber(wd) : undefined;
  if (body.exactMovieNumber === true && (!exactNumber || hSection !== 'movie' || browsePage || castOnly)) {
    return NextResponse.json({ error: '影片番号查询无效' }, { status: 400 });
  }
  const fuzzyMovieTitle = body.fuzzyMovieTitle === true;
  if (fuzzyMovieTitle && (hSection !== 'movie' || browsePage || castOnly || exactNumber)) {
    return NextResponse.json({ error: '影片片名查询无效' }, { status: 400 });
  }
  if (!Array.isArray(body.sources) || body.sources.length === 0) {
    return NextResponse.json({ error: '请至少选择一个点播源' }, { status: 400 });
  }
  const kind = ['movie', 'tv', 'anime', 'adult'].includes(body.kind || '') ? body.kind : undefined;
  const lanScope = adult ? null : req.headers.get('x-yytv-lan-vod-kinds');
  const allowedKinds = lanScope?.split(',').filter(Boolean);
  if (allowedKinds && (!allowedKinds.length || kind && !allowedKinds.includes(kind))) {
    return NextResponse.json({ error: '该栏目未在局域网服务器启用' }, { status: 404 });
  }
  const sources = sourcesForKind(body.sources.filter(s => s && typeof s.url === 'string' && typeof s.key === 'string'), kind)
    .filter(source => (!hgTag || !browsePage || isHgSource(source)) && (!hSection || sourceSupportsHSection(source, hSection)) &&
      (!allowedKinds || allowedKinds.some(category => sourceSupportsKind(source, category))));
  const scopeBySource = new Map(sources.map(source => [source.key, source]));
  const movie: SearchFilters = {
    exactNumber, titleScore: fuzzyMovieTitle ? prepareAdultMovieNameMatch({ title: wd }) : undefined,
    allows: allowedKinds && (item => {
      const detected = inferFollowKind(item.typeName);
      if (detected !== 'unknown') return allowedKinds.includes(detected);
      const source = scopeBySource.get(item.sourceKey);
      return source?.scope ? allowedKinds.includes(source.scope)
        : !!source?.vodKinds?.length && source.vodKinds.every(category => allowedKinds.includes(category));
    }),
  };

  const includeBackups = !!browsePage || body.includeBackups === true;
  const cacheKey = searchCacheKey(wd, sources, !adult, kind) + (lanScope === null ? '' : ':lan-' + lanScope) + (browsePage ? `:page-${browsePage}:${JSON.stringify(hgTag)}` : '') + (hSection ? `:h:${hSection}` : '') + (includeBackups ? ':all' : ':preferred') + (castOnly ? ':cast' : '') + (fuzzyMovieTitle ? ':fuzzy-film' : '');
  const cached = exactNumber ? undefined : getCache<SearchResponse>(cacheKey);
  if (cached) {
    // 流式模式下缓存命中也要走 done 事件，客户端解析逻辑保持单一
    if (new URL(req.url).searchParams.get('stream') === '1') {
      const event: SearchStreamEvent = { type: 'done', list: cached.list, failures: cached.failures };
      return new Response(JSON.stringify(event) + '\n', {
        headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    return NextResponse.json(cached);
  }

  const isStream = new URL(req.url).searchParams.get('stream') === '1';
  if (!isStream) {
    const outcomes = await collectOutcomes(sources, wd, adult, req.signal, includeBackups, undefined, browsePage, hgTag, hSection, castOnly, movie);
    if ((browsePage || castOnly) && outcomes.length && outcomes.every(outcome => !outcome.ok)) {
      return NextResponse.json({ error: castOnly ? '演员影片暂时无法查询，请重试' : '片库暂时无法加载，请重试' }, { status: 502 });
    }
    const payload = aggregateOutcomes(outcomes, wd, adult, movie);
    if (!exactNumber && !req.signal.aborted && payload.list.length && !payload.failures.length) setCache(cacheKey, payload, SEARCH_CACHE_TTL);
    return NextResponse.json(payload);
  }

  const encoder = new TextEncoder();
  const disconnect = new AbortController();
  const signal = AbortSignal.any([req.signal, disconnect.signal]);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: SearchStreamEvent) => {
        if (closed || signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        } catch {
          closed = true; // 客户端已断开
          disconnect.abort();
        }
      };

      const outcomes = await collectOutcomes(sources, wd, adult, signal, includeBackups, outcome => {
        const { list } = aggregateOutcomes([outcome], wd, adult, movie);
        send({ type: 'source', ...outcome, list });
      }, browsePage, hgTag, hSection, castOnly, movie);

      const payload = aggregateOutcomes(outcomes, wd, adult, movie);
      if (!exactNumber && !signal.aborted && payload.list.length && !payload.failures.length) setCache(cacheKey, payload, SEARCH_CACHE_TTL);
      send({ type: 'done', list: payload.list, failures: payload.failures });
      closed = true;
      try {
        controller.close();
      } catch { /* 已断开 */ }
    },
    cancel() { disconnect.abort(); },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}
