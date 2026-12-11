import { waitForCoverWork, type CoverTask } from './adult-cover-task';
import { coverDistance, type CoverHash, type CoverSignature } from './adult-cover-signature';

type WireHash = Omit<CoverHash, 'bits'> & { bits: string };
type WireSignature = WireHash & { center?: WireHash | null; regions?: WireHash[] };
type CoverHit = [position: number, distance: number];

const toWireHash = (hash: CoverHash): WireHash => ({ bits: hash.bits.toString(16), color: hash.color, aspect: hash.aspect });
const fromWireHash = (hash: WireHash): CoverHash => ({ bits: BigInt('0x' + hash.bits), color: hash.color, aspect: hash.aspect });
const toWire = (hash: CoverSignature): WireSignature => ({
  ...toWireHash(hash), center: hash.center && toWireHash(hash.center), regions: hash.regions?.map(toWireHash),
});

export function hasNativeCoverMatcher() {
  return typeof window !== 'undefined' && typeof window.libreTVDesktop?.coverMatcher === 'function';
}

async function work<T>(command: Record<string, unknown> & { action: string }, signal: AbortSignal, taskId?: number) {
  signal.throwIfAborted();
  const response = await waitForCoverWork(window.libreTVDesktop!.coverMatcher!(JSON.stringify(command), taskId), signal);
  signal.throwIfAborted();
  return response as T;
}

export async function nativeCoverSignature(pixels: Uint8ClampedArray, aspect: number, signal: AbortSignal) {
  const command = { action: 'hash', aspect, pixels: Array.from(pixels) };
  const raw = await work<WireSignature | null>(command, signal);
  return raw ? {
    ...fromWireHash(raw), center: raw.center ? fromWireHash(raw.center) : undefined, regions: raw.regions?.map(fromWireHash),
  } : undefined;
}

let nextIndex = Math.floor(Math.random() * 0x80000000);

export function openNativeCoverIndex(task: CoverTask) {
  const taskId = task.id;
  if (taskId === undefined || !hasNativeCoverMatcher()) return;
  const index = nextIndex = (nextIndex + 1) >>> 0;
  let size = 0;
  let registered = false;
  let closed = false;
  return {
    async append(rows: CoverSignature[][], signal: AbortSignal) {
      for (let start = 0; start < rows.length; start += 96) {
        const chunk = rows.slice(start, start + 96).map(signatures => signatures.map(toWire));
        registered = true;
        const count = await work<number>({ action: 'append', index, rows: chunk }, signal, taskId);
        size += chunk.length;
        if (count !== size) throw new Error('封面索引不完整');
        task.progress();
      }
    },
    match(reference: CoverSignature, signal: AbortSignal) {
      return size ? work<CoverHit[]>({ action: 'match', index, reference: toWire(reference) }, signal, taskId)
        : Promise.resolve([]);
    },
    async close() {
      if (closed || !registered) return;
      closed = true;
      await work({ action: 'drop', index }, new AbortController().signal, taskId).catch(() => {});
    },
  };
}

export async function prepareCoverIndex(rows: CoverSignature[][], signal: AbortSignal, task: CoverTask) {
  let native = openNativeCoverIndex(task);
  try {
    await native?.append(rows, signal);
  } catch {
    signal.throwIfAborted();
    await native?.close();
    native = undefined;
  }
  return {
    async match(reference: CoverSignature, signal: AbortSignal) {
      signal.throwIfAborted();
      if (native) {
        try {
          return await native.match(reference, signal);
        } catch {
          signal.throwIfAborted();
          await native.close();
          native = undefined;
        }
      }
      const hits: CoverHit[] = [];
      for (const [position, signatures] of rows.entries()) {
        const distance = Math.min(...signatures.map(signature => coverDistance(reference, signature)));
        if (distance <= 8) hits.push([position, distance]);
        if (position > 0 && position % 384 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          task.progress();
          signal.throwIfAborted();
        }
      }
      return hits;
    },
    close: () => native?.close(),
  };
}
