import { isProxiedUri, PROXY_BASE } from './m3u8';
import { parseM3u8Playlist, type ParsedPlaylist } from './m3u8-parse';

/**
 * HLS 分片并发下载，按播放顺序写出 TS 或流式转封装 MP4。
 * Cache Storage 可复用已下载分片。刷新后重试仍需重新选择保存位置。
 */

const DL_CACHE_NAME = 'libretv-dl-v1';
const SEGMENT_TIMEOUT_MS = 20_000;
const MAX_SEGMENT_RETRIES = 3;

export class PauseResumeController {
  private paused = false;
  private waiters: Array<() => void> = [];

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    const waiters = this.waiters.splice(0);
    for (const w of waiters) w();
  }

  getPaused(): boolean {
    return this.paused;
  }

  async waitIfPaused(): Promise<void> {
    if (!this.paused) return;
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }

  destroy(): void {
    this.resume();
  }
}

export interface DownloadProgress {
  current: number;
  total: number;
  percentage: number;
  status: 'downloading' | 'processing' | 'done' | 'error';
  message?: string;
}

/**
 * 分片缓存 key。Cache Storage 的 put/match 只接受 http(s) scheme——
 * 自定义字符串（如 `libretv-dl-v1:dl:...`）会被 URL 解析成同名自定义协议，
 * put 直接抛 "Request scheme ... is unsupported"。因此用一段不会被真实
 * 请求的保留域名构造合法 URL，仅作缓存 key 使用；taskId 经编码避免歧义。
 */
const DL_CHUNK_ORIGIN = 'https://dl.libretv.local';

function dlChunkKey(taskId: string, index: number): string {
  return `${DL_CHUNK_ORIGIN}/${encodeURIComponent(taskId)}/${index}`;
}

/**
 * 是否具备断点缓存能力。Cache Storage 只在安全上下文（HTTPS / localhost）存在，
 * HTTP 部署、部分 WebView 与旧浏览器都没有它。下载链路依赖它暂存分片，
 * 缺了只能提前告知，而不是等 caches.open 抛出裸的 ReferenceError。
 */
export function supportsChunkCache(): boolean {
  return typeof caches !== 'undefined';
}

export async function clearDownloadChunks(taskId: string): Promise<void> {
  if (typeof window !== 'undefined') await window.libreTVDesktop?.clearDownloadSegments?.(taskId).catch(() => {});
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(DL_CACHE_NAME);
    const keys = await cache.keys();
    const prefix = `${DL_CHUNK_ORIGIN}/${encodeURIComponent(taskId)}/`;
    await Promise.all(keys.filter((r) => r.url.startsWith(prefix)).map((r) => cache.delete(r)));
  } catch { /* 忽略 */ }
}

/**
 * 分片取回失败。retryable=false 表示确定性失败——源站根本没有这个分片（404/410）。
 * 这类缺失在采集站很常见：m3u8 完整列出了整集，但服务器上的分片是转码/上传
 * 不完整的产物。对它重试只会白等（3 次退避共 6 秒），而且最终必然失败——
 * 播放侧 hls.js 会直接跳过这类分片，所以表现为「能播、下不了」。
 */
class SegmentFetchError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
  }
}

class SegmentStoreError extends Error {}

async function fetchSegmentResponse(url: string, signal: AbortSignal, fresh: boolean) {
  const res = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(SEGMENT_TIMEOUT_MS), signal]),
    headers: { Accept: '*/*' }, ...(fresh && { cache: 'reload' }) });
  if (!res.ok) {
    // 5xx / 408 / 429 多为源站抖动或限流，值得退避重试；其余 4xx 视为确定性缺失
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
    await res.body?.cancel().catch(() => {});
    throw new SegmentFetchError(`HTTP ${res.status}`, retryable);
  }
  if (res.status === 206) {
    await res.body?.cancel().catch(() => {});
    throw new SegmentFetchError('源站返回的分片不完整', true);
  }
  return res;
}

async function fetchSegment(url: string, signal: AbortSignal, fresh: boolean): Promise<ArrayBuffer> {
  const res = await fetchSegmentResponse(url, signal, fresh);
  const data = await res.arrayBuffer();
  if (!data.byteLength) throw new SegmentFetchError('源站返回的分片不完整', true);
  return data;
}

