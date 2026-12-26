import { mp4Metadata, mp4MetadataOffset } from './mp4-metadata';
import { fetchUpstreamWithMeta } from './fetch-utils';
import { cmsRequestHeaders } from './cms-parser';
import { inferHeightFromBitrate } from './quality';
import { parseMediaPlaylist } from './quality-probe';
import { decryptAes128CbcPrefix, looksLikeMp4 } from './codec-parse';
import { inspectResolution } from './codec-probe';
import { probeNativeMedia } from './native-upstream';
import type { PlaybackProbe } from './types';

const PREFIX_BYTES = 96 * 1024;

interface PlaybackProbeOptions {
  fallbackVariant?: boolean;
  mediaHeaders?: Record<string, string>;
}

interface Variant {
  url: string;
  bandwidth: number;
  height?: number;
}

function playlistVariants(text: string, base: string): Variant[] {
  const variants = new Map<string, Variant>();
  let pending: Omit<Variant, 'url'> | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const bandwidth = Number(line.match(/(?:[:,])BANDWIDTH=(\d+)/)?.[1] ?? 0);
      const size = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      pending = { bandwidth, height: size ? Math.min(Number(size[1]), Number(size[2])) : inferHeightFromBitrate(bandwidth) };
    } else if (pending && line && !line.startsWith('#')) {
      if (URL.canParse(line, base)) {
        const url = new URL(line, base).href;
        const previous = variants.get(url);
        if (!previous || previous.bandwidth < pending.bandwidth) variants.set(url, { url, ...pending });
      }
      pending = undefined;
    }
  }
  return [...variants.values()].sort((a, b) => b.bandwidth - a.bandwidth);
}

async function prefix(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) throw new Error('空响应');
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (length < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, limit - length);
      parts.push(part); length += part.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

