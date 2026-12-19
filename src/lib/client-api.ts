'use client';
import { isAnimeEpisodeReference, isAnimeOnlySource, sourcesForKind, type SourceMediaKind } from './source-policy';
import type { SyncRequest, SyncResponse } from './user-sync-model';
import type { JavDbAppStatus } from './javdb-app-api';
import type { PublicJavDbAccount } from './javdb-accounts';
import type { HgTagGroup, PlaybackProbe, SourceCheckResult, SourceCheckTarget } from './types';
import type { HgRankEntry, HgRankingKind } from './hg-rankings';
import type { HgPlaybackResult } from './hg-mapping';
import { JavDbRateLimitError } from './adult-metadata';
import type { AdultSection } from './adult-catalog';
import { sourcesForHSection } from './adult-source-policy';
import { PASSWORD_SETUP_HEADER } from './auth-contract';
import type { CatalogFilters, CatalogResponse, BangumiScheduleResponse, MonthlyAnimeResponse, RatingResponse, RecommendItem, RecommendKind } from './recommend-catalog';

import type { SearchResponse, SearchStreamEvent, SourceSearchOutcome, VideoDetail, DoubanResponse, BangumiCalendarResponse, AuthStatusResponse, SourceConfig, SearchResultItem, LivePlaylistResponse, LiveEpgResponse, SourceListPayload, QualityProbeItem, QualityProbeResult } from './types';

/**
 * 客户端 API 封装。401 时触发全局事件打开登录框，
 * 替代旧版在每个函数里手工检查 isPasswordVerified 的散弹式写法。
 */

export const JAVDB_LOGIN_REQUIRED_EVENT = 'yytv:javdb-login-required';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number, readonly retryAt?: number) {
    super(message);
    this.status = status;
  }
}

function handleJavDbMetadataError(error: unknown, signal?: AbortSignal, chain = 'web'): never {
  if (!signal?.aborted && error instanceof ApiError) {
    if (error.status === 428) window.dispatchEvent(new CustomEvent(JAVDB_LOGIN_REQUIRED_EVENT, { detail: chain }));
    if (error.status === 429 && error.retryAt !== undefined) throw new JavDbRateLimitError(error.retryAt);
  }
  throw error;
}

const UNAUTHORIZED_EVENT = 'libretv:unauthorized';

/** 单条测活结果（/api/live/probe，JSON 与 NDJSON 流共用同一结构） */
export interface LiveProbeResult {
  url: string;
  ok: boolean;
  status?: number;
  /** 分片级探测：仅统计分片往返耗时 */
  ms?: number;
  /** segment=分片级（最可信）/ manifest=仅列表可达 / head=直链单级 */
  level?: 'segment' | 'manifest' | 'head';
  error?: string;
  /** master playlist 的 CODECS，用于前端提示 H.265 等不可解码情况 */
  codec?: string;
  /** 因超时失败：源可能只是慢，前端以琥珀色区分于真正的不可达 */
  timedOut?: boolean;
  /** 分片吞吐估算（kbps）：低于阈值的源前端标记为「源限速」 */
  kbps?: number;
}

/** /api/status 的 React Query key：Providers 与 AuthProvider 共用，避免同一页面重复请求 */
export const STATUS_QUERY_KEY = ['app-status'] as const;
export const JAVDB_ACCOUNTS_QUERY_KEY = ['javdb-accounts'] as const;
export const JAVDB_APP_STATUS_QUERY_KEY = ['javdb-app-status'] as const;
export const JAVDB_REGISTER_URL = 'https://javdb.com/users/new';
export type JavDbAddAccountResult = JavDbAppStatus & { accounts: PublicJavDbAccount[]; error?: string };

export function onUnauthorized(handler: (event: CustomEvent) => void): () => void {
  const wrapped = (e: Event) => handler(e as CustomEvent);
  window.addEventListener(UNAUTHORIZED_EVENT, wrapped);
  return () => window.removeEventListener(UNAUTHORIZED_EVENT, wrapped);
}

