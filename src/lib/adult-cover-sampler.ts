import type { sampleCover } from './adult-cover-sampling';

type Sample = Awaited<ReturnType<typeof sampleCover>>;
type Settle = (sample?: Sample) => void;

let sampler: Worker | undefined;
let nextId = 0;
const inFlight = new Map<number, Settle>();

export function sampleCoverInWorker(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!sampler) {
    const worker = new Worker(new URL('./adult-cover-sampling.worker.ts', import.meta.url));
    sampler = worker;
    worker.onmessage = ({ data }: MessageEvent<{ id: number; sample?: Sample }>) => inFlight.get(data.id)?.(data.sample);
    worker.onerror = () => {
      if (sampler !== worker) return;
      sampler = undefined;
      worker.terminate();
      for (const settle of inFlight.values()) settle();
    };
  }
  const worker = sampler;
  const id = ++nextId;
  return new Promise<Sample>((resolve, reject) => {
    const abort = () => settle();
    const settle: Settle = sample => {
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
      inFlight.delete(id);
      if (sample) resolve(sample);
      else reject(signal.reason ?? new Error('封面采样失败'));
    };
    const timer = setTimeout(settle, 5000);
    inFlight.set(id, settle);
    signal.addEventListener('abort', abort, { once: true });
    try { worker.postMessage({ id, blob }); }
    catch { settle(); }
  });
}
