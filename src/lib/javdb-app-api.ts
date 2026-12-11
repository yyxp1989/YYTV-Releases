import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JavDbRateLimitError, type AdultMetadataCandidate, type AdultMetadataRequest } from './adult-metadata';
import { metadataCacheSignal } from './adult-metadata-cache';
import { listAccounts, type JavDbAccount } from './javdb-accounts';
import { metadataAgrees, metadataTitleKeys, pickAdultMetadata, titleVariants } from './adult-metadata-match';
import { movieNumber, movieNumberQuery } from './adult-movie-number';
import { type ProfessionalRankBoard } from './adult-professional-rankings';
import { JavDbMetadataMemo } from './javdb-metadata-memo';

/**
 * JavDB App JSON API 的独立取源链路（jdsignature + Bearer）。
 *
 * 与网页链路（javdb-session 的 cookie + HTML）互不影响：
 * - 签名 `jdsignature = ts.d2.md5(ts + d1)`，d1/d2 为 App 内置常量；
 * - 公共参数（platform/app_version/device_*）每次请求都带；
 * - 搜索/详情需要登录态 JWT（`POST /api/v1/sessions` 获取），仅本机保存 token。
 */
const D1 = '71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa';
const D2 = 'lpw6vgqzsp';
const APP_HOSTS = ['https://jdforrepam.com', 'https://apidd.czssdgz.com', 'https://apidd.spthgb.com'] as const;
const APP_VERSION_NUMBER = '10935';
const USER_AGENT = 'Dart/3.4 (dart:io)';
const REQUEST_TIMEOUT_MS = 12_000;
const HOST_COOLDOWN_MS = 60_000;
const APP_BACKOFF_MS = 5 * 60_000;
const DEFAULT_REQUEST_GAP_MS = 2000;

/** 全局串行间隔：登录、搜索、详情、重试、换域名都排在同一条队列里。 */
let appRequestTail: Promise<void> = Promise.resolve();
let appLastRequestEnd = -Infinity;
let appCooldown: JavDbRateLimitError | undefined;

function requestGapMs() {
  const value = Number(process.env.JAVDB_APP_REQUEST_GAP_MS ?? DEFAULT_REQUEST_GAP_MS);
  return Number.isFinite(value) && value >= 0 ? Math.min(value, 60_000) : DEFAULT_REQUEST_GAP_MS;
}

