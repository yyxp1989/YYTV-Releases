import { hgPlayback } from './hg-edge';
import { hgPlaybackResult, parseHgReference } from './hg-mapping';
import { checkUpstreamAllowed } from './ssrf';

export class HgPlaybackError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export async function resolveHgPlayback(reference: string, signal: AbortSignal) {
  const parsed = parseHgReference(reference);
  if (!parsed) throw new HgPlaybackError('无效的 hg 剧集引用', 400);
  const origin = await checkUpstreamAllowed(parsed.origin);
  if (!origin.ok) throw new HgPlaybackError(origin.reason, 400);
  const resolved = hgPlaybackResult(await hgPlayback(parsed.origin, parsed.id, parsed.ep, signal));
  if (!resolved) throw new HgPlaybackError('播放接口未返回可用地址', 404);
  const media = await checkUpstreamAllowed(resolved.url);
  if (!media.ok) throw new HgPlaybackError(media.reason, 403);
  return resolved;
}
