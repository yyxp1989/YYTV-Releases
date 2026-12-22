/**
 * JavDB App 图片解密：CDN 返回 `[seed][cipher...]`，明文 = 其余字节逐字节 XOR seed。
 * 例：0x98 开头的封面解密后是普通 JPEG；网页 CDN 的图片是明文，不需要走这里。
 */
export function decryptVendorImage(bytes: Buffer): Buffer | undefined {
  if (bytes.length < 3) return;
  const seed = bytes[0];
  const out = Buffer.allocUnsafe(bytes.length - 1);
  for (let index = 1; index < bytes.length; index += 1) out[index - 1] = bytes[index] ^ seed;
  return out;
}

export function imageContentType(bytes: Buffer): string | undefined {
  const head = bytes.subarray(0, 16);
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = head.subarray(8, 12).toString('latin1').toLowerCase();
    if (brand.startsWith('avi')) return 'image/avif';
    if (/^(heic|heix|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
}