async function withAppSlot<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  const job = appRequestTail.then(async () => {
    signal?.throwIfAborted();
    if (appCooldown && appCooldown.retryAt > Date.now()) throw appCooldown;
    appCooldown = undefined;
    const wait = Math.ceil(appLastRequestEnd + requestGapMs() - performance.now());
    if (wait > 0) await delay(wait, undefined, { signal });
    signal?.throwIfAborted();
    try {
      return await run();
    } finally {
      appLastRequestEnd = performance.now();
    }
  });
  appRequestTail = job.then(() => {}, () => {});
  if (!signal) return job;
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([job, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
const AUTH_ACTIONS = new Set(['JWTVerificationError', 'Unauthorized', 'LoginRequired', 'TokenInvalid', 'TokenExpired', 'NonExistentUser', 'InvalidPassword']);

export class JavDbAppAuthError extends Error {}
export class JavDbAppCaptchaError extends JavDbAppAuthError {}

const hostCooldowns = new Map<string, number>();
const captchaChallenges = new Map<string, { host: string; expiresAt: number }>();

function metadataRoot() {
  return process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata');
}

function tokenFile() {
  return path.join(metadataRoot(), 'javdb-app.json');
}

function deviceFile() {
  return path.join(metadataRoot(), 'javdb-app-device');
}

let cachedDevice: string | undefined;

async function withTimeout(signal: AbortSignal | undefined, ms: number) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function ensureRoot() {
  await mkdir(metadataRoot(), { recursive: true, mode: 0o700 });
}

/** 稳定的匿名设备 ID：只用于 API 公共参数，不含任何用户信息。 */
export async function appDeviceId(): Promise<string> {
  if (cachedDevice) return cachedDevice;
  try {
    const value = (await readFile(deviceFile(), 'utf8')).trim();
    if (/^[0-9a-f-]{32,40}$/i.test(value)) return (cachedDevice = value);
  } catch { /* 首次运行 */ }
  const value = randomUUID();
  try {
    await ensureRoot();
    await writeFile(deviceFile(), value + '\n', { mode: 0o600 });
  } catch { /* 只读目录时退化为进程内 ID */ }
  return (cachedDevice = value);
}

export function appSignature(nowSeconds = Math.floor(Date.now() / 1000)): string {
  const hash = createHash('md5').update(String(nowSeconds) + D1).digest('hex');
  return `${nowSeconds}.${D2}.${hash}`;
}

async function publicParams(): Promise<Record<string, string>> {
  return {
    platform: 'android',
    app_channel: 'official',
    app_version: 'official',
    app_version_number: APP_VERSION_NUMBER,
    system_version: '13',
    device_uuid: await appDeviceId(),
    device_name: 'Pixel',
    device_model: 'Pixel 7',
  };
}

interface AppToken { token: string; username?: string; accountId?: string; savedAt: number }
export interface JavDbAppStatus {
  configured: boolean;
  username?: string;
  accountId?: string;
  expiresAt?: number;
  signedOut?: true;
}
type AppSession = AppToken | { signedOut: true };
let sessionController = new AbortController();
let sessionWriteTail: Promise<void> = Promise.resolve();

function appSessionSignal(signal?: AbortSignal): AbortSignal {
  const sessionSignal = sessionController.signal;
  return signal ? AbortSignal.any([signal, sessionSignal]) : sessionSignal;
}

async function readAppSession(): Promise<AppSession | undefined> {
  await sessionWriteTail;
  try {
    const parsed = JSON.parse(await readFile(tokenFile(), 'utf8')) as Partial<AppToken & { signedOut: boolean }> | null;
    if (parsed?.signedOut === true) return { signedOut: true };
    if (typeof parsed?.token === 'string' && parsed.token.length > 20) return parsed as AppToken;
  } catch { /* 未登录 */ }
}

function writeAppSession(session: AppSession | undefined, signal?: AbortSignal) {
  const file = tokenFile();
  const write = sessionWriteTail.then(async () => {
    signal?.throwIfAborted();
    if (!session) {
      await rm(file, { force: true });
      return;
    }
    await ensureRoot();
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(session) + '\n', { mode: 0o600 });
      signal?.throwIfAborted();
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  });
  sessionWriteTail = write.catch(() => {});
  return write;
}

export function jwtExpiry(token: string): number | undefined {
  try {
    const payload = token.split('.')[1];
    if (!payload) return;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof claims?.exp === 'number' ? claims.exp * 1000 : undefined;
  } catch { return undefined; }
}

function sessionAccount(stored: AppToken, accounts: JavDbAccount[]) {
  return accounts.find(account => stored.accountId ? account.id === stored.accountId : account.username === stored.username);
}

async function sessionStatus(stored?: AppSession): Promise<JavDbAppStatus> {
  if (!stored) return { configured: false };
  if ('signedOut' in stored) return { configured: false, signedOut: true };
  const expiresAt = jwtExpiry(stored.token);
  if (expiresAt && expiresAt <= Date.now()) return { configured: false, username: stored.username };
  const accountId = stored.accountId ?? sessionAccount(stored, await listAccounts())?.id;
  return { configured: true, expiresAt, username: stored.username, accountId };
}

export async function appStatus(): Promise<JavDbAppStatus> {
  return sessionStatus(await readAppSession());
}

function resetSessionRequests() {
  sessionController.abort(new JavDbAppAuthError('JavDB APP-API 登录状态已变更'));
  sessionController = new AbortController();
  metadataScope = undefined;
}

export async function appLogout() {
  resetSessionRequests();
  await writeAppSession({ signedOut: true });
}

interface AppEnvelope { success?: unknown; action?: string; message?: string; data?: unknown }

function truthy(value: unknown) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export interface AppRequestOptions {
  query?: Record<string, string>;
  form?: Record<string, string>;
  token?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  captchaExpiresAt?: number;
}

async function appFetch(host: string, apiPath: string, options: AppRequestOptions): Promise<unknown> {
  return withAppSlot(options.signal, async () => {
    if (options.captchaExpiresAt !== undefined && options.captchaExpiresAt <= Date.now()) {
      throw new JavDbAppCaptchaError('验证码已过期，请换一张');
    }
    const params = await publicParams();
    const token = options.token;
    const headers: Record<string, string> = {
      'user-agent': USER_AGENT,
      'jdsignature': appSignature(),
      'accept-language': 'zh-CN',
      'connection': 'keep-alive',
    };
    if (token) headers.authorization = `Bearer ${token}`;
    let url = `${host}${apiPath}`;
    let body: string | undefined;
    if (options.form) {
      const form = new URLSearchParams({ ...params, ...options.form });
      body = form.toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    } else {
      const query = new URLSearchParams({ ...params, ...(options.query || {}) });
      url += `?${query.toString()}`;
    }
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      signal: await withTimeout(options.signal, options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (response.status === 403 || response.status === 429) {
      await response.body?.cancel().catch(() => {});
      const retryAfter = response.headers.get('retry-after')?.trim() ?? '';
      const now = Date.now();
      const requested = /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      const until = Math.max(now + APP_BACKOFF_MS, Number.isFinite(requested) ? requested : 0);
      appCooldown = new JavDbRateLimitError(until, response.status);
      throw appCooldown;
    }
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      throw new JavDbAppAuthError('JavDB 登录未通过，请检查账号或重新登入');
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`JavDB APP-API HTTP ${response.status}`);
    let envelope: AppEnvelope;
    try { envelope = JSON.parse(text) as AppEnvelope; } catch { throw new Error('JavDB APP-API 返回格式无效'); }
    if (!truthy(envelope.success)) {
      const message = String(envelope.message || '').trim();
      if (envelope.action === 'InvalidCaptcha') throw new JavDbAppCaptchaError('验证码错误，请重新输入');
      if (AUTH_ACTIONS.has(String(envelope.action || ''))) throw new JavDbAppAuthError(message || 'JavDB APP-API 需要登录');
      throw new Error(message || `JavDB APP-API 返回失败（${envelope.action || 'unknown'}）`);
    }
    return envelope.data ?? {};
  });
}

async function appRequestWithHost(apiPath: string, options: AppRequestOptions): Promise<{ host: string; data: unknown }> {
  options.signal?.throwIfAborted();
  if (appCooldown && appCooldown.retryAt > Date.now()) throw appCooldown;
  let lastError: unknown;
  const now = Date.now();
  for (const host of APP_HOSTS) {
    const until = hostCooldowns.get(host);
    if (until && until > now) { lastError ??= new JavDbRateLimitError(until); continue; }
    try {
      return { host, data: await appFetch(host, apiPath, options) };
    } catch (error) {
      if (error instanceof JavDbAppAuthError || error instanceof JavDbRateLimitError) throw error;
      lastError = error;
      hostCooldowns.set(host, Date.now() + HOST_COOLDOWN_MS);
      if (options.signal?.aborted) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('JavDB APP-API 暂不可用');
}

async function appRequest(apiPath: string, options: AppRequestOptions): Promise<unknown> {
  return (await appRequestWithHost(apiPath, options)).data;
}

export interface AppCaptcha {
  captchaType: string;
  captchaKey: string;
  /** 服务端返回的 base64 图片（不含 data: 前缀）。 */
  image: string;
  expiresIn?: number;
}

export interface AppCaptchaAnswer {
  code: string;
  key: string;
}

/** 与 App 登录页一致：先取图形验证码，再把 captcha/captcha_key 随登录表单提交。 */
export async function fetchAppCaptcha(signal?: AbortSignal): Promise<AppCaptcha> {
  const sessionSignal = appSessionSignal(signal);
  const issued = await appRequestWithHost('/api/v1/auth/captcha', { form: {}, signal: sessionSignal });
  const data = issued.data as Record<string, unknown>;
  const captchaKey = typeof data.captcha_key === 'string' ? data.captcha_key : '';
  const image = typeof data.image === 'string' ? data.image : '';
  if (!captchaKey || !image) throw new Error('JavDB 验证码响应无效');
  const expiresIn = Number(data.expires_in);
  const lifetime = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 300;
  const now = Date.now();
  for (const [key, challenge] of captchaChallenges) {
    if (challenge.expiresAt <= now) captchaChallenges.delete(key);
  }
  captchaChallenges.set(captchaKey, { host: issued.host, expiresAt: now + lifetime * 1000 });
  return {
    captchaType: typeof data.captcha_type === 'string' ? data.captcha_type : 'image',
    captchaKey,
    image,
    expiresIn: lifetime,
  };
}

async function requestLogin(username: string, password: string, signal: AbortSignal, captcha?: AppCaptchaAnswer, accountId?: string): Promise<AppToken> {
  const form: Record<string, string> = { username, password };
  let challenge: { host: string; expiresAt: number } | undefined;
  if (captcha) {
    challenge = captchaChallenges.get(captcha.key);
    captchaChallenges.delete(captcha.key);
    if (!challenge || challenge.expiresAt <= Date.now()) {
      throw new JavDbAppCaptchaError('验证码已失效，请换一张');
    }
    form.captcha = captcha.code;
    form.captcha_key = captcha.key;
  }
  const options = {
    form,
    signal,
    captchaExpiresAt: challenge?.expiresAt,
  };
  // 图形验证码与发放主机关联，登录提交只发送一次。
  const data = (challenge
    ? await appFetch(challenge.host, '/api/v1/sessions', options)
    : await appRequest('/api/v1/sessions', options)) as Record<string, unknown>;
  const token = typeof data.token === 'string' ? data.token : typeof data.access_token === 'string' ? data.access_token : '';
  if (!token) throw new JavDbAppAuthError('登录响应没有 token');
  // 与 App 一致：以响应里的 data.user.username 为准（允许用邮箱登录）。
  const user = data.user && typeof data.user === 'object' ? data.user as Record<string, unknown> : undefined;
  const canonicalUsername = typeof user?.username === 'string' && user.username.trim() ? user.username.trim() : username;
  return { token, username: canonicalUsername, accountId, savedAt: Date.now() };
}

export async function ensureAppLogin(signal?: AbortSignal, interactive?: { captcha?: AppCaptchaAnswer }) {
  if (!interactive) return appStatus();
  const sessionSignal = appSessionSignal(signal);
  const stored = await readAppSession();
  sessionSignal.throwIfAborted();
  if (stored && !('signedOut' in stored)) {
    const expiresAt = jwtExpiry(stored.token);
    if (!expiresAt || expiresAt > Date.now()) {
      return sessionStatus(stored);
    }
  }
  const accounts = await listAccounts();
  if (!accounts.length) throw new JavDbAppAuthError('尚未添加 JavDB 账号');
  let lastError: unknown;
  for (const account of accounts) {
    try {
      return await appLogin(account.username, account.password, signal, interactive.captcha, account.id);
    } catch (error) {
      sessionSignal.throwIfAborted();
      if (!(error instanceof JavDbAppAuthError) || error instanceof JavDbAppCaptchaError) throw error;
      lastError = error;
    }
  }
  if (lastError instanceof JavDbAppAuthError) throw lastError;
  throw new JavDbAppAuthError('JavDB 账号登录失败');
}

export async function appLogin(username: string, password: string, signal?: AbortSignal, captcha?: AppCaptchaAnswer, accountId?: string) {
  const previous = appSessionSignal(signal);
  const stored = await requestLogin(username, password, previous, captcha, accountId);
  previous.throwIfAborted();
  resetSessionRequests();
  await writeAppSession(stored, appSessionSignal(signal));
  return sessionStatus(stored);
}

export async function appLoginSaved(accountId: string, signal?: AbortSignal, captcha?: AppCaptchaAnswer) {
  const account = (await listAccounts()).find(row => row.id === accountId);
  if (!account) throw new JavDbAppAuthError('该 JavDB 账号已移除');
  return appLogin(account.username, account.password, signal, captcha, account.id);
}

async function requireAppSession(signal: AbortSignal) {
  const stored = await readAppSession();
  signal.throwIfAborted();
  if (!stored || 'signedOut' in stored) throw new JavDbAppAuthError('请先登入 JavDB');
  const expiresAt = jwtExpiry(stored.token);
  if (expiresAt && expiresAt <= Date.now()) throw new JavDbAppAuthError('JavDB 登录已过期，请重新登入');
  return stored;
}

async function appData(apiPath: string, options: AppRequestOptions & { signal: AbortSignal }, session: AppToken): Promise<unknown> {
  const { signal } = options;
  signal.throwIfAborted();
  try {
    return await appRequest(apiPath, { ...options, token: session.token });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof JavDbAppAuthError) await writeAppSession(undefined, signal);
    throw error;
  }
}

interface AppItem {
  id?: unknown; number?: unknown; title?: unknown; origin_title?: unknown;
  cover_url?: unknown; thumb_url?: unknown; release_date?: unknown; duration?: unknown; score?: unknown;
  episodes?: unknown;
}

interface AppMovie extends AppItem {
  summary?: unknown; tags?: unknown; actors?: unknown; maker_name?: unknown; series_name?: unknown; director_name?: unknown;
}

const DETAIL_TTL = 24 * 60 * 60_000;
const SEARCH_TTL = 30 * 60_000;
const EMPTY_SEARCH_TTL = 5 * 60_000;
const NUMBER_TTL = 60 * 60_000;

function makeMetadataScope(key: string) {
  return { key, cacheSignal: AbortSignal.any([metadataCacheSignal('movie'), metadataCacheSignal('anime')]),
    details: new JavDbMetadataMemo<AdultMetadataCandidate | undefined>(1500),
    searches: new JavDbMetadataMemo<AppItem[]>(500), numbers: new JavDbMetadataMemo<string | null>(3000) };
}
let metadataScope: ReturnType<typeof makeMetadataScope> | undefined;

async function metadataContext(requestSignal?: AbortSignal) {
  const lifetime = sessionController.signal;
  const signal = appSessionSignal(requestSignal);
  const session = await requireAppSession(signal);
  const key = createHash('sha256').update(JSON.stringify([tokenFile(), session.token, session.savedAt])).digest('hex');
  if (metadataScope?.key !== key || metadataScope.cacheSignal.aborted) metadataScope = makeMetadataScope(key);
  return { cache: metadataScope, session, signal, lifetime };
}
type MetadataContext = Awaited<ReturnType<typeof metadataContext>>;

function rememberAppNumber(context: MetadataContext, number: string | undefined, id: string) {
  if (!number) return;
  const previous = context.cache.numbers.get(number);
  context.cache.numbers.set(number, previous === undefined || previous === id ? id : null, NUMBER_TTL);
}

function appMovieId(id: unknown) {
  const key = typeof id === 'string' || typeof id === 'number' ? String(id) : '';
  return /^[a-z0-9_-]{1,64}$/i.test(key) ? key : undefined;
}

function appEpisodeCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 10_000 ? value : undefined;
}

const shortText = (value: unknown, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) || undefined : undefined;
const releaseDate = (value: unknown) => typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] : undefined;
const coverUrl = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim()) return;
  const url = URL.parse(value);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
};

