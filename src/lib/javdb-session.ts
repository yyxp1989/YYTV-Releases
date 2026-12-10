import os from 'node:os';
import path from 'node:path';
import { BookSession, bookLoginStatus, browserSessionCookies, replaceBrowserSession, scopedWebsiteSession, withBookSession } from './books/verification-session';
import { fetchUpstream } from './fetch-utils';

export const JAVDB_ORIGIN = 'https://javdb.com';
const loginUrl = JAVDB_ORIGIN + '/login';
const sessionDirectory = () => path.join(process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata'),
  'catalog', 'website-sessions');
const javDbSession = () => scopedWebsiteSession(sessionDirectory(), 'javdb', JAVDB_ORIGIN);
let sessionRevision = 0;

export class JavDbLoginRequiredError extends Error {}

export function javDbCacheKey(native: boolean) {
  return native ? 'native:' + sessionRevision : 'public';
}

function forgetSession(session: BookSession) {
  replaceBrowserSession(session, []);
  sessionRevision++;
}

const isLoginCookie = (name: string) => name === '_jdb_session' || /^(?:_?remember[_-][\w-]*|_?remember)$/i.test(name);
const keepLoginCookies = (session: BookSession) => {
  session.cookies = session.cookies.filter(cookie => isLoginCookie(cookie.name));
};

function authStatus(session: BookSession) {
  const current = browserSessionCookies(session).filter(cookie => isLoginCookie(cookie.name));
  if (!current.length) return { hasSession: false };
  const expiries = current.flatMap(cookie => 'expirationDate' in cookie ? [cookie.expirationDate * 1000] : []);
  return { hasSession: true, ...(expiries.length === current.length ? { expiresAt: Math.max(...expiries) } : {}) };
}

export async function manageJavDbSession(action: unknown, cookies: unknown, signal: AbortSignal) {
  if (!['status', 'read', 'replace', 'clear'].includes(String(action))) throw new Error('网站会话操作无效');
  const session = javDbSession();
  return withBookSession(session, signal, async () => {
    if (action === 'clear') forgetSession(session);
    if (action === 'replace') {
      const candidate = new BookSession(session.key, session.origin, session.directory);
      replaceBrowserSession(candidate, cookies);
      keepLoginCookies(candidate);
      if (!authStatus(candidate).hasSession) return { hasSession: false };
      const profile = JAVDB_ORIGIN + '/users/profile';
      let loginRequired = false;
      const response = await fetchUpstream(profile, {
        timeoutMs: 6500, signal, headers: { Accept: 'text/html' },
        headersForUrl: (url, headers) => {
          if (url !== profile) {
            loginRequired = new URL(url).pathname === '/login';
            throw new Error('JavDB 账号页面发生跳转');
          }
          return candidate.headers(url, headers);
        },
        onResponse: (url, result) => candidate.capture(url, result),
      }).catch(error => { if (loginRequired) return undefined; throw error; });
      if (!response) return { hasSession: false };
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) {
        await response.body?.cancel().catch(() => {});
        return { hasSession: false };
      }
      const page = await response.text();
      if (/<form\b[^>]*action=["']\/auth\/signin["']/i.test(page) || !authStatus(candidate).hasSession) return { hasSession: false };
      signal.throwIfAborted();
      keepLoginCookies(candidate);
      session.cookies = candidate.cookies;
      session.browserLogin = true;
      sessionRevision++;
    }
    const status = authStatus(session);
    return action === 'read' ? { ...status, origin: JAVDB_ORIGIN, loginUrl, cookies: status.hasSession ? browserSessionCookies(session) : [] } : status;
  });
}

export async function withJavDbRequest<T>(native: boolean, signal: AbortSignal, run: (session?: BookSession) => Promise<T>) {
  if (!native) return run();
  const session = javDbSession();
  return withBookSession(session, signal, async () => {
    const signedIn = authStatus(session).hasSession;
    if (!signedIn && bookLoginStatus(session).hasSession) forgetSession(session);
    try {
      keepLoginCookies(session);
      return await run(signedIn ? session : undefined);
    } catch (error) {
      if (signedIn && error instanceof JavDbLoginRequiredError) forgetSession(session);
      throw error;
    } finally {
      keepLoginCookies(session);
    }
  });
}
