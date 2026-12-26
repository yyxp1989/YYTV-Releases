import sharp from 'sharp';
/** Bounded uncompressed BMP decoding; ASP book sites commonly return 24-bit BMP. */
export function decodeBmp(bytes: Buffer) {
  if (bytes.length < 54 || bytes.length > 1024 * 1024 || bytes.toString('ascii', 0, 2) !== 'BM') throw new Error('验证码 BMP 无效');
  const offset = bytes.readUInt32LE(10), dib = bytes.readUInt32LE(14), width = bytes.readInt32LE(18), signedHeight = bytes.readInt32LE(22), height = Math.abs(signedHeight), bits = bytes.readUInt16LE(28), compression = bytes.readUInt32LE(30);
  if (dib < 40 || width < 1 || height < 1 || width > 2048 || height > 2048 || width * height > 1048576 || ![1, 4, 8, 24, 32].includes(bits) || compression !== 0) throw new Error('验证码 BMP 格式不支持');
  const stride = Math.floor((width * bits + 31) / 32) * 4;
  if (offset < 14 + dib || offset + stride * height > bytes.length) throw new Error('验证码 BMP 数据不完整');
  const palette = 14 + dib, colors = bits <= 8 ? 1 << bits : 0;
  if (colors && palette + colors * 4 > offset) throw new Error('验证码 BMP 调色板不完整');
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const row = offset + (signedHeight > 0 ? height - 1 - y : y) * stride, dst = (y * width + x) * 3;
    let at: number;
    if (bits >= 24) at = row + x * (bits / 8);
    else { const v = bytes[row + Math.floor(x * bits / 8)], index = bits === 8 ? v : bits === 4 ? (x % 2 ? v & 15 : v >> 4) : (v >> (7 - x % 8)) & 1; at = palette + index * 4; }
    data[dst] = bytes[at + 2]; data[dst + 1] = bytes[at + 1]; data[dst + 2] = bytes[at];
  }
  return { data, width, height, channels: 3 as const };
}
export async function captchaImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > 1024 * 1024) throw new Error('验证码图片超过大小限制');
  const bmp = bytes.toString('ascii', 0, 2) === 'BM' ? decodeBmp(bytes) : undefined;
  const image = bmp ? sharp(bmp.data, { raw: bmp }) : sharp(bytes, { limitInputPixels: 1048576 });
  const meta = await image.metadata(); if (!bmp && !['png', 'jpeg', 'gif', 'webp'].includes(meta.format || '')) throw new Error('验证码不是支持的图片');
  if (!meta.width || !meta.height || meta.width > 2048 || meta.height > 2048) throw new Error('验证码尺寸无效');
  return { png: await image.flatten({ background: '#fff' }).png().toBuffer(), width: meta.width, height: meta.height };
}
