import { guardRequest, jsonError } from '@/lib/api-guard';
import { getCache, setCache } from '@/lib/fetch-utils';
import { hgCall } from '@/lib/hg-edge';
import { hgRankItems } from '@/lib/hg-mapping';
import { isHgRankingKind } from '@/lib/hg-rankings';
import { hgSourceHasRankings, isHgSource } from '@/lib/hg-source';
import { sourceSupportsKind } from '@/lib/source-policy';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';
const CACHE_MS = 5 * 60_000;

export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null) as { source?: SourceConfig; kind?: unknown } | null;
  const source = body?.source;
  const kind = body?.kind;
  if (!isHgRankingKind(kind) || !isHgSource(source) || typeof source.key !== 'string' || typeof source.url !== 'string' ||
      typeof source.name !== 'string' || !sourceSupportsKind(source, 'adult') || !hgSourceHasRankings(source.hg)) {
    return jsonError('无效的榜单或点播源', 400);
  }

  const origin = source.hg.origin;
  const cacheKey = `hg:ranks:${origin}:${kind}`;
  try {
    let items = getCache<unknown[]>(cacheKey);
    if (!items) {
      const verdict = await checkUpstreamAllowed(origin);
      if (!verdict.ok) return jsonError('点播源地址不可用', 400);
      const signal = AbortSignal.any([req.signal, AbortSignal.timeout(10_000)]);
      const data = await hgCall(origin, { scope: 'public', method: 'GET', path: `/api/ranks/${kind}`, signal }) as { items?: unknown } | null;
      if (!Array.isArray(data?.items)) return jsonError('片源返回的榜单格式有误', 502);
      items = data.items.slice(0, 100);
      setCache(cacheKey, items, CACHE_MS);
    }
    return Response.json(hgRankItems(items, source));
  } catch {
    return jsonError('榜单暂时无法加载，请稍后重试', 502);
  }
}
