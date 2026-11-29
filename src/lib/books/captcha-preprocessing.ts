import sharp from 'sharp';
/** A small fixed variant set, independent of expected answers or source names. */
export async function captchaVariants(png: Buffer): Promise<Buffer[]> {
  const metadata = await sharp(png).metadata();
  const variants = [png, await sharp(png).median(3).png().toBuffer()];
  // Pixel padding is useful on small originals; on an enlarged image it changes the glyph scale unpredictably.
  if ((metadata.height || 0) <= 64) variants.push(await sharp(png).median(3).extend({ top: 4, bottom: 4, left: 8, right: 8, background: '#fff' }).png().toBuffer());
  // Normalize enlarged screenshots before removing speckles; median(3) on an upscaled image leaves blocks intact.
  variants.push(await sharp(png).resize({ height: 48 }).median(3).png().toBuffer());
  const { data, info } = await sharp(png).flatten({ background: '#fff' }).resize({ height: 32 }).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const mask = Buffer.alloc(info.width * info.height, 255); let colored = 0;
  for (let i = 0; i < mask.length; i++) {
    const r = data[i * info.channels], g = data[i * info.channels + 1], b = data[i * info.channels + 2];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 120) { mask[i] = 0; colored++; }
  }
  if (colored > mask.length * 0.02 && colored < mask.length * 0.75) variants.push(await sharp(mask, { raw: { width: info.width, height: info.height, channels: 1 } }).median(3).png().toBuffer());
  return variants;
}