function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.slice(0, 30).flatMap(item => {
    if (typeof item === 'string') return shortText(item, 80) ?? [];
    if (item && typeof item === 'object') {
      const name = (item as Record<string, unknown>).name ?? (item as Record<string, unknown>).title;
      return shortText(name, 80) ?? [];
    }
    return [];
  }))].slice(0, 30);
}

function durationText(value: unknown) {
  const amount = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined;
  if (!amount || amount <= 0) return undefined;
  // 详情接口的 duration 是分钟；个别实体给的是秒，超过 10 小时按秒换算。
  const minutes = amount > 600 ? Math.round(amount / 60) : Math.round(amount);
  return minutes > 0 ? `${minutes} 分钟` : undefined;
}

export function appMovieCandidate(movie: AppMovie, id: string): AdultMetadataCandidate | undefined {
  const number = movieNumber(String(movie.number ?? ''));
  const title = shortText(movie.title);
  if (!title) return;
  const date = releaseDate(movie.release_date);
  const score = typeof movie.score === 'number' ? movie.score : typeof movie.score === 'string' && movie.score.trim() ? Number(movie.score) : undefined;
  return {
    id: 'javdb:' + (number || id),
    provider: 'javdb',
    title,
    aliases: [shortText(movie.origin_title)].filter((value): value is string => Boolean(value)),
    number,
    cover: coverUrl(movie.cover_url) ?? coverUrl(movie.thumb_url),
    synopsis: shortText(movie.summary, 2000),
    date,
    year: date?.slice(0, 4),
    duration: durationText(movie.duration),
    studio: shortText(movie.maker_name),
    series: shortText(movie.series_name),
    score: score !== undefined && Number.isFinite(score) && score > 0 ? score : undefined,
    episodes: appEpisodeCount(movie.episodes),
    cast: names(movie.actors),
    tags: names(movie.tags),
    tagSource: 'JavDB',
  };
}