/**
 * 取回单个分片（含退避重试）。返回 undefined 表示任务已中止，调用方应直接 return。
 * 4xx 视为源站确定性缺失：立刻抛错并提示换源，不做无谓的退避重试。
 */
async function retrySegment<T>(
  index: number,
  signal: AbortSignal,
  load: (retry: boolean) => Promise<T>,
): Promise<T | undefined> {
  let reason = '';
  for (let retry = 0; retry < MAX_SEGMENT_RETRIES; retry++) {
    if (signal.aborted) return undefined;
    try {
      return await load(retry > 0);
    } catch (err) {
      if (signal.aborted) return undefined;
      if (err instanceof SegmentStoreError) throw err;
      if (err instanceof SegmentFetchError && !err.retryable) {
        throw new Error(`分片 ${index} 源站缺失（${err.message}），该来源无法完整下载，建议更换来源`);
      }
      reason = err instanceof SegmentFetchError ? `：${err.message}` : '';
      if (retry + 1 < MAX_SEGMENT_RETRIES) await new Promise((r) => setTimeout(r, 1000 * (retry + 1)));
    }
  }
  throw new Error(`分片 ${index} 下载失败（已重试 ${MAX_SEGMENT_RETRIES} 次）${reason}`);
}

/**
 * HLS AES-128 分片解密（AES-CBC / PKCS7）。
 * IV 规则（RFC 8216 §4.3.2.4）：KEY 带IV 属性时全部分片共用；**无 IV 属性时
 * IV = 分片的媒体序列号（16 字节大端）**，逐分片递增——恒用零向量会导致
 * 首片恰好正确、后续全部解密失败。
 */
function ivForSegment(mediaSequence: number, segmentIndexZeroBased: number): Uint8Array {
  const seq = BigInt(mediaSequence + segmentIndexZeroBased);
  const iv = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    iv[15 - i] = Number((seq >> BigInt(8 * i)) & 0xffn);
  }
  return iv;
}

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.padStart(32, '0').slice(0, 32).match(/.{2}/g)!.map((h) => parseInt(h, 16)));
}

export async function decryptSegment(
  data: ArrayBuffer,
  key: BufferSource,
  ivHex: string | undefined,
  mediaSequence: number,
  segmentIndexZeroBased: number
): Promise<ArrayBuffer> {
  return decryptWithKey(data, await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['decrypt']), ivHex, mediaSequence, segmentIndexZeroBased);
}

async function decryptWithKey(data: ArrayBuffer, key: CryptoKey, ivHex: string | undefined, mediaSequence: number, index: number) {
  if (!data.byteLength || data.byteLength % 16 !== 0) throw new SegmentFetchError('加密分片不完整', true);
  const iv = ivHex ? hexToBytes(ivHex) : ivForSegment(mediaSequence, index);
  try { return await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, key, data); }
  catch { throw new SegmentFetchError('加密分片未通过解密校验', true); }
}

export interface DownloadJobOptions {
  adFilter?: boolean;
  source?: string;
  taskId: string;
  url: string;
  title: string;
  format: 'TS' | 'MP4';
  concurrency?: number;
  signal: AbortSignal;
  pause: PauseResumeController;
  onProgress: (p: DownloadProgress) => void;
  /** 在用户手势内选好的保存目标 */
  target: import('./download-saver').SaveTarget;
  /**
   * 经服务器中转下载：m3u8 改由 /api/proxy 拉取，返回内容里的分片/key 已按代理
   * 地址重写，于是整集流量同源经过服务器——源站跨域 / 防盗链 / 混合内容导致
   * 直连失败时的兜底。默认关闭（服务器带宽成本由部署者承担）。
   */
  proxy?: boolean;
}

/** 无 Cache Storage 的降级：串行下载并立即写出，不落缓存（无断点、并发 1） */
async function runStreamingJob(ctx: {
  parsed: ParsedPlaylist;
  format: 'TS' | 'MP4';
  readSegment: (index: number) => Promise<ArrayBuffer | undefined>;
  target: DownloadJobOptions['target'];
  pause: PauseResumeController;
  signal: AbortSignal;
  total: number;
  report: (current: number, total: number, status: DownloadProgress['status']) => void;
}): Promise<void> {
  const { parsed, format, readSegment, target, pause, signal, total, report } = ctx;
  const output = await prepareDownloadOutput(target, format, parsed.totalDuration);
  for (let i = 1; i <= total; i++) {
    if (signal.aborted) return;
    await pause.waitIfPaused();
    if (signal.aborted) return;
    const data = await readSegment(i);
    if (!data || signal.aborted) return;
    await output.write(new Uint8Array(data));
    report(i, total, 'downloading');
  }
  if (signal.aborted) return;
  report(total, total, 'processing');
  await output.close();
}

