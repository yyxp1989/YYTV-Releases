import { mp4Metadata, mp4MetadataOffset } from './mp4-metadata';
import { fetchUpstreamWithMeta } from './fetch-utils';
import { cmsRequestHeaders } from './cms-parser';
import { parseBestHeight, parseMediaPlaylist } from './quality-probe';
import { decryptAes128CbcPrefix, looksLikeMp4, parseMp4VideoResolution, parseTsVideoResolution } from './codec-parse';
import type { PlaybackProbe } from './types';

const PREFIX_BYTES = 96 * 1024;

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

/** 与实际本地代理使用同一 UA、不伪造资源站 Referer；每一跳校验公网地址。 */
export async function probePlayback(url: string, signal?: AbortSignal, requireDuration = false): Promise<PlaybackProbe> {
  const started = Date.now();
  const deadline = AbortSignal.timeout(6500);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const request = async (target: string, bytes?: number) => {
    const result = await fetchUpstreamWithMeta(target, {
      signal: combined, timeoutMs: 6000,
      headers: { 'User-Agent': cmsRequestHeaders()['User-Agent'], Accept: '*/*', ...(bytes ? { Range: `bytes=0-${bytes - 1}` } : {}) },
    });
    if (!result.res.ok) { await result.res.body?.cancel(); throw new Error(`HTTP ${result.res.status}`); }
    return result;
  };
  try {
    let current = url;
    let height: number | undefined;
    let bandwidth: number | undefined;
    for (let depth = 0; depth < 5; depth++) {
      const response = await request(current);
      const raw = await prefix(response.res, 256 * 1024);
      if (looksLikeMp4(raw)) {
        let metadata = mp4Metadata(raw);
        if (requireDuration && !metadata.duration) {
          // Non-fast-start MP4 keeps moov at the end. A bounded suffix range is enough for usual episode files.
          const offset = mp4MetadataOffset(raw), limit = offset ? 262144 : 1048576;
          const tail = await fetchUpstreamWithMeta(response.finalUrl, { signal: combined, timeoutMs: 6000, headers: { 'User-Agent': cmsRequestHeaders()['User-Agent'], Accept: '*/*', Range: offset ? `bytes=${offset}-${offset + limit - 1}` : 'bytes=-1048576' } });
          if (tail.res.status === 206) metadata = { ...metadata, ...mp4Metadata(await prefix(tail.res, limit)) };
          else await tail.res.body?.cancel();
        }
        const resolution = parseMp4VideoResolution(raw);
        return { playable: true, height: metadata.height || resolution?.height, duration: metadata.duration, latencyMs: Date.now() - started, kbps: raw.length * 8 / Math.max(1, Date.now() - started) };
      }
      const text = new TextDecoder().decode(raw).replace(/^\uFEFF/, '').trim();
      if (!text.startsWith('#EXTM3U')) throw new Error('播放地址未返回有效 HLS 视频');
      height = parseBestHeight(text) ?? height;
      if (text.includes('#EXT-X-STREAM-INF')) {
        const variants: { url: string; bandwidth: number }[] = [];
        let pending = 0;
        for (const line of text.split(/\r?\n/).map((line) => line.trim())) {
          if (line.startsWith('#EXT-X-STREAM-INF')) pending = Number(line.match(/BANDWIDTH=(\d+)/)?.[1] || 1);
          else if (pending && line && !line.startsWith('#')) { variants.push({ url: new URL(line, response.finalUrl).href, bandwidth: pending }); pending = 0; }
        }
        const variant = variants.sort((a, b) => b.bandwidth - a.bandwidth)[0];
        if (!variant) throw new Error('没有可播放的清晰度档位');
        current = variant.url; bandwidth = variant.bandwidth;
        continue;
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
        height = parseMp4VideoResolution(init)?.height ?? height;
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
      height = (looksLikeMp4(bytes) ? parseMp4VideoResolution(bytes)?.height : parseTsVideoResolution(bytes)?.height) ?? height;
      return { playable: true, height, latencyMs: Date.now() - started, kbps: bytes.length * 8 / elapsed, bandwidth, duration };
    }
    throw new Error('播放列表嵌套过深');
  } catch (error) {
    return { playable: false, latencyMs: Date.now() - started, error: error instanceof Error ? error.message : '探测失败' };
  }
}
