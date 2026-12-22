import type { AdultMediaSection } from './adult-catalog';

type Entry = { value: unknown; expires: number; bytes: number };
const CAP = 12 * 1024 * 1024;
const caches = { movie: new Map<string, Entry>(), anime: new Map<string, Entry>() };
const sizes = { movie: 0, anime: 0 };
const controllers = { movie: new AbortController(), anime: new AbortController() };

export const metadataCacheSignal = (section: AdultMediaSection) => controllers[section].signal;
export const metadataCacheBytes = (section: AdultMediaSection) => sizes[section];

export function resetAdultProviderCache(section: AdultMediaSection) {
  controllers[section].abort();
  controllers[section] = new AbortController();
  caches[section].clear();
  sizes[section] = 0;
}

export function getAdultProviderCache<T>(section: AdultMediaSection, key: string): T | undefined {
  const cache = caches[section];
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  if (entry.expires <= Date.now()) {
    sizes[section] -= entry.bytes;
    return;
  }
  cache.set(key, entry);
  return entry.value as T;
}

export function setAdultProviderCache(section: AdultMediaSection, key: string, value: unknown,
  ttl: number, signal: AbortSignal, bytes = Buffer.byteLength(JSON.stringify(value))) {
  if (signal.aborted || bytes > CAP) return;
  const cache = caches[section];
  sizes[section] -= cache.get(key)?.bytes ?? 0;
  cache.delete(key);
  while (sizes[section] + bytes > CAP || cache.size >= 500) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    sizes[section] -= cache.get(oldest)!.bytes;
    cache.delete(oldest);
  }
  cache.set(key, { value, bytes, expires: Date.now() + ttl });
  sizes[section] += bytes;
}
