import { ADULT_METADATA_COVER_PREFIX } from './artwork-url';
import { adultMetadataCover } from './adult-metadata';
import type { AdultMediaSection } from './adult-catalog';
import type { SearchResultItem } from './types';
import Dexie, { type EntityTable } from 'dexie';

const WIDTH = 9;
const HEIGHT = 8;

type CoverHash = { bits: bigint; color: number[]; aspect: number };
export type CoverSignature = CoverHash & { center?: CoverHash; regions?: CoverHash[] };
export type AdultCoverCandidate = { item: SearchResultItem; similar?: true; distance?: number };

export function coverSignature(rgba: Uint8ClampedArray, aspect: number): CoverSignature | undefined {
  if (rgba.length !== WIDTH * HEIGHT * 4 || !(aspect > 0)) return;
  const luminance = [];
  const color = [0, 0, 0];
  for (let index = 0; index < rgba.length; index += 4) {
    const [red, green, blue] = [rgba[index], rgba[index + 1], rgba[index + 2]];
    color[0] += red;
    color[1] += green;
    color[2] += blue;
    luminance.push((red * 3 + green * 6 + blue) / 10);
  }
  if (Math.max(...luminance) - Math.min(...luminance) < 28) return;
  let bits = 0n;
  for (let row = 0; row < HEIGHT; row++) {
    for (let column = 0; column < WIDTH - 1; column++) {
      const index = row * WIDTH + column;
      bits = (bits << 1n) | (luminance[index] > luminance[index + 1] ? 1n : 0n);
    }
  }
  return { bits, color: color.map(value => value / luminance.length), aspect };
}

function hashDistance(a: CoverHash, b: CoverHash, aspectTolerance: number, colorTolerance: number) {
  if (Math.abs(Math.log(a.aspect / b.aspect)) > aspectTolerance ||
      a.color.some((value, index) => Math.abs(value - b.color[index]) > colorTolerance)) return Infinity;
  let bits = a.bits ^ b.bits;
  let distance = 0;
  while (bits) {
    bits &= bits - 1n;
    distance++;
  }
  return distance;
}

export function coverDistance(a: CoverSignature, b: CoverSignature) {
  const full = hashDistance(a, b, 0.42, 48);
  const center = a.center && b.center ? hashDistance(a.center, b.center, 0.72, 32) : Infinity;
  // The middle can match after a light crop or caption overlay. Require a stronger visual match there.
  const whole = Math.min(full, center + 4);
  if (whole <= 8) return whole;
  let regional = Infinity;
  for (const region of a.regions ?? []) regional = Math.min(regional, hashDistance(region, b, 0.25, 27));
  for (const region of b.regions ?? []) regional = Math.min(regional, hashDistance(a, region, 0.25, 27));
  return Math.min(whole, regional + 4);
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
      const image = await createImageBitmap(await response.blob(), { resizeWidth: 144, resizeQuality: 'medium' });
      try {
        signal.throwIfAborted();
        const canvas = document.createElement('canvas');
        canvas.width = WIDTH;
        canvas.height = HEIGHT;
        const context = canvas.getContext('2d');
        if (context) {
          const aspect = image.width / image.height;
          const region = (x: number, y: number, size: number) => {
            context.clearRect(0, 0, WIDTH, HEIGHT);
            context.drawImage(image, image.width * x, image.height * y,
              image.width * size, image.height * size, 0, 0, WIDTH, HEIGHT);
            return coverSignature(context.getImageData(0, 0, WIDTH, HEIGHT).data, aspect);
          };
          signature = region(0, 0, 1);
          if (signature) {
            signature.center = region(0.12, 0.12, 0.76);
            // Compare full images against common crop windows in both directions.
            signature.regions = [];
            for (const size of [0.8, 0.88]) {
              for (const x of [0, (1 - size) / 2, 1 - size]) {
                for (const y of [0, (1 - size) / 2, 1 - size]) {
                  const cropped = region(x, y, size);
                  if (cropped) signature.regions.push(cropped);
                }
              }
            }
          }
        }
      } finally {
        image.close();
      }
    }
  } catch {
    signal.throwIfAborted();
  }
  // Native source signatures are already persisted by page in the source index.
  await storeSignature({ url: key, signature, expiresAt: Date.now() + (signature ? COVER_INDEX_TTL : COVER_FAILURE_TTL) }, persist);
  return signature;
}

