import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { BookSource } from './types';
import { sourceFingerprint } from './source-health';
interface Cookie { name: string; value: string; origin: string; path: string; secure: boolean; httpOnly?: boolean; sameSite?: string; expires: number | null }
const root = () => path.join(process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache/libretv/metadata'), 'books', 'verification');
const cookieActive = (cookie: Cookie, now = Date.now()) => cookie.expires === null || Number.isFinite(cookie.expires) && cookie.expires! > now;
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export class BookSession {
  cookies: Cookie[] = [];
  readonly scriptCache = new Map<string, { value: unknown; expiresAt: number }>();
  loaded = false;
  needsCleanup = false;
  browserLogin = false;
  tail: Promise<unknown> = Promise.resolve();
  active = 0;
  constructor(readonly key: string, readonly origin: string, readonly directory: string) {}
  header(url: string) {
    const u = new URL(url), now = Date.now(); this.cookies = this.cookies.filter(c => cookieActive(c, now));
    if (u.origin !== this.origin) return '';
    return this.cookies.filter(c => c.origin === u.origin && (u.pathname === c.path || u.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/')) && (!c.secure || u.protocol === 'https:')).sort((a, b) => b.path.length - a.path.length).map(c => `${c.name}=${c.value}`).join('; ');
  }
  capture(url: string, response: Response) {
    const u = new URL(url); if (u.origin !== this.origin) return;
    for (const line of response.headers.getSetCookie()) {
      if (line.length > 4096 || /[\r\n]/.test(line)) continue;
      const [pair, ...attrs] = line.split(';'), at = pair.indexOf('='); if (at < 1) continue;
      const name = pair.slice(0, at).trim(), value = pair.slice(at + 1).trim(); if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(name)) continue;
      const fields = Object.fromEntries(attrs.map(a => { const i = a.indexOf('='); return [a.slice(0, i < 0 ? undefined : i).trim().toLowerCase(), i < 0 ? '' : a.slice(i + 1).trim()]; }));
      const domain = fields.domain?.replace(/^\./, '').toLowerCase();
      // Parent-domain cookies are still kept and sent only to this exact
      // source origin. They never become shared subdomain/browser cookies.
      if (domain && domain !== u.hostname.toLowerCase() && !(domain.includes('.') && u.hostname.toLowerCase().endsWith('.' + domain))) continue;
      let expires: number | null = null;
      if (fields.expires && Number.isFinite(Date.parse(fields.expires))) expires = Date.parse(fields.expires);
      if (fields['max-age'] && /^-?\d+$/.test(fields['max-age'])) { const end = Date.now() + Number(fields['max-age']) * 1000; if (Number.isFinite(end)) expires = end; }
      const cookiePath = fields.path?.startsWith('/') ? fields.path : u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1) || '/';
      this.cookies = this.cookies.filter(c => !(c.name === name && c.origin === u.origin && c.path === cookiePath));
      if ((expires === null || expires > Date.now()) && this.cookies.length < 64) this.cookies.push({ name, value, origin: u.origin, path: cookiePath, secure: 'secure' in fields, httpOnly: 'httponly' in fields, sameSite: fields.samesite?.toLowerCase(), expires });
    }
  }
  headers(url: string, headers: Headers) {
    // Explicit source headers retain existing semantics. Auto-saved cookies
    // are injected only for this exact origin; redirect stripping is handled
    // centrally by fetchWithSafeRedirects.
    if (new URL(url).origin !== this.origin) return headers;
    const value = this.header(url);
    if (this.browserLogin && value) {
      const pairs = new Map((headers.get('cookie') || '').split(';').map(pair => pair.trim()).filter(Boolean).map(pair => { const at = pair.indexOf('='); return [pair.slice(0, at), pair.slice(at + 1)]; }));
      for (const pair of value.split('; ')) { const at = pair.indexOf('='); pairs.set(pair.slice(0, at), pair.slice(at + 1)); }
      headers.set('cookie', [...pairs].map(([name, content]) => `${name}=${content}`).join('; '));
    } else if (!headers.has('cookie') && value) headers.set('cookie', value);
    return headers;
  }
}
const sessions = new Map<string, BookSession>();
const keys = new Map<string, Promise<Buffer>>();
async function keyFor(directory: string) {
  if (!keys.has(directory)) keys.set(directory, (async () => {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 }); const file = path.join(directory, 'session.key');
    try { const key = await fs.readFile(file); if (key.length !== 32) throw new Error('书源会话密钥无效'); return key; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; const key = crypto.randomBytes(32); try { await fs.writeFile(file, key, { flag: 'wx', mode: 0o600 }); return key; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; const saved = await fs.readFile(file); if (saved.length !== 32) throw new Error('书源会话密钥无效'); return saved; } }
  })());
  return keys.get(directory)!;
}
export function bookSession(source: BookSource) {
  return scopedWebsiteSession(root(), source.id + '\n' + sourceFingerprint(source), new URL(source.bookSourceUrl).origin);
}

