import { describe, expect, it } from 'vitest';
import { decryptVendorImage, imageContentType } from './javdb-image';

function jpegBytes() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

describe('JavDB App 图片解密', () => {
  it('首字节是 seed，其余按 seed 异或', () => {
    const plain = jpegBytes();
    const seed = 0x98;
    const encrypted = Buffer.concat([Buffer.from([seed]), Buffer.from(plain.map(byte => byte ^ seed))]);
    expect(decryptVendorImage(encrypted)).toEqual(plain);
    expect(imageContentType(decryptVendorImage(encrypted)!)).toBe('image/jpeg');
  });

  it('识别常见图片魔数，未知数据不解密', () => {
    expect(imageContentType(jpegBytes())).toBe('image/jpeg');
    expect(imageContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(imageContentType(Buffer.from('GIF89a'))).toBe('image/gif');
    expect(imageContentType(Buffer.from('not an image'))).toBeUndefined();
    expect(decryptVendorImage(Buffer.from([1, 2]))).toBeUndefined();
  });
});
