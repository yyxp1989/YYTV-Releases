import type { FollowAvailability } from './following';
export interface FollowEpisodeMetadata { totalEpisodes?: number; totalSource?: 'douban' | 'imdb' }
export function withEpisodeMetadata(availability: FollowAvailability, metadata?: FollowEpisodeMetadata): FollowAvailability {
  const total = metadata?.totalEpisodes;
  if (!total || total < (availability.latestEpisode || 0)) return availability;
  return { ...availability, totalEpisodes: total, totalSource: metadata.totalSource, completed: availability.state === 'episodes' && (availability.latestEpisode || 0) >= total || undefined };
}
/** IMDb series totals can span several seasons. Only a positively identified single-season title is safe. */
export function imdbSingleSeasonTotal(html: string, id: string, year: string): number | undefined {
  for (const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(match[1]);
      const entries = Array.isArray(data) ? data : data['@graph'] || [data];
      for (const item of entries) {
        if (item['@type'] !== 'TVSeries' || !new RegExp(`/title/${id}(?:/|$)`).test(item.url || item['@id'] || '') || String(item.datePublished || '').slice(0, 4) !== year || Number(item.numberOfSeasons) !== 1) continue;
        const count = Number(item.numberOfEpisodes);
        if (Number.isSafeInteger(count) && count > 0 && count <= 100000) return count;
      }
    } catch { /* A missing or malformed public metadata block does not affect source checks. */ }
  }
}
