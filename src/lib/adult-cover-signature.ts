export const COVER_SAMPLE_WIDTH = 9;
export const COVER_SAMPLE_HEIGHT = 8;

export type CoverHash = { bits: bigint; color: number[]; aspect: number };
export type CoverSignature = CoverHash & { center?: CoverHash; regions?: CoverHash[] };

export function coverSignature(rgba: Uint8ClampedArray, aspect: number): CoverSignature | undefined {
  if (rgba.length !== COVER_SAMPLE_WIDTH * COVER_SAMPLE_HEIGHT * 4 || !(aspect > 0)) return;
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
  for (let row = 0; row < COVER_SAMPLE_HEIGHT; row++) {
    for (let column = 0; column < COVER_SAMPLE_WIDTH - 1; column++) {
      const index = row * COVER_SAMPLE_WIDTH + column;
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

