import { ADULT_METADATA_COVER_PREFIX } from './artwork-url';
import { adultMetadataCover } from './adult-metadata';
import type { AdultMediaSection } from './adult-catalog';
import type { SearchResultItem } from './types';
import Dexie, { type EntityTable } from 'dexie';
import { hasNativeCoverMatcher, nativeCoverSignature } from './adult-cover-native';
import { sampleCover } from './adult-cover-sampling';
import { sampleCoverInWorker } from './adult-cover-sampler';

import { COVER_SAMPLE_WIDTH as WIDTH, COVER_SAMPLE_HEIGHT as HEIGHT, coverSignature, type CoverSignature } from './adult-cover-signature';
export { coverDistance, coverSignature, type CoverSignature } from './adult-cover-signature';

export type AdultCoverCandidate = { item: SearchResultItem; similar?: true; distance?: number };

function fallbackCoverSignature(pixels: Uint8ClampedArray, aspect: number) {
  const stride = WIDTH * HEIGHT * 4;
  const whole = coverSignature(pixels.subarray(0, stride), aspect);
  if (!whole) return;
  const center = coverSignature(pixels.subarray(stride, 2 * stride), aspect);
  const regions = [];
  for (let start = 2 * stride; start < pixels.length; start += stride) {
    const region = coverSignature(pixels.subarray(start, start + stride), aspect);
    if (region) regions.push(region);
  }
  return { ...whole, center, regions };
}

async function sampledCover(blob: Blob, signal: AbortSignal, desktop: boolean) {
  if (desktop) {
    try { return await sampleCoverInWorker(blob, signal); }
    catch { signal.throwIfAborted(); }
  }
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  if (context) return sampleCover(blob, context);
}

type CachedSignature = { url: string; signature?: CoverSignature; expiresAt: number };
const COVER_INDEX_SIZE = 5_000;
const COVER_INDEX_TTL = 7 * 86_400_000;
const COVER_FAILURE_TTL = 5 * 60_000;
const coverIndex = new Dexie('yytv-h-cover-index') as Dexie & { records: EntityTable<CachedSignature, 'url'> };
coverIndex.version(1).stores({ records: 'url,expiresAt' });
const signatures = new Map<string, CachedSignature>();

export async function pruneAdultCoverIndex() {
  try {
    await coverIndex.transaction('rw', coverIndex.records, async () => {
      await coverIndex.records.where('expiresAt').belowOrEqual(Date.now()).delete();
      const overflow = await coverIndex.records.count() - COVER_INDEX_SIZE;
      if (overflow > 0) await coverIndex.records.orderBy('expiresAt').limit(overflow).delete();
    });
  } catch { /* Browsers may deny local storage. Search can continue with the in-memory cache. */ }
}

async function storeSignature(entry: CachedSignature, persist: boolean) {
  if (signatures.size >= 256) {
    const oldest = signatures.keys().next().value;
    if (oldest) signatures.delete(oldest);
  }
  signatures.set(entry.url, entry);
  if (persist) await coverIndex.records.put(entry).catch(() => {});
}

export async function readAdultCoverSignature(section: AdultMediaSection, cover: string | undefined, signal: AbortSignal,
  retryUnavailable = false, sourceCover: boolean | 'rank' = false) {
  const route = !cover ? undefined : cover.startsWith(ADULT_METADATA_COVER_PREFIX) ? cover
    : /^https?:\/\//i.test(cover) ? adultMetadataCover(section, cover) : undefined;
  if (!route) return;
  const local = sourceCover && !!window.libreTVDesktop;
  const url = local ? route + '&local=source' : route;
  const persist = !local || sourceCover === 'rank';
  const key = 'v2:' + url;
  signal.throwIfAborted();
  const entry = signatures.get(key) ?? (persist ? await coverIndex.records.get(key).catch(() => undefined) : undefined);
  signal.throwIfAborted();
  if (entry && entry.expiresAt > Date.now() && (entry.signature || !retryUnavailable)) return entry.signature;
  let signature: CoverSignature | undefined;
  try {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(sourceCover ? 9500 : 5000)]) });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
      await response.body?.cancel();
    } else {
      const desktop = hasNativeCoverMatcher();
      const sample = await sampledCover(await response.blob(), signal, desktop);
      signal.throwIfAborted();
      if (sample) {
        const { pixels, aspect } = sample;
        signature = desktop
          ? await nativeCoverSignature(pixels, aspect, signal).catch(() => {
            signal.throwIfAborted();
            return fallbackCoverSignature(pixels, aspect);
          })
          : fallbackCoverSignature(pixels, aspect);
      }
    }
  } catch {
    signal.throwIfAborted();
  }
  // Native source signatures are already persisted by page in the source index.
  await storeSignature({ url: key, signature, expiresAt: Date.now() + (signature ? COVER_INDEX_TTL : COVER_FAILURE_TTL) }, persist);
  return signature;
}

