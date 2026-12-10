import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { BookEngine } from '@/lib/books/engine';
import { pendingVerificationHealth, probeBookSource } from '@/lib/books/probe';
import { normalizeBookSource, object, publicBookUrl, BOOK_SOURCE_MAX_BYTES } from '@/lib/books/sources';
import type { LibraryBook, BookChapter } from '@/lib/books/types';
import { bookSession, withBookSession } from '@/lib/books/verification-session';
import { pendingBookChallenge, BookVerificationRequired } from '@/lib/books/verification';

export const runtime = 'nodejs';

function sharedReadingUrl(value: unknown): string {
  const url = publicBookUrl(value);
  if (!url || /,\s*\{/.test(String(value))) throw new Error('阅读地址无效');
  return url;
}

export async function POST(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  try {
    // Bound the JSON body before parsing, including requests sent outside the UI.
    const reader = req.body?.getReader(); if (!reader) throw new Error('请求为空');
    let size = 0; const parts: Uint8Array[] = [];
    try { while (true) { const r = await reader.read(); if (r.done) break; size += r.value.length; if (size > BOOK_SOURCE_MAX_BYTES) throw new Error('请求过大'); parts.push(r.value); } } finally { await reader.cancel().catch(() => {}); }
    const body: unknown = JSON.parse(Buffer.concat(parts).toString());
    if (!object(body)) throw new Error('请求格式无效');
    const source = normalizeBookSource(body.source); if (!source) throw new Error('无效的 Legado 3 书源');
    const lan = req.headers.get('x-yytv-lan-reading') === '1';
    const action = String(body.action), page = Number(body.page || 1), keyword = typeof body.keyword === 'string' ? body.keyword.trim().slice(0, 100) : '';
    if (!Number.isInteger(page) || page < 1 || page > 1000) throw new Error('页码无效');
    if (!['categories', 'search', 'explore', 'detail', 'chapters', 'content', 'images', 'image', 'probe'].includes(action)) throw new Error('未知操作');
    if (action === 'probe' && lan) return NextResponse.json({ error: '请在 Mac 的书源管理测活' }, { status: 403 });
    if (action === 'probe') {
      const probeSignal = AbortSignal.any([req.signal, AbortSignal.timeout(45000)]), session = bookSession(source);
      const response = await withBookSession(session, probeSignal, async () => {
        const active = pendingBookChallenge(session);
        const result = active ? pendingVerificationHealth(source, active) : await probeBookSource(source, probeSignal, keyword);
        const challenge = pendingBookChallenge(session);
        return { result, ...(challenge ? { challenge } : {}) };
      });
      return NextResponse.json(response, { headers: { 'Cache-Control': 'no-store' } });
    }
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(25000)]), engine = new BookEngine(source, signal, keyword, page, lan);
    return await withBookSession(engine.session, signal, async () => {
    const pending = pendingBookChallenge(engine.session); if (pending) throw new BookVerificationRequired(pending);
    await engine.prepare();
    let result: unknown;
    if (action === 'categories') result = await engine.categories();
    else if (action === 'search' || action === 'explore') {
      if (action === 'search' && !keyword) throw new Error('请输入书名或作者');
      const url = typeof body.url === 'string' ? body.url.slice(0, 20000) : undefined;
      if (lan && action === 'explore' && !(await engine.categories()).some(category => category.url === url)) throw new Error('请选择书源提供的栏目');
      result = await engine.books(action, lan && action === 'search' ? undefined : url);
    } else {
      if (!object(body.book) || !publicBookUrl(body.book.bookUrl) || body.book.sourceId !== source.id || typeof body.book.name !== 'string' || typeof body.book.author !== 'string') throw new Error('书籍资料无效');
      const input = body.book as unknown as LibraryBook;
      const book = lan ? { ...input, bookUrl: sharedReadingUrl(input.bookUrl), tocUrl: input.tocUrl ? sharedReadingUrl(input.tocUrl) : undefined } : input;
      if ((book.contentType === 'comic') !== (source.bookSourceType === 2)) throw new Error('书籍与来源的内容类型不匹配');
      if (action === 'detail') result = await engine.detail(book, { resolveIdentity: body.resolveIdentity === true });
      else if (action === 'chapters') result = await engine.chapters(book);
      else {
        if (!object(body.chapter) || !publicBookUrl(body.chapter.url) || typeof body.chapter.title !== 'string') throw new Error('章节资料无效');
        const chapter = body.chapter as unknown as BookChapter;
        if (action === 'image') {
          if (!object(body.image) || !publicBookUrl(body.image.url) || !publicBookUrl(body.image.referer)) throw new Error('漫画图片资料无效');
          const image = await engine.image({ url: String(body.image.url), referer: String(body.image.referer), ...(object(body.image.headers) ? { headers: body.image.headers as Record<string, string> } : {}) });
          return new NextResponse(new Uint8Array(image.bytes), { headers: { 'Content-Type': image.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
        }
        const readingChapter = lan ? { ...chapter, url: sharedReadingUrl(chapter.url) } : chapter;
        result = action === 'images' ? await engine.images(book, readingChapter) : await engine.content(book, readingChapter);
      }
    }
    return NextResponse.json({ result }, { headers: { 'Cache-Control': 'no-store' } });
    });
  } catch (e) {
    if (e instanceof BookVerificationRequired) return NextResponse.json({ error: e.message, challenge: e.challenge }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    const message = e instanceof Error ? e.message : '书源请求失败';
    return NextResponse.json({ ...(/需要登录|未登录|登录已过期|HTTP 401/.test(message) ? { loginRequired: true } : {}), error: /abort|timeout/i.test(message) ? '书源响应超时，请重试或切换书源' : message.slice(0, 300) }, { status: 400 });
  }
}