export function scopedWebsiteSession(directory: string, identity: string, origin: string) {
  const key = hash(identity), id = directory + '/' + key;
  if (!sessions.has(id)) {
    if (sessions.size >= 256) {
      const idle = [...sessions.entries()].find(([, session]) => !session.active);
      if (!idle) throw new Error('网站会话较多，请稍后重试');
      sessions.delete(idle[0]);
    }
    sessions.set(id, new BookSession(key, origin, directory));
  }
  return sessions.get(id)!;
}
async function load(session: BookSession) {
  if (session.loaded) return; session.loaded = true;
  try {
    const saved = JSON.parse(await fs.readFile(path.join(session.directory, session.key + '.json'), 'utf8')), key = await keyFor(session.directory);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(saved.iv, 'base64')); decipher.setAuthTag(Buffer.from(saved.tag, 'base64'));
    const data = JSON.parse(Buffer.concat([decipher.update(Buffer.from(saved.data, 'base64')), decipher.final()]).toString());
    const cookies = Array.isArray(data) ? data : data?.cookies;
    session.browserLogin = !Array.isArray(data) && data?.browserLogin === true;
    if (Array.isArray(cookies)) session.cookies = cookies.filter(c => c.origin === session.origin && typeof c.name === 'string' && typeof c.value === 'string' && !/[\r\n]/.test(c.value) && typeof c.path === 'string' && cookieActive(c)).slice(0, 64);
    session.needsCleanup = !Array.isArray(cookies) || cookies.length !== session.cookies.length;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      session.cookies = [];
      session.needsCleanup = true;
    }
  }
}

const sessionPayload = (session: BookSession) => JSON.stringify(session.browserLogin
  ? { browserLogin: true, cookies: session.cookies } : session.cookies);

async function save(session: BookSession, payload: string) {
  if (!session.cookies.length) { await fs.rm(path.join(session.directory, session.key + '.json'), { force: true }); return; }
  const key = await keyFor(session.directory), iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(payload), cipher.final()]);
  const file = path.join(session.directory, session.key + '.json'), tmp = file + '.' + crypto.randomUUID();
  await fs.writeFile(tmp, JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }), { mode: 0o600 }); await fs.rename(tmp, file);
}
export async function withBookSession<T>(session: BookSession, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  if (session.active >= 8) throw new Error('同一书源请求较多，请稍后重试'); session.active++;
  const job = session.tail.catch(() => {}).then(async () => {
    signal.throwIfAborted();
    await load(session);
    const before = sessionPayload(session);
    try { return await fn(); }
    finally {
      session.cookies = session.cookies.filter(cookie => cookieActive(cookie));
      const after = sessionPayload(session);
      if (session.needsCleanup || before !== after) {
        // If writing fails, retain the dirty state so a later operation can persist it.
        session.needsCleanup = true;
        await save(session, after);
        session.needsCleanup = false;
      }
    }
  });
  const settled = job.finally(() => { session.active--; }); session.tail = settled.catch(() => {}); return settled;
}

/** Native browser bridge only; values must never be returned to the app renderer. */
export function browserSessionCookies(session: BookSession) {
  return session.cookies.filter(c => cookieActive(c)).map(c => ({ name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: !!c.httpOnly, ...(c.expires === null ? { session: true } : { expirationDate: c.expires / 1000 }), sameSite: ['strict', 'lax', 'no_restriction'].includes(c.sameSite || '') ? c.sameSite : c.sameSite === 'none' ? 'no_restriction' : 'unspecified' }));
}
export function replaceBrowserSession(session: BookSession, value: unknown) {
  if (!Array.isArray(value) || value.length > 64 || Buffer.byteLength(JSON.stringify(value)) > 128 * 1024) throw new Error('网站会话数据无效或过大');
  const host = new URL(session.origin).hostname.toLowerCase(), now = Date.now(), unique = new Map<string, Cookie>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || typeof row.name !== 'string' || !/^[!#$%&'*+.^_`|~\w-]+$/.test(row.name) || typeof row.value !== 'string' || row.value.length > 4096 || /[\r\n\0]/.test(row.value) || typeof row.path !== 'string' || !row.path.startsWith('/') || row.path.length > 2048 || /[\r\n\0]/.test(row.path) || typeof row.domain !== 'string' || typeof row.secure !== 'boolean' || typeof row.httpOnly !== 'boolean') throw new Error('网站会话数据无效');
    const domain = row.domain.replace(/^\./, '').toLowerCase();
    if (domain !== host && !(domain.includes('.') && host.endsWith('.' + domain))) continue;
    if (row.secure && !session.origin.startsWith('https:')) continue;
    const expires = row.session === true ? null : typeof row.expirationDate === 'number' && Number.isFinite(row.expirationDate) ? row.expirationDate * 1000 : 0;
    if (expires !== null && expires <= now) continue;
    unique.set(row.name + '\n' + row.path, { name: row.name, value: row.value, origin: session.origin, path: row.path, secure: row.secure, httpOnly: row.httpOnly, sameSite: ['strict', 'lax', 'no_restriction', 'unspecified'].includes(row.sameSite) ? row.sameSite : 'unspecified', expires });
  }
  session.cookies = [...unique.values()]; session.browserLogin = session.cookies.length > 0; session.scriptCache.clear();
}
export function bookLoginStatus(session: BookSession) {
  const current = session.cookies.filter(c => cookieActive(c)), allExpire = current.length > 0 && current.every(c => c.expires !== null);
  return { hasSession: current.length > 0, ...(allExpire ? { expiresAt: Math.max(...current.map(c => c.expires!)) } : {}) };
}
