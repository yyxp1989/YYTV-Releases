import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { DOUBAN_HEADERS } from './recommend-providers';

interface Photo { image?: { large?: { url?: string; width?: number; height?: number } } }
export function chooseBackdrop(photos: Photo[]): string | undefined {
  return photos.map((photo) => photo.image?.large).filter((image) => {
    if (!image?.url || !image.width || !image.height || image.width < 900) return false;
    const ratio = image.width / image.height;
    try { const url = new URL(image.url); return url.protocol === 'https:' && url.hostname.endsWith('.doubanio.com') && ratio >= 1.5 && ratio <= 2.5; }
    catch { return false; }
  }).sort((a, b) => Math.abs(a!.width! / a!.height! - 1.9) - Math.abs(b!.width! / b!.height! - 1.9))[0]?.url;
}

/** Optional stills never block catalog loading; unavailable artwork falls back to the poster. */
export async function recommendationBackdrop(id: string): Promise<{ url?: string }> {
  const key = `recommend-backdrop:${id}`;
  const cached = getCache<{ url?: string }>(key); if (cached) return cached;
  try {
    const res = await fetchUpstream(`https://m.douban.com/rexxar/api/v2/movie/${id}/photos?type=S&count=16`, { headers: DOUBAN_HEADERS, timeoutMs: 6000 });
    if (!res.ok) throw new Error('Artwork unavailable');
    const data = await res.json() as { photos?: Photo[] };
    const result = { url: chooseBackdrop(Array.isArray(data.photos) ? data.photos : []) };
    setCache(key, result, 86400000); return result;
  } catch { const result = {}; setCache(key, result, 300000); return result; }
}