/** 站点认证失效或服务端明确要求配置密码时，通知全局登录窗口。 */
function throwForAuthStatus(res: Response): void {
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
    throw new ApiError('需要登录', 401);
  }
  if (res.status === 503 && res.headers.get(PASSWORD_SETUP_HEADER) === 'required') {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: 'setup' }));
    throw new ApiError('服务器未配置密码', 503);
  }
}

/** NDJSON 流读取：按行解析 JSON 并回调，坏行跳过不影响其余结果 */
async function consumeNdjson<T>(res: Response, onEvent: (event: T) => void): Promise<void> {
  if (!res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = (line: string) => {
    const text = line.trim();
    if (!text) return;
    try {
      onEvent(JSON.parse(text) as T);
    } catch {
      // 坏行跳过，不影响其余结果
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      consume(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  }
  buffer += decoder.decode();
  consume(buffer);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('网络请求失败，请检查网络连接', 0);
  }
  throwForAuthStatus(res);
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    let retryAt: number | undefined;
    try {
      const data = (await res.json()) as { error?: string; retryAt?: number };
      if (data?.error) msg = data.error;
      if (res.status === 429 && Number.isFinite(data?.retryAt)) retryAt = data.retryAt;
    } catch { /* 忽略解析失败 */ }
    throw new ApiError(msg, res.status, retryAt);
  }
  return (await res.json()) as T;
}

export const api = {
  actorSearch: (data: { wd?: string; sources?: SourceConfig[]; cursor?: string }, signal?: AbortSignal) => request<import('./actor-search-model').ActorSearchPage>('/api/search/actor', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  }),
  followEpisodes: (identity: import('./following').FollowIdentity, signal?: AbortSignal) => request<import('./follow-episodes').FollowEpisodeMetadata>('/api/follow/episodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(identity), signal }),
  syncUserData: (data: SyncRequest) => {
    const body = JSON.stringify(data);
    return request<SyncResponse>('/api/user-state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(15000), keepalive: new TextEncoder().encode(body).byteLength < 50000 });
  },
  resolvePlayback: (url: string, signal?: AbortSignal, kind?: SourceMediaKind, fresh = false): Promise<string> => isAnimeEpisodeReference(url) ? request<{ url: string }>('/api/playback/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, kind: kind === 'adult' ? 'anime' : kind, fresh }), signal }).then(result => result.url) : Promise.resolve(url),
  playbackProbe: (url: string, signal?: AbortSignal, requireDuration = false) => request<PlaybackProbe>('/api/playback/probe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, requireDuration }), signal,
  }),
  status: () => request<AuthStatusResponse>('/api/status'),
  lanVodSources: (signal?: AbortSignal) =>
    request<import('./lan-server').LanVodSources>('/api/lan/vod-sources', { cache: 'no-store', signal }),
  lanAdultLibrary: (signal?: AbortSignal, change?: import('./lan-server').LanAdultFavoriteChange) =>
    request<import('./lan-server').LanAdultLibrary>('/api/lan/h-library', change
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change), signal }
      : { cache: 'no-store', signal }),
  lanAdultCatalog: (signal?: AbortSignal) =>
    request<import('./lan-server').LanAdultCatalog>('/api/lan/h-library/catalog', { cache: 'no-store', signal }),
  changeLanAdultHistory: (change: import('./lan-server').LanAdultHistoryChange) => {
    const body = JSON.stringify(change);
    return request<import('./lan-server').LanAdultHistoryResult>('/api/lan/h-library/history', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      signal: AbortSignal.timeout(7000), keepalive: new TextEncoder().encode(body).byteLength < 50000,
    });
  },

  login: (password: string) =>
    request<{ success: boolean }>('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }),

  logout: () => request<{ success: boolean }>('/api/auth', { method: 'DELETE' }),

  /**
   * 聚合搜索。传入 onSource 时走 /api/search?stream=1 的 NDJSON 流：
   * 每个源结算立即回调（健康源结果不再等坏源超时），最终以聚合结果 resolve。
   * 未传 onSource 或流不可用时回退为一次性 JSON 请求。
   */
  search: async (
    wd: string,
    sources: SourceConfig[],
    filterAdult: boolean,
    opts?: { signal?: AbortSignal; onSource?: (outcome: SourceSearchOutcome) => void; kind?: SourceMediaKind; includeBackups?: boolean; hSection?: AdultSection; castOnly?: boolean; exactMovieNumber?: boolean; fuzzyMovieTitle?: boolean }
  ): Promise<SearchResponse> => {
    const hSection = opts?.kind === 'adult' ? opts.hSection : undefined;
    sources = hSection ? sourcesForHSection(sources, hSection) : sourcesForKind(sources, opts?.kind);
    const kind = opts?.kind;
    const includeBackups = opts?.includeBackups;
    if (!sources.length) return { list: [], failures: [] };
    const signal = opts?.signal;
    const onSource = opts?.onSource;
    if (!onSource) {
      return request<SearchResponse>('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wd, sources, filterAdult, kind, includeBackups, hSection, castOnly: opts?.castOnly || undefined,
          exactMovieNumber: opts?.exactMovieNumber || undefined, fuzzyMovieTitle: opts?.fuzzyMovieTitle || undefined }),
        signal,
      });
    }
    return searchStream(wd, sources, filterAdult, onSource, signal, kind, includeBackups, hSection, opts?.castOnly, opts?.exactMovieNumber, opts?.fuzzyMovieTitle);
  },

  adultCatalog: (sources: SourceConfig[], page: number, signal?: AbortSignal, hSection?: AdultSection, hgTag?: string) =>
    request<SearchResponse>('/api/search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wd: '', sources, kind: 'adult', browsePage: page, hSection, hgTag }), signal,
    }),

  adultMetadata: (input: import('./adult-metadata').AdultMetadataRequest, signal?: AbortSignal, chain?: 'web' | 'app') =>
    request<import('./adult-metadata').AdultMetadataResult>('/api/adult-metadata', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(chain === 'app' ? { ...input, chain } : input), signal,
    }).catch(error => handleJavDbMetadataError(error, signal, chain)),

  javdbAppStatus: (signal?: AbortSignal) =>
    request<JavDbAppStatus>('/api/javdb-app', { signal }),

  javdbAppLogin: (username: string, password: string, signal?: AbortSignal, captcha?: { code: string; key: string }) =>
    request<{ configured: boolean; expiresAt?: number; username?: string }>('/api/javdb-app', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, ...(captcha ? { captcha: captcha.code, captchaKey: captcha.key } : {}) }), signal,
    }),

  javdbAppCaptcha: (signal?: AbortSignal) =>
    request<{ captchaType: string; captchaKey: string; image: string; expiresIn?: number }>('/api/javdb-app/captcha', { method: 'POST', signal }),

  javdbAppLoginSaved: (accountId: string, captcha?: { code: string; key: string }, signal?: AbortSignal) =>
    request<JavDbAppStatus>('/api/javdb-app', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginSaved: true, accountId, ...(captcha ? { captcha: captcha.code, captchaKey: captcha.key } : {}) }), signal,
    }),

  javdbAppLogout: (signal?: AbortSignal) =>
    request<{ configured: false; signedOut: true }>('/api/javdb-app', { method: 'DELETE', signal }),

  javdbAccounts: (signal?: AbortSignal) =>
    request<{ accounts: PublicJavDbAccount[] }>('/api/javdb-accounts', { signal }),

  javdbAddAccount: (username: string, password: string, signal?: AbortSignal, captcha?: { code: string; key: string }) =>
    request<JavDbAddAccountResult>(
      '/api/javdb-accounts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, ...(captcha ? { captcha: captcha.code, captchaKey: captcha.key } : {}) }), signal,
      }),

  javdbRemoveAccount: (id: string, signal?: AbortSignal) =>
    request<{ accounts: PublicJavDbAccount[]; status: JavDbAppStatus }>('/api/javdb-accounts?id=' + encodeURIComponent(id), { method: 'DELETE', signal }),

  adultMetadataStorage: (section: import('./adult-catalog').AdultMediaSection, signal?: AbortSignal) =>
    request<{ cacheBytes: number; indexBytes: number }>('/api/adult-metadata?section=' + section, { signal }),

  adultCoverInventory: (section: import('./adult-catalog').AdultMediaSection, signal?: AbortSignal) =>
    request<{ id: string; bytes: number }[]>('/api/adult-metadata?local=inventory&section=' + section, { signal }),

  clearAdultCoverStorage: (section: import('./adult-catalog').AdultMediaSection, ids: string[]) =>
    request<{ ok: boolean }>('/api/adult-metadata?local=source&section=' + section, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ids),
    }),

  clearAdultMetadataStorage: (section: import('./adult-catalog').AdultMediaSection) =>
    request<{ ok: boolean }>('/api/adult-metadata?section=' + section, { method: 'DELETE' }),

  adultTagGroups: (sources: SourceConfig[], signal?: AbortSignal) =>
    request<HgTagGroup[]>('/api/hg/tags', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sources), signal,
    }),

  adultProfessionalRank: (rank: import('./adult-professional-rankings').AdultProfessionalRank, signal?: AbortSignal, chain?: 'web' | 'app', page = 1) =>
    request<import('./adult-professional-rankings').ProfessionalRankBoard>(
      '/api/adult-rankings?' + new URLSearchParams({ rank, ...(chain === 'app' ? { chain } : {}), ...(page > 1 ? { page: String(page) } : {}) }), { signal }),

  adultRankDisplay: (rank: import('./adult-professional-rankings').AdultProfessionalRank, id: string, signal?: AbortSignal, chain?: 'web' | 'app', page = 1) =>
    request<import('./adult-professional-rankings').ProfessionalRankMetadata | null>(
      '/api/adult-rankings?' + new URLSearchParams({ rank, id, ...(chain === 'app' ? { chain } : {}), ...(page > 1 ? { page: String(page) } : {}) }), { method: 'POST', signal })
      .catch(error => handleJavDbMetadataError(error, signal, chain)),

  adultRanking: (source: SourceConfig, kind: HgRankingKind, signal?: AbortSignal) =>
    request<HgRankEntry[]>('/api/hg/ranks', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, source }), signal,
    }),

  hgPlayback: (reference: string, signal: AbortSignal, fresh = false) =>
    request<HgPlaybackResult>(fresh ? `${reference}&fresh=1` : reference, { signal, cache: 'no-store' }),

  detail: (id: string, source: SourceConfig, signal?: AbortSignal, kind?: SourceMediaKind, fresh = false, hSection?: AdultSection) => {
    const sp = new URLSearchParams({ id, source: JSON.stringify(source) });
    const category = kind || (isAnimeOnlySource(source) ? 'anime' : undefined); if (category) sp.set('kind', category);
    if (fresh) sp.set('fresh', '1');
    if (category === 'adult' && hSection) sp.set('hSection', hSection);
    return request<VideoDetail>(`/api/detail?${sp.toString()}`, { signal, ...(fresh ? { cache: 'no-store' } : {}) });
  },

  /**
   * 批量画质探测（NDJSON 流式）：展开来源面板时逐条回调，先到的源先显示画质。
   * 结果里的 height 缺失代表「测不出」（单码率 m3u8 / 直链 / 防盗链），不是失败。
   *
   * 传输层失败（请求没发出去 / 流中途断开）不再原样冒泡：调用方原先只能静默成
   * 「未测到」，线上出问题时无法区分「网关拦了」「容器崩了」「探测本身失败」。
   * 服务端开流即写一行心跳，收到过首字节说明请求确实进了应用，据此给出不同文案。
   */
  qualityProbeStream: async (
    items: QualityProbeItem[],
    onResult: (result: QualityProbeResult) => void,
    signal?: AbortSignal
  ): Promise<void> => {
    let res: Response;
    try {
      res = await fetch('/api/quality?stream=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError('探测请求没能送达服务器（网络或反向代理中断）', 0);
    }
    throwForAuthStatus(res);
    if (!res.ok || !res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);

    let firstByte = false;
    try {
      await consumeNdjson<QualityProbeResult | { ping: true }>(res, (event) => {
        // 心跳行不是结果：收到它就证明请求确实进了 Next，后面的失败才归因于探测本身
        if ('ping' in event) {
          firstByte = true;
          return;
        }
        firstByte = true;
        onResult(event);
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError(
        firstByte
          ? '探测连接中途被断开（已收到部分结果，多为网关超时）'
          : '探测请求被网关拦截（未收到任何响应）',
        0
      );
    }
  },

  douban: (type: 'movie' | 'tv', tag: string, pageStart: number, pageSize: number, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ type, tag, pageStart: String(pageStart), pageSize: String(pageSize) });
    return request<DoubanResponse>(`/api/douban?${sp.toString()}`, { signal });
  },

  recommendations: (filters: CatalogFilters, pageStart: number, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ ...filters, pageStart: String(pageStart) });
    return request<CatalogResponse>(`/api/recommend?${sp}`, { signal });
  },
  monthlyAnime: (date: string, signal?: AbortSignal) => request<MonthlyAnimeResponse>(`/api/recommend/monthly-anime?${new URLSearchParams({ date })}`, { signal }),
  bangumiSchedule: (signal?: AbortSignal) => request<BangumiScheduleResponse>('/api/recommend/calendar', { signal }),
  animeRanking: (offset: number, filterAdult: boolean, signal?: AbortSignal) => request<import('./recommend-catalog').AnimeRankingResponse>(`/api/recommend/anime-ranking?${new URLSearchParams({ offset: String(offset), filterAdult: String(filterAdult) })}`, { signal }),
  featuredRecommendations: (kind: RecommendKind, signal?: AbortSignal) =>
    request<CatalogResponse>(`/api/recommend/featured?kind=${kind}`, { signal }),
  screenDiscovery: (kind: import('./screen-discovery').ScreenKind, selection: import('./screen-discovery').ScreenDiscoverySelection, start: number, signal?: AbortSignal) =>
    request<import('./screen-discovery').ScreenDiscoveryResponse>(`/api/recommend/discovery?${new URLSearchParams({ kind, section: selection.section, ...(selection.chart ? { chart: selection.chart } : {}), start: String(start) })}`, { signal }),
  recommendationRatings: (items: RecommendItem[], includeImdb: boolean, signal?: AbortSignal, cacheOnly = false) =>
    request<RatingResponse>('/api/recommend/ratings', {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ includeImdb, cacheOnly, items: items.map(({ id, title, originalTitle, year, doubanId, bangumiId }) => ({ id, title, originalTitle, year, doubanId, bangumiId })) }),
    }),
  synopsis: (identity: { title: string; originalTitle?: string; year?: string; doubanId?: string; bangumiId?: string }, signal?: AbortSignal) => {
    const params = new URLSearchParams({ title: identity.title });
    for (const key of ['originalTitle', 'year', 'doubanId', 'bangumiId'] as const) {
      const value = identity[key];
      if (value) params.set(key, value);
    }
    return request<{ synopsis?: string; provider?: 'douban' | 'bangumi' }>(`/api/recommend/synopsis?${params}`, { signal });
  },

  /** Bangumi 每日放送（免 key），首页推荐的另一数据源 */
  bangumiCalendar: (signal?: AbortSignal) => request<BangumiCalendarResponse>('/api/bangumi/calendar', { signal }),

  /** 影视热榜（60s API 免 key）：豆瓣周榜五个类目 + 百度热播剧 */
  hotList: (id: string, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ id });
    return request<DoubanResponse>(`/api/hot-list?${sp.toString()}`, { signal });
  },

  /** 换源：按标题跨源搜索并取详情，附带接口耗时（测速）；支持 signal 以便关闭弹窗时中止在途请求 */
  detailSpeed: async (id: string, source: SourceConfig, signal?: AbortSignal) => {
    const start = performance.now();
    try {
      const detail = await api.detail(id, source, signal);
      return { ok: true, ms: Math.round(performance.now() - start), detail };
    } catch (err) {
      return { ok: false, ms: Math.round(performance.now() - start), detail: undefined as VideoDetail | undefined, error: err instanceof Error ? err.message : '失败' };
    }
  },

  testSource: (source: SourceCheckTarget, signal?: AbortSignal) =>
    request<SourceCheckResult>('/api/source/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(source), signal,
    }),

  /** 拉取远程数据源订阅（自动识别 LibreTV-SourceList JSON 与 TVBOX 配置 JSON） */
  parseSourceFile: (content: string, signal?: AbortSignal) => request<SourceListPayload>('/api/source-list', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: content, signal,
  }),
  fetchSourceList: (url: string, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ url });
    return request<SourceListPayload>(`/api/source-list?${sp.toString()}`, { signal });
  },

  /** —— 直播 / IPTV —— */

  /** 拉取并解析 M3U 订阅；force=1 跳过服务端缓存 */
  livePlaylist: (url: string, force = false, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ url });
    if (force) sp.set('force', '1');
    return request<LivePlaylistResponse>(`/api/live/playlist?${sp.toString()}`, { signal });
  },

  /** 查询某频道的节目单（服务端缓存 6h） */
  liveEpg: (epgUrl: string, tvgId: string, force = false, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ url: epgUrl, channel: tvgId });
    if (force) sp.set('force', '1');
    return request<LiveEpgResponse>(`/api/live/epg?${sp.toString()}`, { signal });
  },

  /** 直播订阅探活：以拉取解析耗时与频道数衡量可用性 */
  liveTest: async (url: string) => {
    const start = performance.now();
    try {
      const playlist = await api.livePlaylist(url, true);
      return { ok: true, ms: Math.round(performance.now() - start), count: playlist.channels.length, error: undefined as string | undefined };
    } catch (err) {
      return { ok: false, ms: Math.round(performance.now() - start), count: 0, error: err instanceof Error ? err.message : '失败' };
    }
  },

  /** 订阅导出（.m3u）下载地址 */
  liveExportUrl: (url: string) => {
    const sp = new URLSearchParams({ url, format: 'm3u' });
    return `/api/live/playlist?${sp.toString()}`;
  },

  /** 批量测活：分片级探测频道可达性与延迟（单批最多 50 条） */
  liveProbe: (urls: string[], signal?: AbortSignal) =>
    request<{ results: LiveProbeResult[] }>(
      '/api/live/probe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
        signal,
      }
    ),

  /**
   * 流式测活：服务端以 NDJSON 逐条推送（命中缓存的立即返回），
   * 结果边测边回调，列表状态点可以边测边亮。
   */
  liveProbeStream: async (
    urls: string[],
    onResult: (result: LiveProbeResult) => void,
    signal?: AbortSignal
  ): Promise<void> => {
    const res = await fetch('/api/live/probe?stream=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls }),
      signal,
    });
    throwForAuthStatus(res);
    if (!res.ok || !res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);

    await consumeNdjson<LiveProbeResult>(res, onResult);
  },
};

