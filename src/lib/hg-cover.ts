import { createDecipheriv, timingSafeEqual } from 'node:crypto';
import { signHgCoverPayload } from './auth';
import { artworkUrl, HG_COVER_PREFIX, isHgCoverReference } from './artwork-url';
import type { HgSourceMeta } from './hg-source';

type CoverDecryption = NonNullable<HgSourceMeta['imageDecrypt']>;

function validSettings(settings: CoverDecryption | undefined): settings is CoverDecryption {
  return settings?.algorithm === 'aes-128-cbc' &&
    typeof settings.key === 'string' && Buffer.byteLength(settings.key) === 16 &&
    typeof settings.iv === 'string' && Buffer.byteLength(settings.iv) === 16;
}

export function hgCoverUrl(value: unknown, meta: HgSourceMeta): string | undefined {
  const url = artworkUrl(value, meta.origin);
  if (!url || !validSettings(meta.imageDecrypt)) return url;
  // Only public package metadata is carried here. The signature scopes the proxy to mapped artwork.
  const payload = Buffer.from(JSON.stringify([url, meta.imageDecrypt.key, meta.imageDecrypt.iv])).toString('base64url');
  const reference = `${HG_COVER_PREFIX}${payload}.${signHgCoverPayload(payload)}`;
  return isHgCoverReference(reference) ? reference : undefined;
}

export function parseHgCoverReference(reference: string) {
  if (!isHgCoverReference(reference)) return null;
  const [payload, signature] = reference.slice(HG_COVER_PREFIX.length).split('.');
  if (!timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signHgCoverPayload(payload), 'hex'))) return null;
  try {
    const data: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Array.isArray(data) || data.length !== 3) return null;
    const [raw, key, iv] = data;
    const url = artworkUrl(raw);
    const settings = { algorithm: 'aes-128-cbc', key, iv };
    return url && validSettings(settings) ? { url, settings } : null;
  } catch { return null; }
}

function imageType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  const header = bytes.toString('ascii', 0, 12);
  if (/^GIF8[79]a/.test(header)) return 'image/gif';
  if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'image/webp';
}

const MAX_COVER_BYTES = 4 * 1024 * 1024;

export async function readHgCover(response: Response, settings: CoverDecryption) {
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_COVER_BYTES) return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_COVER_BYTES) return null;
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }

    const original = Buffer.concat(chunks);
    const originalType = imageType(original);
    if (originalType) return { bytes: original, type: originalType };

    const decipher = createDecipheriv('aes-128-cbc', Buffer.from(settings.key), Buffer.from(settings.iv));
    const bytes = Buffer.concat([decipher.update(original), decipher.final()]);
    const type = imageType(bytes);
    return type ? { bytes, type } : null;
  } catch { return null; }
  finally { await response.body?.cancel().catch(() => {}); }
}
