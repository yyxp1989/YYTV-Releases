import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { normalizeBookSource, object, BOOK_SOURCE_MAX_BYTES } from '@/lib/books/sources';
import { bookSession, withBookSession, browserSessionCookies, replaceBrowserSession, bookLoginStatus } from '@/lib/books/verification-session';
import { cancelBookChallenge, pendingBookChallenge } from '@/lib/books/verification';
import { bookLoginUrl } from '@/lib/books/source-login';
import { checkUpstreamAllowed } from '@/lib/ssrf';
export const runtime = 'nodejs';
/** A per-process secret is held only by Electron main and the local backend, never the renderer or LAN. */
export async function POST(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  const expected = process.env.LIBRETV_BOOK_LOGIN_TOKEN || '', supplied = req.headers.get('x-yytv-book-login') || '';
  if (!/^[a-f0-9]{64}$/.test(expected) || !/^[a-f0-9]{64}$/.test(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return NextResponse.json({ error: '仅支持本机 App 管理网站登录' }, { status: 403 });
  try {
    const reader = req.body?.getReader(); if (!reader) throw new Error('请求无效'); let size = 0; const parts: Uint8Array[] = [];
    try { while (true) { const r = await reader.read(); if (r.done) break; size += r.value.length; if (size > BOOK_SOURCE_MAX_BYTES + 140000) throw new Error('请求过大'); parts.push(r.value); } } finally { await reader.cancel().catch(() => {}); }
    const body: unknown = JSON.parse(Buffer.concat(parts).toString()); if (!object(body)) throw new Error('请求格式无效');
    const source = normalizeBookSource(body.source); if (!source || !['status', 'read', 'replace', 'clear'].includes(String(body.action))) throw new Error('登录操作或来源无效');
    const loginUrl = bookLoginUrl(source);
    if (body.action === 'read') { const verdict = await checkUpstreamAllowed(source.bookSourceUrl); if (!verdict.ok) throw new Error('来源地址未通过安全检查'); }
    const session = bookSession(source), signal = AbortSignal.any([req.signal, AbortSignal.timeout(15000)]);
    const result = await withBookSession(session, signal, async () => {
      signal.throwIfAborted();
      if (body.action === 'replace' || body.action === 'clear') {
        replaceBrowserSession(session, body.action === 'clear' ? [] : body.cookies);
        const challenge = pendingBookChallenge(session); if (challenge) cancelBookChallenge(challenge.id);
      }
      return { ...bookLoginStatus(session), ...(body.action === 'read' ? { cookies: browserSessionCookies(session), loginUrl, origin: session.origin } : {}) };
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return NextResponse.json({ error: '网站会话处理失败，请检查来源地址或稍后重试' }, { status: 400, headers: { 'Cache-Control': 'no-store' } }); }
}
