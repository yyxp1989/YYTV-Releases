const SCROLL_KEY = 'yytv-adult-browse-position';

export function adultReturnPath(value: string | null): string {
  if (!value) return '/adult';
  try {
    const base = 'https://local.invalid';
    const url = new URL(value, base);
    if (url.origin === base && url.pathname === '/adult') return url.pathname + url.search;
  } catch { /* Invalid paths return to the adult landing page. */ }
  return '/adult';
}

export function captureAdultBrowsePosition(): string {
  const path = adultReturnPath(window.location.pathname + window.location.search);
  try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ path, top: window.scrollY })); }
  catch { /* The return location still works when session storage is unavailable. */ }
  return path;
}

function currentAdultBrowsePosition(): number | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || 'null') as { path: string; top: number } | null;
    if (saved && saved.path === window.location.pathname + window.location.search && Number.isFinite(saved.top)) return saved.top;
  } catch { /* The browser may be running without session storage. */ }
}

export function hasAdultBrowsePosition(): boolean {
  return currentAdultBrowsePosition() !== undefined;
}

export function restoreAdultBrowsePosition(canLoadMore: boolean) {
  const top = currentAdultBrowsePosition();
  if (top === undefined) return;
  try {
    window.scrollTo({ top, behavior: 'instant' });
    if (!canLoadMore || window.scrollY >= top - 1) sessionStorage.removeItem(SCROLL_KEY);
  } catch { /* Restoring scroll is optional. */ }
}
