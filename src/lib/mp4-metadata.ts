import { parseMp4VideoResolution } from './codec-parse';

/** Read bounded moov metadata; each field must be contained in a complete child atom. */
export function mp4Metadata(bytes: Uint8Array): { height?: number; duration?: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 4; i + 8 <= bytes.length; i++) {
    if (bytes[i] !== 109 || bytes[i + 1] !== 111 || bytes[i + 2] !== 111 || bytes[i + 3] !== 118) continue;
    const start = i - 4, size = view.getUint32(start);
    if (size < 16 || size > 128 * 1024 * 1024) continue;
    const moov = bytes.subarray(start, Math.min(bytes.length, start + size)), result: { height?: number; duration?: number } = { height: parseMp4VideoResolution(moov)?.height };
    for (let pos = start + 8; pos + 8 <= Math.min(bytes.length, start + size);) {
      const length = view.getUint32(pos); if (length < 8 || pos + length > Math.min(bytes.length, start + size)) break;
      if (String.fromCharCode(...bytes.subarray(pos + 4, pos + 8)) === 'mvhd') {
        const version = bytes[pos + 8], scaleAt = pos + (version === 1 ? 28 : 20), durationAt = scaleAt + 4;
        if ((version === 0 || version === 1) && durationAt + (version === 1 ? 8 : 4) <= pos + length) {
          const scale = view.getUint32(scaleAt), ticks = version === 1 ? Number(view.getBigUint64(durationAt)) : view.getUint32(durationAt), duration = ticks / scale;
          if (scale && Number.isFinite(duration) && duration > 0 && duration < 604800) result.duration = duration;
        }
        break;
      }
      pos += length;
    }
    return result;
  }
  return {};
}

/** A non-fast-start file usually places moov immediately after its large mdat atom. */
export function mp4MetadataOffset(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let pos = 0; pos + 8 <= bytes.length;) {
    let size = view.getUint32(pos); const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    if (size === 1) { if (pos + 16 > bytes.length) return; size = Number(view.getBigUint64(pos + 8)); }
    if (!Number.isSafeInteger(size) || size < 8 || !Number.isSafeInteger(pos + size)) return;
    if (type === 'mdat' && pos + size >= bytes.length) return pos + size;
    if (pos + size > bytes.length) return;
    pos += size;
  }
}
