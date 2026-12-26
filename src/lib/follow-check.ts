import { availabilityFromDetail, bestAvailability, followMatches, followNames, hasFollowUpdate, inferFollowKind, waitingAvailability, type FollowEntry, type FollowAvailability } from './following';
import { sourcesForKind } from './source-policy';
import { catalogYear } from './catalog';
import { withEpisodeMetadata, type FollowEpisodeMetadata } from './follow-episodes';
import type { SearchResponse, SearchResultItem, SourceConfig, VideoDetail } from './types';

type CheckDependencies = { search: (title: string, sources: SourceConfig[], signal?: AbortSignal) => Promise<SearchResponse>; detail: (candidate: SearchResultItem, source: SourceConfig, signal?: AbortSignal) => Promise<VideoDetail>; episodes?: (entry: FollowEntry, signal?: AbortSignal) => Promise<FollowEpisodeMetadata> };
export async function inspectFollow(entry: FollowEntry, sources: SourceConfig[], dependencies: CheckDependencies, signal?: AbortSignal): Promise<Pick<FollowEntry, 'availability' | 'newUpdate' | 'checkedAt' | 'checkError'>> {
  sources = sourcesForKind(sources, entry.kind);
  if (!sources.length) throw new Error('没有已启用的点播源');
  const metadataTask = dependencies.episodes?.(entry, signal).catch(() => undefined);
  const candidates: SearchResultItem[] = [];
  let incomplete = false;
  for (const title of followNames(entry)) {
    signal?.throwIfAborted();
    try {
      const response = await dependencies.search(title, sources, signal);
      incomplete ||= response.failures.length > 0;
      candidates.push(...response.list.filter(item => followMatches(entry, { title: item.name, year: item.year })));
      if (candidates.length) break;
    } catch { signal?.throwIfAborted(); incomplete = true; }
  }
  // The original title can still return a stale mirror while the confirmed alias has new episodes.
  const ref = entry.availability.reference;
  if (entry.kind === 'anime' && ref && ref.name !== entry.title &&
      sources.some(source => source.key === ref.sourceKey && (!ref.sourceUrl || ref.sourceUrl === source.url)) &&
      followMatches(entry, { title: ref.name, year: ref.year })) candidates.unshift(ref);
  const metadata = await metadataTask;
  signal?.throwIfAborted();
  const seen = new Set<string>();
  const matches = candidates.filter((item) => { const key = `${item.sourceKey}:${item.vodId}`; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 60);
  const found: FollowAvailability[] = [], errors: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(2, matches.length) }, async () => {
    while (next < matches.length && !signal?.aborted) {
      const candidate = matches[next++], source = sources.find((item) => item.key === candidate.sourceKey);
      if (!source) continue;
      try {
        const detail = await dependencies.detail(candidate, source, signal);
        const year = catalogYear(detail.videoInfo.year || candidate.year);
        const knownSource = entry.availability.reference?.sourceKey === candidate.sourceKey && entry.availability.reference?.vodId === candidate.vodId;
        if (!followMatches(entry, { title: detail.videoInfo.title || candidate.name, year }) || (entry.year && !year && !knownSource)) continue;
        found.push(availabilityFromDetail(detail, candidate, entry.kind === 'unknown' || !entry.kind ? inferFollowKind(detail.videoInfo.typeName || candidate.typeName) : entry.kind));
      } catch (error) { errors.push(error instanceof Error ? error.message : '详情暂不可用'); }
    }
  }));
  signal?.throwIfAborted();
  const partial = incomplete || errors.length > 0;
  if (!found.length && partial) throw new Error('部分点播源暂不可用，已保留上次更新结果');
  const current = withEpisodeMetadata(bestAvailability(found), metadata);
  const availability = bestAvailability([current, entry.availability || waitingAvailability()]);
  return { availability, newUpdate: entry.newUpdate || hasFollowUpdate(entry.availability, current), checkedAt: Date.now(), checkError: partial ? '部分来源未能检查，已保留可确认的更新' : !found.length && availability.state !== 'waiting' ? '本次暂未找到资源，已保留上次结果' : undefined };
}