async function prepareDownloadOutput(target: DownloadJobOptions['target'], format: DownloadJobOptions['format'], durationSeconds: number) {
  if (format === 'TS') return target;
  if (target.startMp4) {
    await target.startMp4();
    return target;
  }
  const { StreamingTransmuxer } = await import('./mp4-transmuxer');
  const transmuxer = new StreamingTransmuxer(target, { durationSeconds });
  return { write: (data: Uint8Array) => transmuxer.pushAndTransmux(data), close: () => transmuxer.finish() };
}

/**
 * 把解析阶段的失败翻译成可操作的原因。浏览器直连被 CORS / 混合内容 / DNS 拦下时，
 * fetch 只会给出 `TypeError: Failed to fetch`——对用户没有任何信息量。而下载链路
 * 没有播放器那样的代理回退（player-shell 遇直连致命错误会改走 /api/proxy），
 * 所以「能播不能下」多半卡在这里，必须把下一步该做什么讲清楚。
 */
function describeParseFailure(url: string, err: unknown): string {
  const reason = err instanceof Error ? err.message : '未知错误';
  const base = `播放列表解析失败：${reason}`;
  if (!/failed to fetch|networkerror|load failed/i.test(reason)) return base;
  if (isMixedContentBlocked(url)) {
    return `${base}——该来源是 HTTP 地址，HTTPS 页面无法直连下载（混合内容被拦截），建议更换来源`;
  }
  return `${base}——无法直连该来源（跨域限制或域名不可达），建议更换来源`;
}

/** 页面是 HTTPS 而目标是 http:// 时，浏览器按混合内容策略直接拦截 */
function isMixedContentBlocked(target: string): boolean {
  if (typeof location === 'undefined' || location.protocol !== 'https:') return false;
  return /^http:\/\//i.test(target);
}

/**
 * 执行一次整集下载。调用方（DownloadManager）负责：
 * 在用户手势内 pickSaveTarget、构造 AbortSignal/PauseResumeController、
 * 更新 Dexie 任务状态；本函数只负责解析 → 并发下载 → 顺序写出。
 */
export async function runDownloadJob(opts: DownloadJobOptions): Promise<void> {
  let completed = false;
  try {
    await runDownloadJobInternal(opts);
    completed = !opts.signal.aborted;
  } finally {
    if (!completed) {
      try { await opts.target.abort(); } catch { /* Keep the original download error. */ }
    }
  }
}

