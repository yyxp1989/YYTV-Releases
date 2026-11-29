import { Buffer } from 'node:buffer';

export const RECOMMENDATION_CACHE_BYTES = { books: 80 * 1024 * 1024, actors: 10 * 1024 * 1024, ratings: 10 * 1024 * 1024 };
export const CACHE_MAINTENANCE_MS = 4 * 60 * 60 * 1000;

/** Bound serialized UTF-8 bytes as well as entry count. Never handles user DBs. */
export function boundedCacheJSON<T>(cache: Map<string, T>, options: { maxBytes: number; maxEntries: number; retain: (entry: T) => boolean; time: (entry: T) => number }): string {
  const rows: { key: string; bytes: number; at: number }[] = [];
  let bytes = 2;
  for (const [key, entry] of cache) {
    if (!entry || !options.retain(entry)) { cache.delete(key); continue; }
    const json = JSON.stringify(entry);
    if (json === undefined) { cache.delete(key); continue; }
    const size = Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(json) + 2;
    rows.push({ key, bytes: size, at: options.time(entry) }); bytes += size;
  }
  rows.sort((a, b) => a.at - b.at);
  let count = rows.length;
  for (const row of rows) {
    if (count <= options.maxEntries && bytes - (count ? 1 : 0) <= options.maxBytes) break;
    cache.delete(row.key); bytes -= row.bytes; count--;
  }
  return JSON.stringify(Object.fromEntries(cache));
}