const APP_ANIME_RANK_PAGE_SIZE = 48;

function rankingEntries(movies: unknown, context: MetadataContext): ProfessionalRankBoard['entries'] {
  if (!Array.isArray(movies)) return [];
  return movies.flatMap((raw, index) => {
    const movie = raw as AppItem;
    const title = shortText(movie?.title);
    if (!title) return [];
    const numberText = String(movie?.number ?? '');
    const appId = appMovieId(movie?.id);
    const number = movieNumber(numberText);
    if (appId) rememberAppNumber(context, number, appId);
    return [{
      id: appId || numberText || String(index),
      ...(appId ? { appId } : {}),
      title,
      ...(number ? { number } : {}),
      ...(coverUrl(movie?.cover_url) ?? coverUrl(movie?.thumb_url) ? { cover: coverUrl(movie?.cover_url) ?? coverUrl(movie?.thumb_url) } : {}),
      ...(coverUrl(movie?.thumb_url) ? { thumb: coverUrl(movie?.thumb_url) } : {}),
      ...(releaseDate(movie?.release_date) ? { date: releaseDate(movie?.release_date) } : {}),
      position: index + 1,
    }];
  });
}

/** APP-API 影片榜：看热播 · 高评价，日/周/月与 App 榜单页一致。 */
export async function appMovieRanking(period: 'daily' | 'weekly' | 'monthly',
  signal: AbortSignal): Promise<ProfessionalRankBoard> {
  const context = await metadataContext(signal);
  const data = await appData('/api/v1/rankings/playback', {
    query: { filter_by: 'high_score', period }, signal: context.signal,
  }, context.session) as { movies?: unknown };
  const labels = { daily: '日榜', weekly: '周榜', monthly: '月榜' } as const;
  return { origin: 'JavDB 高评价', period: labels[period], entries: rankingEntries(data?.movies, context) };
}

