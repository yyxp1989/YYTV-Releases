/** Resolve source-relative artwork once; never send non-web optional artwork into shared state. */
export function artworkUrl(value: unknown, base?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) return undefined;
  try {
    const input = value.trim(), url = new URL(input.startsWith('//') && !base ? `https:${input}` : input, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192 ? url.href : undefined;
  } catch { return undefined; }
}