async function runDownloadJobInternal(opts: DownloadJobOptions): Promise<void> {
  const { taskId, url, format, signal, pause, onProgress, target } = opts;
  const concurrency = Math.min(Math.max(opts.concurrency ?? 8, 1), 16);

  // 内部硬停控制器：任一 worker 判失败就掐掉其余 worker。否则 Promise.all 已经
  // reject、任务早已标记失败，后台 worker 还在继续请求分片耗流量。与外部 signal
  // 组合后，用户取消（外部 abort）的语义保持不变。
  const hardStop = new AbortController();
  const jobSignal = AbortSignal.any([signal, hardStop.signal]);

  const report = (current: number, total: number, status: DownloadProgress['status'], message?: string) => {
    onProgress({
      current,
      total,
      percentage: total > 0 ? Math.round((current / total) * 100) : 0,
      status,
      message,
    });
  };

  // —— 解析（重试 2 次） ——
  // 代理模式：m3u8 经 /api/proxy 拉取，代理会把内容里的分片/key 一并重写为代理
  // 地址，因此后续分片请求自动同源——这是直连被 CORS / 混合内容拦下时的兜底
  // （与播放器一致：player-shell 遇致命直连错误也会改走代理）。
  const playlistUrl = opts.proxy && !isProxiedUri(url) ? `${PROXY_BASE}${encodeURIComponent(url)}` : url;
  let parsed: ParsedPlaylist;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      parsed = await parseM3u8Playlist(playlistUrl, 0, undefined, { stripLeadAd: opts.adFilter, source: opts.source, signal });
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr || !parsed!) {
    throw new Error(describeParseFailure(url, lastErr));
  }
  if (parsed.byterange) throw new Error('该集使用 BYTERANGE 分片，暂不支持下载');

  const total = parsed.segments.length;
  report(0, total, 'downloading');

  // Per-segment keys/IVs preserve encryption after ad removal and key rotation.
  const keys = new Map<string, Promise<CryptoKey>>();
  const segmentDecoder = async (index: number) => {
    const segment = parsed.segments[index - 1];
    const conf = segment.aesConf === undefined ? parsed.aesConf : segment.aesConf;
    if (!conf) return async (data: ArrayBuffer) => {
      if (!data.byteLength) throw new SegmentFetchError('源站返回空分片', true);
      return data;
    };
    if (conf.method !== 'AES-128') throw new Error('该加密格式暂不支持下载');
    let key = keys.get(conf.uri);
    if (!key) {
      key = fetch(conf.uri, { signal: AbortSignal.any([jobSignal, AbortSignal.timeout(SEGMENT_TIMEOUT_MS)]) }).then(async res => {
        if (!res.ok) throw new Error(`解密密钥加载失败（HTTP ${res.status}）`);
        const bytes = await res.arrayBuffer();
        if (bytes.byteLength !== 16) throw new Error('解密密钥长度无效');
        return crypto.subtle.importKey('raw', bytes, 'AES-CBC', false, ['decrypt']);
      }, () => { throw new Error('解密密钥连接失败'); });
      keys.set(conf.uri, key);
    }
    const secret = await key;
    return (data: ArrayBuffer) => decryptWithKey(data, secret, conf.iv, parsed.mediaSequence, index - 1);
  };

  const fetchChecked = async (index: number, decode: (data: ArrayBuffer) => Promise<ArrayBuffer>, fresh = false) => {
    let decoded: ArrayBuffer | undefined;
    const raw = await retrySegment(index, jobSignal, async retry => {
      const data = await fetchSegment(parsed.segments[index - 1].url, jobSignal, fresh || retry);
      decoded = await decode(data);
      return data;
    });
    return raw && decoded ? { raw, decoded } : undefined;
  };

  if (target.segment) {
    const cancel = () => void target.segment?.('cancel-fetches').catch(() => {});
    jobSignal.addEventListener('abort', cancel, { once: true });
    try {
      await runNativeSegments(opts, parsed, target.segment, segmentDecoder, report, jobSignal, hardStop, concurrency);
    } finally {
      jobSignal.removeEventListener('abort', cancel);
      await target.segment('close').catch(() => {});
    }
    return;
  }

  // —— 无 Cache Storage（HTTP 页面 / 老浏览器）：退化为串行「边下边写」 ——
  // 没有断点、并发为 1，但功能可用；原先这条路径是直接失败的
  if (!supportsChunkCache()) {
    await runStreamingJob({ parsed, format, target, pause, signal: jobSignal, total, report,
      readSegment: async index => (await fetchChecked(index, await segmentDecoder(index)))?.decoded });
    if (!jobSignal.aborted) report(total, total, 'done');
    return;
  }

  // —— 并发下载分片（Cache Storage 断点） ——
  const cache = await caches.open(DL_CACHE_NAME);
  const chunkKey = (index: number) => dlChunkKey(taskId, index);
  const chunkSource = (index: number) => encodeURIComponent(parsed.segments[index - 1].url);
  const validChunk = async (index: number) => {
    const response = await cache.match(new Request(chunkKey(index)));
    return response?.headers.get('X-YYTV-Segment') === chunkSource(index) ? response : undefined;
  };
  const saveChunk = async (index: number, buffer: ArrayBuffer) => {
    try {
      await cache.put(new Request(chunkKey(index)), new Response(buffer, {
        headers: { 'Content-Type': 'video/mp2t', 'X-YYTV-Segment': chunkSource(index) },
      }));
    } catch (error) {
      throw new Error(`分片缓存写入失败（浏览器存储空间可能不足）：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  let cursor = 0;
  // 恢复：统计已有分片数作为起点
  let current = 0;
  for (let i = 1; i <= total; i++) {
    if (await validChunk(i)) current += 1;
  }
  report(current, total, 'downloading');

  const worker = async (): Promise<void> => {
    while (cursor < total) {
      if (jobSignal.aborted) return;
      await pause.waitIfPaused();
      const index = ++cursor; // 1 基
      // Other workers may have claimed the remaining segments while this one
      // awaited pause/cache I/O. Never read past the playlist.
      if (index > total) return;
      if (jobSignal.aborted) return;
      await pause.waitIfPaused();
      const cached = await validChunk(index);
      if (cached) {
        // 已在恢复预统计里计入，不再累加——否则续传时进度重复计数超过 100%
        continue;
      }
      const result = await fetchChecked(index, await segmentDecoder(index));
      if (!result || jobSignal.aborted) return;
      await saveChunk(index, result.raw);
      current += 1;
      report(current, total, 'downloading');
    }
  };
  const workers = Array.from({ length: concurrency }, worker);
  try {
    await Promise.all(workers);
  } catch (err) {
    hardStop.abort();
    pause.resume();
    await Promise.allSettled(workers);
    throw err;
  }
  if (jobSignal.aborted) return;

  // 旧版记录可能缓存了 HTTP 成功但已截断的分片。只替换坏片，保留其他下载进度。
  const loadChunk = async (index: number) => {
    const saved = await validChunk(index);
    const decode = await segmentDecoder(index);
    if (saved) {
      try { return await decode(await saved.arrayBuffer()); }
      catch (error) {
        if (!(error instanceof SegmentFetchError)) throw error;
        await cache.delete(new Request(chunkKey(index)));
      }
    }
    report(total, total, 'processing', `正在补下分片 ${index}`);
    const replacement = await fetchChecked(index, decode, true);
    if (!replacement || jobSignal.aborted) return;
    await saveChunk(index, replacement.raw);
    report(total, total, 'processing');
    return replacement.decoded;
  };

  report(total, total, 'processing');
  const output = await prepareDownloadOutput(target, format, parsed.totalDuration);
  for (let i = 1; i <= total; i++) {
    if (jobSignal.aborted) return;
    await pause.waitIfPaused();
    if (jobSignal.aborted) return;
    const data = await loadChunk(i);
    if (!data || jobSignal.aborted) return;
    await output.write(new Uint8Array(data));
  }
  if (jobSignal.aborted) return;
  await output.close();
  report(total, total, 'done');
}

async function runNativeSegments(opts: DownloadJobOptions, parsed: ParsedPlaylist, bridge: NonNullable<DownloadJobOptions['target']['segment']>,
  segmentDecoder: (index: number) => Promise<(data: ArrayBuffer) => Promise<ArrayBuffer>>,
  report: (current: number, total: number, status: DownloadProgress['status'], message?: string) => void,
  signal: AbortSignal, hardStop: AbortController, concurrency: number) {
  const { target, taskId, pause, format } = opts;
  const total = parsed.segments.length;
  const store = async (action: string, name?: string, chunk?: Uint8Array) => {
    try { return await bridge(action, name, chunk); }
    catch (error) { throw new SegmentStoreError(error instanceof Error ? error.message : '分片缓存操作失败'); }
  };
  const existing = new Set(await store('open', taskId) as string[]);
  const old = typeof caches === 'undefined' ? undefined : await caches.open(DL_CACHE_NAME).catch(() => undefined);
  const entries = await Promise.all(parsed.segments.map(async (segment, offset) => {
    const index = offset + 1;
    const encryption = segment.aesConf === undefined ? parsed.aesConf : segment.aesConf;
    const identity = JSON.stringify([segment.url, encryption ?? null, encryption ? parsed.mediaSequence + offset : 0]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
    const name = `${index}-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
    return { index, segment, encryption, name };
  }));
  let current = entries.filter(entry => existing.has(entry.name)).length;
  report(current, total, 'downloading');

  const append = async (name: string, data: Uint8Array) => {
    for (let i = 0; i < data.length; i += 1024 * 1024) {
      signal.throwIfAborted();
      const end = Math.min(i + 1024 * 1024, data.length);
      await store('append', name, i === 0 && end === data.buffer.byteLength && data.byteOffset === 0 ? data : data.slice(i, end));
    }
  };
  const stage = async (entry: typeof entries[number], response: Response) => {
    let read = 0;
    try {
      await store('begin', entry.name);
      if (entry.encryption) {
        const decode = await segmentDecoder(entry.index);
        const bytes = new Uint8Array(await decode(await response.arrayBuffer()));
        read = bytes.byteLength;
        await append(entry.name, bytes);
      } else {
        const reader = response.body?.getReader();
        if (!reader) throw new SegmentFetchError('源站返回空分片', true);
        const buffer = new Uint8Array(1024 * 1024);
        let buffered = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            read += part.value.byteLength;
            for (let offset = 0; offset < part.value.byteLength;) {
              const count = Math.min(buffer.length - buffered, part.value.byteLength - offset);
              buffer.set(part.value.subarray(offset, offset + count), buffered);
              offset += count;
              buffered += count;
              if (buffered === buffer.length) {
                await append(entry.name, buffer);
                buffered = 0;
              }
            }
          }
          if (buffered) await append(entry.name, buffer.slice(0, buffered));
        } finally { await reader.cancel().catch(() => {}); }
      }
      if (!read) throw new SegmentFetchError('源站返回空分片', true);
      signal.throwIfAborted();
      if (await store('commit', entry.name) === false) {
        throw new SegmentFetchError('源站返回的内容不是媒体分片', true);
      }
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      await bridge('discard', entry.name).catch(() => {});
      throw error;
    }
  };
  const retrieve = async (entry: typeof entries[number], fresh: boolean) => {
    await retrySegment(entry.index, signal, async retry => {
      const nativeUrl = (raw: string) => {
        if (/^\/api\/proxy(?:\/|\?url=)/.test(raw)) return raw;
        if (!URL.canParse(raw)) return;
        const target = new URL(raw);
        if (target.origin === 'https://libretv.localhost') {
          return /^\/api\/proxy(?:\/|\?url=)/.test(target.pathname + target.search) ? target.pathname + target.search : undefined;
        }
        if (target.protocol === 'https:' && !target.username && !target.password &&
          !/^(?:[\d.]+$|\[|localhost\.?$)/i.test(target.hostname) && !target.hostname.endsWith('.local')) return target.href;
      };
      const url = nativeUrl(entry.segment.url), conf = entry.encryption;
      const keyUrl = conf?.method === 'AES-128' ? nativeUrl(conf.uri) : undefined;
      if (url && (!conf || keyUrl)) {
        const iv = conf?.iv ? hexToBytes(conf.iv) : ivForSegment(parsed.mediaSequence, entry.index - 1);
        const encryption = keyUrl ? { url: keyUrl, iv: Array.from(iv, value => value.toString(16).padStart(2, '0')).join('') } : undefined;
        const result = await bridge('fetch', entry.name, { url, fresh: retry || fresh, encryption }) as
          { ok: boolean; error?: string; retryable?: boolean } | undefined;
        if (result) {
          if (!result.ok) throw new SegmentFetchError(result.error || '分片下载失败', result.retryable ?? true);
          return;
        }
      }
      await stage(entry, await fetchSegmentResponse(entry.segment.url, signal, retry || fresh));
    });
  };
  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < entries.length && !signal.aborted) {
      await pause.waitIfPaused();
      signal.throwIfAborted();
      const entry = entries[cursor++];
      if (!entry || existing.has(entry.name)) continue;
      const saved = await old?.match(dlChunkKey(taskId, entry.index));
      if (saved?.headers.get('X-YYTV-Segment') === encodeURIComponent(entry.segment.url)) {
        try { await stage(entry, saved); }
        catch (error) {
          if (!(error instanceof SegmentFetchError)) throw error;
          await retrieve(entry, true);
        }
      } else await retrieve(entry, false);
      if (!signal.aborted) report(++current, total, 'downloading');
    }
  });
  try { await Promise.all(workers); }
  catch (error) { hardStop.abort(); pause.resume(); await Promise.allSettled(workers); throw error; }
  if (signal.aborted) return;

  report(total, total, 'processing');
  if (format === 'MP4') await target.startMp4!();
  for (const entry of entries) {
    await pause.waitIfPaused();
    if (signal.aborted) return;
    if (!await store('copy', entry.name)) {
      report(total, total, 'processing', `正在补下分片 ${entry.index}`);
      await retrieve(entry, true);
      if (signal.aborted) return;
      if (!await store('copy', entry.name)) throw new SegmentStoreError('分片缓存校验失败');
    }
  }
  if (signal.aborted) return;
  await target.close();
  report(total, total, 'done');
}
