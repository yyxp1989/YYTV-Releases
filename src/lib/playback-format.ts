/** The proxy URL retains the original format in its url query parameter. */
export function playbackFormat(value: string): 'mp4' | 'hls' {
  try {
    let url = new URL(value, 'https://libretv.localhost');
    for (let depth = 0; depth < 4 && url.pathname === '/api/proxy'; depth++) {
      const nested = url.searchParams.get('url'); if (!nested) break;
      url = new URL(nested, url);
    }
    return /\.(?:mp4|m4v)$/i.test(url.pathname) ? 'mp4' : 'hls';
  } catch { return 'hls'; }
}