/** APP-API 动漫榜：类别-动漫，按发布时间倒序（与 App 类别页一致）。 */
export async function appAnimeRanking(signal: AbortSignal, page = 1): Promise<ProfessionalRankBoard> {
  const context = await metadataContext(signal);
  const data = await appData('/api/v1/movies/tags', {
    query: { filter_by: '4:t::::', sort_by: 'release', order_by: 'desc', page: String(page), limit: String(APP_ANIME_RANK_PAGE_SIZE) },
    signal: context.signal,
  }, context.session) as { movies?: unknown; current_page?: number | string };
  if (!Array.isArray(data?.movies)) throw new Error('JavDB 动漫榜单格式无效');
  if (data.current_page !== undefined && Number(data.current_page) !== page) throw new Error('JavDB 返回了错误的榜单页码');
  const entries = rankingEntries(data.movies, context);
  const nextPage = data.movies.length >= APP_ANIME_RANK_PAGE_SIZE ? page + 1 : undefined;
  return { origin: 'JavDB 动漫', period: '最新发布', entries, nextPage };
}

function searchAppMovies(query: string, context: MetadataContext) {
  return context.cache.searches.read(query, context.signal, async work => {
    const signal = AbortSignal.any([work, context.lifetime]);
    const search = await appData('/api/v2/search', { query: { q: query, page: '1', limit: '20' }, signal }, context.session) as
      { movies?: AppItem[]; list?: AppItem[] } | AppItem[];
    const rows = Array.isArray(search) ? search : Array.isArray(search?.movies) ? search.movies : search?.list;
    if (!Array.isArray(rows)) throw new Error('JavDB 搜索结果格式无效');
    return rows.filter(row => row && appMovieId(row.id)).map(({ id, number, title, origin_title, release_date, episodes }) =>
      ({ id, number, title, origin_title, release_date, episodes }));
  }, rows => rows.length ? SEARCH_TTL : EMPTY_SEARCH_TTL);
}

