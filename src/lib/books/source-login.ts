import type { BookSource } from './types';
export interface BookLoginStatus { hasSession: boolean; expiresAt?: number }
export interface BookLoginResult extends BookLoginStatus { cancelled: boolean }
/** Login definitions may contain Android/JS code. Only literal same-origin web URLs are navigable. */
export function bookLoginUrl(source: BookSource): string {
  const base = new URL(source.bookSourceUrl), raw = typeof source.loginUrl === 'string' ? source.loginUrl.trim() : '';
  if (raw && raw.length < 8192 && /^(?:https?:\/\/|\/(?!\/))/i.test(raw) && !/[<>{}]/.test(raw)) {
    try { const url = new URL(raw, base); if (/^https?:$/.test(url.protocol) && url.origin === base.origin && !url.username && !url.password) return url.href; } catch { /* Use the source homepage. */ }
  }
  return base.origin + '/';
}
