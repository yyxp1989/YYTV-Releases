import { guardRequest, jsonError } from '@/lib/api-guard';
import { getCache, setCache } from '@/lib/fetch-utils';
import { hgCall } from '@/lib/hg-edge';
import { hgTagGroups } from '@/lib/hg-metadata';
import { isHgSource } from '@/lib/hg-source';
import { sourceSupportsKind } from '@/lib/source-policy';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { HgTagGroup, SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const denied = guardRequest(req);
  if (denied) return denied;
  const input: unknown = await req.json().catch(() => null);
  if (!Array.isArray(input)) return jsonError('无效的点播源列表', 400);
  const sources = (input as SourceConfig[]).filter(isHgSource).filter(source => sourceSupportsKind(source, 'adult')).slice(0, 12);
  const origins = [...new Set(sources.map(source => source.hg.origin))];
  const responses = await Promise.allSettled(origins.map(async origin => {
    const cacheKey = `hg:tag-groups:${origin}`;
    const cached = getCache<HgTagGroup[]>(cacheKey);
    if (cached) return cached;
    const verdict = await checkUpstreamAllowed(origin);
    if (!verdict.ok) throw new Error('点播源地址不可用');
    const groups = hgTagGroups(await hgCall(origin, { scope: 'public', method: 'GET', path: '/api/tags', signal: req.signal }));
    if (groups.length) setCache(cacheKey, groups, 10 * 60_000);
    return groups;
  }));
  if (responses.length && responses.every(response => response.status === 'rejected')) {
    return jsonError('短剧标签暂时无法加载', 502);
  }
  const groups = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const response of responses) {
    if (response.status !== 'fulfilled') continue;
    for (const { name, tags } of response.value) {
      const group = groups.get(name) ?? new Set<string>();
      for (const tag of tags) {
        if (seen.has(tag)) continue;
        seen.add(tag);
        group.add(tag);
      }
      if (group.size) groups.set(name, group);
    }
  }
  return Response.json([...groups].map(([name, tags]) => ({ name, tags: [...tags] })));
}
