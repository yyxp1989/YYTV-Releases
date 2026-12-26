import { waitForCoverWork, type CoverTask } from './adult-cover-task';
import { coverDistance, type CoverHash, type CoverSignature } from './adult-cover-signature';

type WireHash = Omit<CoverHash, 'bits'> & { bits: string };
type WireSignature = WireHash & { center?: WireHash | null; regions?: WireHash[] };
type CoverHit = [position: number, distance: number];

const fromWireHash = (hash: WireHash): CoverHash => ({ bits: BigInt('0x' + hash.bits), color: hash.color, aspect: hash.aspect });

const HASH_BYTES = 40;
const APPEND_ROWS = 96;

// The first five bytes route the request in Electron. The body is decoded by the Rust helper.
function packet(action: 1 | 2 | 3, index: number, bodyBytes: number) {
  const view = new DataView(new ArrayBuffer(5 + bodyBytes));
  view.setUint8(0, action);
  view.setUint32(1, index, true);
  return view;
}

function signatureBytes({ center, regions }: CoverSignature) {
  const count = regions?.length ?? 0;
  if (count > 18) throw new Error('封面指纹区域无效');
  return 2 + HASH_BYTES * (1 + Number(!!center) + count);
}

function writeHash(view: DataView, offset: number, hash: CoverHash) {
  view.setBigUint64(offset, hash.bits, true);
  for (let channel = 0; channel < 3; channel++) view.setFloat64(offset + 8 + channel * 8, hash.color[channel], true);
  view.setFloat64(offset + 32, hash.aspect, true);
  return offset + HASH_BYTES;
}

function writeSignature(view: DataView, offset: number, signature: CoverSignature) {
  const { center, regions } = signature;
  view.setUint8(offset++, Number(!!center));
  view.setUint8(offset++, regions?.length ?? 0);
  offset = writeHash(view, offset, signature);
  if (center) offset = writeHash(view, offset, center);
  for (const region of regions ?? []) offset = writeHash(view, offset, region);
  return offset;
}

function appendPacket(index: number, rows: CoverSignature[][]) {
  let bytes = 1;
  for (const row of rows) {
    if (row.length > 2) throw new Error('封面索引行无效');
    bytes++;
    for (const signature of row) bytes += signatureBytes(signature);
  }
  const view = packet(1, index, bytes);
  view.setUint8(5, rows.length);
  let offset = 6;
  for (const row of rows) {
    view.setUint8(offset++, row.length);
    for (const signature of row) offset = writeSignature(view, offset, signature);
  }
  return new Uint8Array(view.buffer);
}

export function hasNativeCoverMatcher() {
  return typeof window !== 'undefined' && typeof window.libreTVDesktop?.coverMatcher === 'function';
}

async function work<T>(command: Uint8Array | { action: string; [key: string]: unknown }, signal: AbortSignal, taskId?: number) {
  signal.throwIfAborted();
  const payload = command instanceof Uint8Array ? command : JSON.stringify(command);
  const response = await waitForCoverWork(window.libreTVDesktop!.coverMatcher!(payload, taskId), signal);
  signal.throwIfAborted();
  return response as T;
}

export async function nativeCoverSignature(pixels: Uint8ClampedArray, aspect: number, signal: AbortSignal) {
  const view = packet(3, 0, 8 + pixels.byteLength);
  view.setFloat64(5, aspect, true);
  const payload = new Uint8Array(view.buffer);
  payload.set(pixels, 13);
  const raw = await work<WireSignature | null>(payload, signal);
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
      for (let start = 0; start < rows.length; start += APPEND_ROWS) {
        signal.throwIfAborted();
        const chunk = rows.slice(start, start + APPEND_ROWS);
        const payload = appendPacket(index, chunk);
        registered = true;
        const count = await work<number>(payload, signal, taskId);
        size += chunk.length;
        if (count !== size) throw new Error('封面索引不完整');
        task.progress();
      }
    },
    match(reference: CoverSignature, signal: AbortSignal) {
      if (!size) return Promise.resolve([]);
      signal.throwIfAborted();
      const view = packet(2, index, signatureBytes(reference));
      writeSignature(view, 5, reference);
      return work<CoverHit[]>(new Uint8Array(view.buffer), signal, taskId);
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