/** 与实际本地代理使用同一 UA，每一跳校验公网地址。 */
export async function probePlayback(url: string, signal?: AbortSignal, requireDuration = false, options: PlaybackProbeOptions = {}): Promise<PlaybackProbe> {
  const started = Date.now();
  const deadline = AbortSignal.timeout(6500);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const origin = new URL(url).origin;
    const mediaHeaders = new Headers(options.mediaHeaders);
    if (![...mediaHeaders].length) {
      const native = await probeNativeMedia({ url, duration: requireDuration, fallback: options.fallbackVariant }, combined);
      if (native) return native;
    }
    // 私有 CDN 头只跟随所属媒体源站，清单引用和跳转不能把它传给其他站点。
    const headersForUrl = [...mediaHeaders].length ? (target: string, headers: Headers) => {
      if (new URL(target).origin === origin) for (const [key, value] of mediaHeaders) {
        if (!headers.has(key) && !/^(?:host|cookie|origin|referer|range|connection|transfer-encoding|content-length|proxy-|sec-)/i.test(key)) headers.set(key, value);
      }
      return headers;
    } : undefined;
    let mayTryFallback = options.fallbackVariant === true;
    const inspect = async (current: string, depth: number, variant?: Variant, attemptSignal = combined): Promise<PlaybackProbe> => {
      attemptSignal.throwIfAborted();
      if (depth >= 5) throw new Error('播放列表嵌套过深');
      const fetchMedia = (target: string, range?: string) => fetchUpstreamWithMeta(target, {
        signal: attemptSignal, timeoutMs: 6000, headersForUrl,
        headers: { 'User-Agent': cmsRequestHeaders()['User-Agent'], Accept: '*/*', ...(range && { Range: range }) },
      });
      const request = async (target: string, bytes?: number) => {
        const result = await fetchMedia(target, bytes ? `bytes=0-${bytes - 1}` : undefined);
        if (!result.res.ok) { await result.res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${result.res.status}`); }
        return result;
      };
      let height = variant?.height;
      let bandwidth = variant?.bandwidth || undefined;
      const response = await request(current);
      const raw = await prefix(response.res, 256 * 1024);
      if (looksLikeMp4(raw)) {
        let metadata = mp4Metadata(raw);
        if (requireDuration && !metadata.duration) {
          // Non-fast-start MP4 keeps moov at the end. A bounded suffix range is enough for usual episode files.
          const offset = mp4MetadataOffset(raw), limit = offset ? 262144 : 1048576;
          const tail = await fetchMedia(response.finalUrl, offset ? `bytes=${offset}-${offset + limit - 1}` : 'bytes=-1048576');
          if (tail.res.status === 206) metadata = { ...metadata, ...mp4Metadata(await prefix(tail.res, limit)) };
          else await tail.res.body?.cancel();
        }
        const resolution = metadata.height ? undefined : await inspectResolution(raw, 'mp4', attemptSignal);
        return { playable: true, height: metadata.height || resolution?.height, duration: metadata.duration, latencyMs: Date.now() - started, kbps: raw.length * 8 / Math.max(1, Date.now() - started) };
      }
      const text = new TextDecoder().decode(raw).replace(/^\uFEFF/, '').trim();
      if (!text.startsWith('#EXTM3U')) throw new Error('播放地址未返回有效 HLS 视频');
      if (text.includes('#EXT-X-STREAM-INF')) {
        const [primary, fallback] = playlistVariants(text, response.finalUrl);
        if (!primary) throw new Error('没有可播放的清晰度档位');
        if (!fallback || !mayTryFallback) return inspect(primary.url, depth + 1, primary, attemptSignal);
        // 整个探测最多追加一个档位，给备用档位留出请求时间。
        mayTryFallback = false;
        const primarySignal = AbortSignal.any([attemptSignal, AbortSignal.timeout(2800)]);
        try { return await inspect(primary.url, depth + 1, primary, primarySignal); }
        catch (error) {
          attemptSignal.throwIfAborted();
          if (error instanceof Error && error.message === 'HTTP 429') throw error;
          return inspect(fallback.url, depth + 1, fallback, attemptSignal);
        }
      }
      const media = parseMediaPlaylist(text);
      if (!media.firstSegment) throw new Error('播放列表没有视频分片');
      const duration = text.includes('#EXT-X-ENDLIST')
        ? [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
      const firstDuration = Number(text.match(/#EXTINF:([\d.]+)/)?.[1] || 0);
      let key: Uint8Array | undefined;
      if (media.keyMethod && media.keyMethod !== 'NONE') {
        if (media.keyMethod !== 'AES-128' || !media.keyUri) throw new Error('不支持的加密视频');
        key = await prefix((await request(new URL(media.keyUri, response.finalUrl).href, 16)).res, 16);
        if (key.length !== 16) throw new Error('视频密钥无效');
      }
      if (media.initUri) {
        const init = await prefix((await request(new URL(media.initUri, response.finalUrl).href, 65536)).res, 65536);
        height = (await inspectResolution(init, 'mp4', attemptSignal))?.height ?? height;
      }
      const segmentStarted = Date.now();
      const segment = await request(new URL(media.firstSegment, response.finalUrl).href, PREFIX_BYTES);
      let bytes = await prefix(segment.res, PREFIX_BYTES);
      const elapsed = Math.max(1, Date.now() - segmentStarted);
      const fullLength = Number(segment.res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] || (segment.res.status === 200 ? segment.res.headers.get('content-length') : 0));
      bandwidth ??= firstDuration > 0 && fullLength > 0 ? fullLength * 8 / firstDuration : undefined;
      if (bytes.length < 188 || /text\/html/i.test(segment.res.headers.get('content-type') || '')) throw new Error('视频分片无效');
      if (key) {
        const iv = media.keyIv ?? new Uint8Array(16);
        if (!media.keyIv) new DataView(iv.buffer).setUint32(12, media.mediaSequence);
        bytes = decryptAes128CbcPrefix(bytes, key, iv);
      }
      const ts = bytes.indexOf(0x47);
      if (!looksLikeMp4(bytes) && !(ts >= 0 && bytes[ts + 188] === 0x47) && !(bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0)) throw new Error('分片不是可识别的视频数据');
      height = (await inspectResolution(bytes, looksLikeMp4(bytes) ? 'mp4' : 'ts', attemptSignal))?.height ?? height;
      return { playable: true, height, latencyMs: Date.now() - started, kbps: bytes.length * 8 / elapsed, bandwidth, duration };
    };
    return await inspect(url, 0);
  } catch (error) {
    const reason = combined.aborted ? combined.reason : error;
    return { playable: false, latencyMs: Date.now() - started,
      error: reason instanceof Error && reason.name === 'TimeoutError' ? '媒体请求超时' : reason instanceof Error ? reason.message : '探测失败' };
  }
}
