export const ADULT_METADATA_COVER_PREFIX = '/api/adult-metadata?cover=';
export const HG_COVER_PATH = '/api/hg/cover';
export const HG_COVER_PREFIX = `${HG_COVER_PATH}?ref=`;

export function isHgCoverReference(url: string): boolean {
  return url.length <= 8192 && url.startsWith(HG_COVER_PREFIX) &&
    /^[\w-]+\.[a-f0-9]{64}$/.test(url.slice(HG_COVER_PREFIX.length));
}

/** Resolve source-relative artwork once; never send non-web optional artwork into shared state. */
export function artworkUrl(value: unknown, base?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) return undefined;
  try {
    const input = value.trim(), url = new URL(input.startsWith('//') && !base ? `https:${input}` : input, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192 ? url.href : undefined;
  } catch { return undefined; }
}
