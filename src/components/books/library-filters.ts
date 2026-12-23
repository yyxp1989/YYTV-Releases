export function changeLibraryFilters(patch: Record<string, string>) {
  const { pathname, search } = window.location;
  if (pathname !== '/library') return;
  // Apply consecutive filter changes to the URL before React renders the next selection.
  const next = new URLSearchParams(search);
  for (const [key, value] of Object.entries(patch)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  const query = next.size ? `?${next}` : '';
  if (query !== search) window.history.pushState(null, '', `${pathname}${query}`);
}
