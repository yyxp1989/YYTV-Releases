const searchOrigins = new Set(['/movie/discover', '/tv/discover', '/anime/ranking', '/anime/schedule', '/live', '/library']);

function savedSearchOrigin(current: URL, key: string): URL | undefined {
  const saved = current.searchParams.get('searchFrom');
  if (!saved) return;
  try {
    const url = new URL(saved, current.origin);
    if (url.origin === current.origin && searchOrigins.has(url.pathname)
        && (url.pathname === '/library') === (current.pathname === '/library')
        && !url.searchParams.has(key) && !url.searchParams.has('searchFrom')) return url;
  } catch { /* A malformed return address falls back to the current category. */ }
}

export function headerSearchHref(current: URL, keyword: string, kind?: string): string {
  const library = current.pathname === '/library';
  const key = library ? 'q' : 's';
  const browsing = new URL(current);
  browsing.searchParams.delete(key);
  browsing.searchParams.delete('searchFrom');
  if (library) {
    for (const filter of ['author', 'preferAuthor', 'original', 'possibleOriginal']) browsing.searchParams.delete(filter);
  }
  const savedOrigin = savedSearchOrigin(current, key);
  const relative = (url: URL) => url.pathname + url.search + url.hash;
  if (!keyword) return relative(savedOrigin || browsing);

  const next = new URL(library ? '/library' : '/', current.origin);
  next.searchParams.set(key, keyword);
  if (library) {
    for (const name of ['section', 'fromDrama']) {
      const value = current.searchParams.get(name);
      if (value) next.searchParams.set(name, value);
    }
  } else {
    const category = kind || current.searchParams.get('kind');
    if (category === 'movie' || category === 'tv' || category === 'anime') next.searchParams.set('kind', category);
  }
  const origin = savedOrigin || (!current.searchParams.has(key) && searchOrigins.has(current.pathname) ? browsing : null);
  if (origin) next.searchParams.set('searchFrom', relative(origin));
  return relative(next);
}