export interface SearchFailure {
  sourceKey: string;
  error: string;
  timedOut?: boolean;
}

/** 聚合搜索流式消费：逐源回调 + 最终聚合结果（NDJSON 行协议，同 liveProbeStream） */
async function searchStream(
  wd: string,
  sources: SourceConfig[],
  filterAdult: boolean,
  onSource: (outcome: SourceSearchOutcome) => void,
  signal?: AbortSignal,
  kind?: SourceMediaKind,
  includeBackups?: boolean,
  hSection?: AdultSection,
  castOnly?: boolean,
  exactMovieNumber?: boolean,
  fuzzyMovieTitle?: boolean,
): Promise<SearchResponse> {
  const res = await fetch('/api/search?stream=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wd, sources, filterAdult, kind, includeBackups, hSection, castOnly, exactMovieNumber, fuzzyMovieTitle }),
    signal,
  });
    throwForAuthStatus(res);
    if (!res.ok || !res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);

    // done 事件缺失（流被截断）时退化为空结果，不让整次搜索报错
    let final: SearchResponse = { list: [], failures: [] };
    await consumeNdjson<SearchStreamEvent>(res, (event) => {
      if (event.type === 'source') {
        onSource(event);
      } else if (event.type === 'done') {
        final = { list: event.list, failures: event.failures };
      }
    });
    return final;
  }

export type { SearchResponse, SearchResultItem };
