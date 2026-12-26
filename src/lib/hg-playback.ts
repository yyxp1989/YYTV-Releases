import { hgPlayback } from './hg-edge';
import { hgPlaybackResult, type HgPlaybackResult } from './hg-mapping';
import { parseHgReference } from './hg-episode-reference';
import { checkUpstreamAllowed } from './ssrf';
import { setCache, takeCache } from './fetch-utils';

const probeKey = (reference: string) => `hg-playback-probe:${reference}`;

export function rememberProbedHgPlayback(reference: string, result: HgPlaybackResult) {
  const auth = new URL(result.url).searchParams.get('auth_key');
  const expiresAt = auth?.match(/^(\d{10})-/)?.[1];
  const ttl = expiresAt ? Math.min(15_000, Number(expiresAt) * 1000 - Date.now()) : 15_000;
  if (ttl > 0) setCache(probeKey(reference), result, ttl);
}

export class HgPlaybackError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export async function resolveHgPlayback(reference: string, signal: AbortSignal, mode: 'probe' | 'start' | 'refresh' = 'probe') {
  const parsed = parseHgReference(reference);
  if (!parsed) throw new HgPlaybackError('无效的 hg 剧集引用', 400);
  signal.throwIfAborted();
  if (mode !== 'probe') {
    const probed = takeCache<HgPlaybackResult>(probeKey(reference));
    if (mode === 'start' && probed) return probed;
  }
  const origin = await checkUpstreamAllowed(parsed.origin);
  if (!origin.ok) throw new HgPlaybackError(origin.reason, 400);
  const resolved = hgPlaybackResult(await hgPlayback(parsed.origin, parsed.id, parsed.ep, signal));
  if (!resolved) throw new HgPlaybackError('播放接口未返回可用地址', 404);
  const media = await checkUpstreamAllowed(resolved.url);
  if (!media.ok) throw new HgPlaybackError(media.reason, 403);
  return resolved;
}
