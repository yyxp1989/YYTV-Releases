import { COVER_SAMPLE_HEIGHT as HEIGHT, COVER_SAMPLE_WIDTH as WIDTH } from './adult-cover-signature';

type SamplingContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export async function sampleCover(blob: Blob, context: SamplingContext) {
  const image = await createImageBitmap(blob, { resizeWidth: 144, resizeQuality: 'medium' });
  try {
    const stride = WIDTH * HEIGHT * 4;
    const pixels = new Uint8ClampedArray(stride * 20);
    let offset = 0;
    const sample = (x: number, y: number, size: number) => {
      context.clearRect(0, 0, WIDTH, HEIGHT);
      context.drawImage(image, image.width * x, image.height * y, image.width * size, image.height * size, 0, 0, WIDTH, HEIGHT);
      pixels.set(context.getImageData(0, 0, WIDTH, HEIGHT).data, offset);
      offset += stride;
    };
    sample(0, 0, 1);
    sample(0.12, 0.12, 0.76);
    for (const size of [0.8, 0.88]) {
      for (const x of [0, (1 - size) / 2, 1 - size]) {
        for (const y of [0, (1 - size) / 2, 1 - size]) sample(x, y, size);
      }
    }
    return { pixels, aspect: image.width / image.height };
  } finally {
    image.close();
  }
}
