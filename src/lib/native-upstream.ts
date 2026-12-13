import { Agent, request } from 'node:http';
import { Readable } from 'node:stream';
import { nativeVodSocket, usesNativeCms } from './cms-service';
import { fetchUpstream, fetchUpstreamWithMeta, type FetchOptions } from './fetch-utils';
import type { PlaybackProbe } from './types';

const agent = new Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8 });
type Scope = 'data' | 'media' | 'live' | 'live-data';

interface NativeOptions {
  scope: Scope;
  headers?: HeadersInit;
  method?: string;
  body?: string;
  timeout: number;
  signal: AbortSignal;
}

async function callNative(path: string, { body, method = 'GET', headers, signal }: Omit<NativeOptions, 'scope' | 'timeout'>, socket?: string) {
  const socketPath = socket ?? await nativeVodSocket(signal);
  signal.throwIfAborted();
  const outgoing = Object.fromEntries(new Headers(headers));
  if (body !== undefined) outgoing['content-length'] = String(Buffer.byteLength(body));
  return new Promise<Response>((resolve, reject) => {
    const call = request({ socketPath, path, method, headers: outgoing, signal, agent }, res => {
      try {
        const status = res.statusCode || 502;
        const received = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (typeof value === 'string') received.set(key, value);
          else if (key === 'set-cookie' && value) for (const cookie of value) received.append(key, cookie);
        }
        const empty = method === 'HEAD' || [204, 205, 304].includes(status);
        if (empty) res.resume();
        const stream = empty ? null : Readable.toWeb(res, {
          strategy: { highWaterMark: 64 * 1024, size: chunk => (chunk as Uint8Array).byteLength },
        }) as ReadableStream<Uint8Array>;
        resolve(new Response(stream, { status, headers: received }));
      } catch (error) { res.destroy(); reject(error); }
    });
    call.once('error', reject);
    call.end(body);
  });
}

export function parseNativeBookPage(mode: 'css' | 'json' | 'xpath', body: string, signal: AbortSignal) {
  return callNative('/library/' + mode, { body, method: 'POST', headers: { 'content-type': 'application/json' }, signal });
}

export function fetchNativeBookPage(socket: string, body: string, headers: Headers, signal: AbortSignal, image = false) {
  return callNative(image ? '/library/image' : '/library/fetch', { body, method: 'POST', headers, signal }, socket);
}

export async function probeNativeMedia(options: { url: string; duration?: boolean; fallback?: boolean; referer?: string; quality?: boolean }, signal: AbortSignal) {
  if (!usesNativeCms() || process.env.LIBRETV_MEDIA_PROBE === '0') return;
  const socket = await nativeVodSocket(signal).catch(() => undefined);
  signal.throwIfAborted();
  if (!socket) return;
  const response = await callNative('/media/probe', {
    body: JSON.stringify(options), method: 'POST', headers: { 'content-type': 'application/json' }, signal,
  }, socket);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error('本机媒体探测请求失败');
  }
  return await response.json() as PlaybackProbe;
}

export async function nativeUpstream(url: string, options: NativeOptions) {
  const params = new URLSearchParams({ url, scope: options.scope, timeout: String(options.timeout) });
  const response = await callNative('/upstream?' + params, options);
  const finalUrl = response.headers.get('x-yytv-final-url');
  if (!finalUrl) {
    if (options.method === 'HEAD') throw new Error(`上游请求失败（HTTP ${response.status}）`);
    throw new Error((await response.text()).slice(0, 200) || '上游请求失败');
  }
  return { res: response, finalUrl, rewritten: response.headers.get('x-yytv-hls') === '1' };
}

type DataScope = 'data' | 'live-data';

function canFetchNatively(options: FetchOptions, scope: DataScope) {
  return usesNativeCms() && !options.headersForUrl && !options.onResponse && !options.fetchHop && options.safeRedirects !== false &&
    (options.body == null || typeof options.body === 'string') &&
    (!options.method || ['GET', 'HEAD', 'POST'].includes(options.method)) &&
    (!options.allowPrivate || scope === 'live-data');
}

async function fetchNativeData(url: string, options: FetchOptions, scope: DataScope) {
  const duration = options.timeoutMs ?? 8000;
  const timeout = AbortSignal.timeout(duration);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let error: unknown;
  for (let attempt = 0; attempt <= (options.retries ?? 0); attempt++) {
    try {
      signal.throwIfAborted();
      return await nativeUpstream(url, { scope, headers: options.headers, timeout: duration, signal,
        method: options.method, body: typeof options.body === 'string' ? options.body : undefined });
    } catch (cause) { error = cause; }
  }
  throw error;
}

export async function fetchSharedUpstream(url: string, options: FetchOptions = {}, scope: DataScope = 'data'): Promise<Response> {
  if (!canFetchNatively(options, scope)) return fetchUpstream(url, options);
  return (await fetchNativeData(url, options, scope)).res;
}

export function fetchSharedUpstreamWithMeta(url: string, options: FetchOptions, scope: DataScope) {
  return canFetchNatively(options, scope) ? fetchNativeData(url, options, scope) : fetchUpstreamWithMeta(url, options);
}

export async function nativeMergeRecommendations<T>(entries: Array<[string, T]>) {
  const body = JSON.stringify(entries);
  return callNative('/recommend/merge', { method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json' }, body });
}
export async function nativeImdbRatings(ids: string[]) {
  const response = await callNative('/recommend/imdb', { method: 'POST', signal: AbortSignal.timeout(12000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(ids) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('IMDb 评分索引暂时无法读取');
  }
  return await response.json() as Record<string, { rating: number; votes: number }>;
}