function readAppMovie(id: string, context: MetadataContext) {
  return context.cache.details.read(id, context.signal, async work => {
    const signal = AbortSignal.any([work, context.lifetime]);
    const detail = await appData(`/api/v4/movies/${encodeURIComponent(id)}`, { signal }, context.session) as { movie?: AppMovie };
    const movie = detail?.movie ?? (detail as AppMovie);
    signal.throwIfAborted();
    const candidate = movie && appMovieCandidate(movie, id);
    if (candidate) rememberAppNumber(context, candidate.number, id);
    return candidate;
  }, movie => movie ? DETAIL_TTL : 0);
}

export async function appRankMovieDetails(id: string, signal: AbortSignal) {
  const key = appMovieId(id);
  if (key) return readAppMovie(key, await metadataContext(signal));
}

/** 用番号查 App 详情；搜索和详情都核对番号。 */
export async function appLookupFilm(number: string, requestSignal?: AbortSignal): Promise<AdultMetadataCandidate | undefined> {
  if (!number) return;
  const context = await metadataContext(requestSignal);
  const knownId = context.cache.numbers.get(number);
  if (knownId) {
    const movie = await readAppMovie(knownId, context);
    if (movie?.number === number) return movie;
  }
  const list = await searchAppMovies(movieNumberQuery(number), context);
  const hit = list.find(item => appMovieId(item.id) !== knownId && movieNumber(String(item.number ?? '')) === number);
  const id = appMovieId(hit?.id);
  if (!id) return;
  const candidate = await readAppMovie(id, context);
  return candidate?.number === number ? candidate : undefined;
}

