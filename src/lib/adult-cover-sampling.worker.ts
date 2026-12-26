import { COVER_SAMPLE_HEIGHT, COVER_SAMPLE_WIDTH } from './adult-cover-signature';
import { sampleCover } from './adult-cover-sampling';

self.onmessage = async ({ data }: MessageEvent<{ id: number; blob: Blob }>) => {
  try {
    // A separate canvas per image keeps parallel decodes independent.
    const context = new OffscreenCanvas(COVER_SAMPLE_WIDTH, COVER_SAMPLE_HEIGHT).getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    const sample = await sampleCover(data.blob, context);
    self.postMessage({ id: data.id, sample }, { transfer: [sample.pixels.buffer] });
  } catch {
    self.postMessage({ id: data.id });
  }
};
