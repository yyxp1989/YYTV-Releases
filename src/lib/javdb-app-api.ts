import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { JavDbRateLimitError, type AdultMetadataCandidate } from './adult-metadata';
import { listAccounts } from './javdb-accounts';
import { movieNumber, movieNumberQuery } from './adult-movie-number';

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

const hostCooldowns = new Map<string, number>();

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

interface AppToken { token: string; username?: string; savedAt: number }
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

export async function appStatus(): Promise<{ configured: boolean; expiresAt?: number; username?: string; signedOut?: true }> {
  const stored = await readAppSession();
  if (!stored) return { configured: false };
  if ('signedOut' in stored) return { configured: false, signedOut: true };
  const expiresAt = jwtExpiry(stored.token);
  if (expiresAt && expiresAt <= Date.now()) return { configured: false, username: stored.username };
  return { configured: true, expiresAt, username: stored.username };
}

export async function appLogout() {
  sessionController.abort(new JavDbAppAuthError('已退出 JavDB APP-API'));
  sessionController = new AbortController();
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
}

async function appFetch(host: string, apiPath: string, options: AppRequestOptions): Promise<unknown> {
  return withAppSlot(options.signal, async () => {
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
    const text = await response.text();
    if (!response.ok) throw new Error(`JavDB APP-API HTTP ${response.status}`);
    let envelope: AppEnvelope;
    try { envelope = JSON.parse(text) as AppEnvelope; } catch { throw new Error('JavDB APP-API 返回格式无效'); }
    if (!truthy(envelope.success)) {
      const message = String(envelope.message || '').trim();
      if (AUTH_ACTIONS.has(String(envelope.action || ''))) throw new JavDbAppAuthError(message || 'JavDB APP-API 需要登录');
      throw new Error(message || `JavDB APP-API 返回失败（${envelope.action || 'unknown'}）`);
    }
    return envelope.data ?? {};
  });
}

async function appRequest(apiPath: string, options: AppRequestOptions): Promise<unknown> {
  options.signal?.throwIfAborted();
  if (appCooldown && appCooldown.retryAt > Date.now()) throw appCooldown;
  let lastError: unknown;
  const now = Date.now();
  for (const host of APP_HOSTS) {
    const until = hostCooldowns.get(host);
    if (until && until > now) { lastError ??= new JavDbRateLimitError(until); continue; }
    try {
      return await appFetch(host, apiPath, options);
    } catch (error) {
      if (error instanceof JavDbAppAuthError || error instanceof JavDbRateLimitError) throw error;
      lastError = error;
      hostCooldowns.set(host, Date.now() + HOST_COOLDOWN_MS);
      if (options.signal?.aborted) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('JavDB APP-API 暂不可用');
}

async function login(username: string, password: string, signal: AbortSignal): Promise<AppToken> {
  const data = await appRequest('/api/v1/sessions', {
    form: { username, password },
    signal,
  }) as Record<string, unknown>;
  const token = typeof data.token === 'string' ? data.token : typeof data.access_token === 'string' ? data.access_token : '';
  if (!token) throw new JavDbAppAuthError('登录响应没有 token');
  const stored = { token, username, savedAt: Date.now() };
  await writeAppSession(stored, signal);
  return stored;
}

export async function appLogin(username: string, password: string, signal?: AbortSignal) {
  await login(username, password, appSessionSignal(signal));
  return appStatus();
}

async function autoLogin(signal: AbortSignal): Promise<AppToken> {
  const accounts = await listAccounts();
  if (!accounts.length) throw new JavDbAppAuthError('尚未添加 JavDB 账号');
  let lastError: unknown;
  for (const account of accounts) {
    try {
      return await login(account.username, account.password, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof JavDbAppAuthError)) throw error;
      lastError = error;
    }
  }
  if (lastError instanceof JavDbAppAuthError) throw lastError;
  throw new JavDbAppAuthError('JavDB 账号登录失败');
}

async function appData(apiPath: string, options: AppRequestOptions & { signal: AbortSignal }): Promise<unknown> {
  const { signal } = options;
  let stored = await readAppSession();
  signal.throwIfAborted();
  if (stored && 'signedOut' in stored) throw new JavDbAppAuthError('已退出 JavDB APP-API，请重新登录');
  const expiresAt = stored ? jwtExpiry(stored.token) : undefined;
  if (!stored || (expiresAt && expiresAt <= Date.now())) {
    stored = await autoLogin(signal);
  }
  try {
    return await appRequest(apiPath, { ...options, token: stored.token });
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof JavDbAppAuthError)) throw error;
    // token 失效时清掉旧 token，用账号库重新登录并重试一次。
    await writeAppSession(undefined, signal);
    const next = await autoLogin(signal);
    return appRequest(apiPath, { ...options, token: next.token });
  }
}

interface AppItem {
  id?: unknown; number?: unknown; title?: unknown; origin_title?: unknown;
  cover_url?: unknown; thumb_url?: unknown; release_date?: unknown; duration?: unknown; score?: unknown;
}

interface AppMovie extends AppItem {
  summary?: unknown; tags?: unknown; actors?: unknown; maker_name?: unknown; series_name?: unknown; director_name?: unknown;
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
    cast: names(movie.actors),
    tags: names(movie.tags),
    tagSource: 'JavDB',
  };
}

/** 用番号查 App 详情；只接受番号完全一致的结果。 */
export async function appLookupFilm(number: string, requestSignal?: AbortSignal): Promise<AdultMetadataCandidate | undefined> {
  if (!number) return;
  const signal = appSessionSignal(requestSignal);
  const search = await appData('/api/v2/search', { query: { q: movieNumberQuery(number), page: '1', limit: '20' }, signal }) as
    { movies?: AppItem[]; list?: AppItem[] } | AppItem[];
  const list = Array.isArray(search) ? search
    : Array.isArray(search?.movies) ? search.movies
    : Array.isArray(search?.list) ? search.list : [];
  const hit = list.find(item => item && movieNumber(String(item.number ?? '')) === number);
  if (!hit?.id) return;
  const detail = await appData(`/api/v4/movies/${encodeURIComponent(String(hit.id))}`, { signal }) as { movie?: AppMovie };
  const movie = detail?.movie ?? (detail as AppMovie);
  if (!movie) return;
  return appMovieCandidate(movie, String(hit.id));
}