type AppAnimeQuery = Extract<AdultMetadataRequest, { mode: 'auto' | 'manual' }>;

export async function appLookupAnime(input: AppAnimeQuery, requestSignal: AbortSignal) {
  const context = await metadataContext(requestSignal);
  const number = input.mode === 'auto' ? input.number : movieNumber(input.title);
  const alias = input.mode === 'auto' ? input.alias : undefined;
  const titles = new Set([input.title, alias ?? ''].flatMap(metadataTitleKeys));
  const queries = number ? [movieNumberQuery(number)] : [...new Set([
    ...titleVariants(alias || input.title).reverse(), ...titleVariants(input.title),
  ])].slice(0, 2);
  const knownId = input.mode === 'auto' && number ? context.cache.numbers.get(number) : undefined;
  if (knownId) {
    const candidate = await readAppMovie(knownId, context);
    if (candidate && candidate.number === number && metadataAgrees(candidate, input) && pickAdultMetadata([candidate], input))
      return { candidates: [], matched: candidate };
  }
  const hits = new Set<string>();
  for (const query of queries) {
    const list = await searchAppMovies(query, context);
    for (const item of list) {
      const id = appMovieId(item.id);
      if (!id || id === knownId) continue;
      if (input.mode === 'auto' && !metadataAgrees({
        year: releaseDate(item.release_date)?.slice(0, 4), episodes: appEpisodeCount(item.episodes),
      }, input)) continue;
      const exactTitle = [item.title, item.origin_title].some(title =>
        typeof title === 'string' && metadataTitleKeys(title).some(key => titles.has(key)));
      if (number ? movieNumber(String(item.number ?? '')) === number : exactTitle || input.mode === 'manual') hits.add(id);
    }
    if (hits.size) break;
  }
  if (input.mode === 'auto' && hits.size > 4) return { candidates: [] };
  const candidates: AdultMetadataCandidate[] = [];
  for (const id of [...hits].slice(0, 4)) {
    const candidate = await readAppMovie(id, context);
    if (candidate && (!number || candidate.number === number)) candidates.push(candidate);
  }
  if (input.mode === 'manual') return { candidates };
  const matched = pickAdultMetadata(candidates.filter(candidate => metadataAgrees(candidate, input)), input);
  return matched ? { candidates: [], matched } : { candidates: [] };
}
