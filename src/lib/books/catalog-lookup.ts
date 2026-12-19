import { lookupBookApi } from './client';
import { catalogVersionMatch } from './catalog-model';
import { bookIdentity, publicBookUrl } from './sources';
import type { BookChapter, BookSource, LibraryBook } from './types';
export interface CatalogReadingVersion { book: LibraryBook; verified: boolean; chapterCount?: number }
export type CatalogCandidateMatch = 'verified' | 'unverified' | 'title' | 'author' | 'missing-author' | 'edition';
export interface CatalogSourceCandidate { book: LibraryBook; match: CatalogCandidateMatch; reason: string; chapterCount?: number }
export interface CatalogSourceReport {
  sourceId: string; sourceName: string; homeUrl: string; keyword: string; queries: string[];
  status: 'matched' | 'review' | 'empty' | 'failed' | 'timeout' | 'not-checked';
  candidates: CatalogSourceCandidate[]; total: number; message?: string;
}
export interface CatalogLookupResult { versions: CatalogReadingVersion[]; reports: CatalogSourceReport[]; errors: number; checked: number; timedOut: boolean }
export type CatalogLookupStage = 'queued' | 'search' | 'detail' | 'chapters' | 'done';
export interface CatalogLookupProgress { completed: number; total: number; sources: { sourceId: string; sourceName: string; stage: CatalogLookupStage; status?: CatalogSourceReport['status']; count?: number }[] }
export interface CatalogBookOption { id: string; book: LibraryBook; candidates: CatalogSourceCandidate[] }
const titleKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s《》「」【】]/g, '');
export function primaryBookTitle(name: string): string { return name.split(/[：:]/)[0].replace(/^[《「]|[》」]$/g, '').trim(); }
export function catalogCandidate(target: LibraryBook, book: LibraryBook): CatalogSourceCandidate {
  const match = catalogVersionMatch(target, book);
  if (match) return { book, match, reason: match === 'verified' ? '书名、作者及所需版本信息一致' : '书名和作者一致，出版版本待核验' };
  if (titleKey(target.name) !== titleKey(book.name)) return { book, match: 'title', reason: titleKey(primaryBookTitle(target.name)) === titleKey(primaryBookTitle(book.name)) ? '主书名相近，副标题或版本信息不同' : '书名不同，请核对是否为目标书籍' };
  if (!book.author.trim()) return { book, match: 'missing-author', reason: '来源未提供作者，不能自动确认' };
  const sameWork = catalogVersionMatch({ ...target, catalog: undefined }, book);
  return { book, match: sameWork ? 'edition' : 'author', reason: sameWork ? 'ISBN、出版社或译者不一致' : '作者信息不一致，请核对' };
}
export function independentReadingCandidate(book: LibraryBook): LibraryBook {
  return { ...book, id: bookIdentity(book.name, book.author, book.contentType === 'comic' ? 'comic' : 'text'), catalog: undefined, alternatives: undefined };
}
const searchTitleKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
const relatedTitle = (name: string, keyword: string) => { const term = searchTitleKey(primaryBookTitle(keyword)); return !!term && searchTitleKey(name).includes(term); };
/** Keep reading versions distinct; only confirmed nonempty chapter lists can be offered. */
export function catalogBookOptions(reports: CatalogSourceReport[], keyword: string): CatalogBookOption[] {
  const books: CatalogBookOption[] = [], seen = new Set<string>();
  for (const report of reports) for (const candidate of report.candidates) {
    const book = candidate.book, location = `${book.sourceId}:${book.bookUrl}`;
    if (!relatedTitle(book.name, keyword) || !candidate.chapterCount || seen.has(location)) continue;
    seen.add(location);
    books.push({ id: location, book, candidates: [candidate] });
  }
  return books.sort((a, b) => b.candidates[0].chapterCount! - a.candidates[0].chapterCount!);
}
function reportFor(source: BookSource, keyword: string): CatalogSourceReport {
  return { sourceId: source.id, sourceName: source.bookSourceName, homeUrl: new URL(source.bookSourceUrl).origin + '/', keyword, queries: [], status: 'not-checked', candidates: [], total: 0 };
}
function lookupFailure(error: unknown, timedOut: boolean): string {
  const message = error instanceof Error ? error.message : '';
  if (timedOut || /timeout|超时/i.test(message)) return '本次查询超时，可重试或打开网站查看';
  if (/\b401\b|登录|cookie/i.test(message)) return '来源需要登录或有效 Cookie；网站登录状态不会自动同步到 YYTV';
  if (/\b403\b|验证码|人机|cloudflare/i.test(message)) return '来源拒绝访问或需要网站验证';
  if (/暂不兼容|不支持|规则/i.test(message)) return '书源规则暂不兼容，可打开网站查看';
  return '本次查询失败，可重试或打开网站查看';
}
const explicitCancellation = (signal: AbortSignal) => signal.aborted && signal.reason?.name !== 'TimeoutError';
export async function queryCatalogSource(target: LibraryBook, source: BookSource, signal: AbortSignal, request = lookupBookApi, keyword?: string, onStage?: (stage: CatalogLookupStage) => void): Promise<CatalogSourceReport> {
  const term = (keyword ?? target.name).trim().slice(0, 100), report = reportFor(source, term), sourceSignal = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
  let rows: LibraryBook[] = [], detailWarning = false; const detailCache = new Map<string, LibraryBook>();
  try {
    signal.throwIfAborted(); onStage?.('search'); report.queries.push(term); rows = await request<LibraryBook[]>(source, 'search', { keyword: term, page: 1 }, sourceSignal);
    const shorter = primaryBookTitle(target.name).slice(0, 100);
    if (!rows.length && keyword === undefined && target.catalog?.kind === 'publication' && shorter && shorter !== term) { report.queries.push(shorter); rows = await request<LibraryBook[]>(source, 'search', { keyword: shorter, page: 1 }, sourceSignal); }
    rows = rows.filter(row => typeof row.name === 'string' && !!row.name.trim() && typeof row.author === 'string' && !!publicBookUrl(row.bookUrl) && (row.contentType === 'comic') === (target.contentType === 'comic')).slice(0, 200).map(row => ({ ...row, sourceId: source.id, sourceName: source.bookSourceName, catalog: undefined }));
    report.total = rows.length;
    const ranked = rows.map(row => catalogCandidate(target, row)).sort((a, b) => {
      const rank = (c: CatalogSourceCandidate) => c.match === 'verified' ? 0 : c.match === 'unverified' ? 1 : c.match === 'missing-author' ? 2 : titleKey(primaryBookTitle(c.book.name)) === titleKey(primaryBookTitle(target.name)) ? 3 : 4;
      return rank(a) - rank(b);
    }).slice(0, 20);
    let details = 0;
    for (let i = 0; i < ranked.length && details < 2; i++) {
      const candidate = ranked[i], closeTitle = titleKey(primaryBookTitle(candidate.book.name)) === titleKey(primaryBookTitle(target.name));
      if (candidate.match !== 'unverified' && !(closeTitle && !candidate.book.author.trim())) continue;
      details++;
      onStage?.('detail');
      try { const detailed = await request<LibraryBook>(source, 'detail', { book: candidate.book, resolveIdentity: true }, sourceSignal); detailCache.set(candidate.book.bookUrl, detailed); ranked[i] = catalogCandidate(target, { ...detailed, sourceId: source.id, sourceName: source.bookSourceName, catalog: undefined }); }
      catch { if (explicitCancellation(signal)) signal.throwIfAborted(); detailWarning = true; }
    }
    // Check actual TOCs, not advertised latest-chapter strings. Keep unknown counts internal.
    let inspected = 0;
    for (let i = 0; i < ranked.length && inspected < 2; i++) {
      const candidate = ranked[i]; if (!relatedTitle(candidate.book.name, term)) continue;
      inspected++;
      try {
        onStage?.('detail');
        const detailed = detailCache.get(candidate.book.bookUrl) || await request<LibraryBook>(source, 'detail', { book: candidate.book, resolveIdentity: true }, sourceSignal);
        ranked[i] = catalogCandidate(target, { ...detailed, sourceId: source.id, sourceName: source.bookSourceName, catalog: undefined });
        onStage?.('chapters');
        const chapters = await request<BookChapter[]>(source, 'chapters', { book: ranked[i].book }, sourceSignal);
        if (!Array.isArray(chapters)) throw new Error('Invalid chapter list');
        ranked[i].chapterCount = new Set(chapters.filter(c => !c.volume && typeof c.title === 'string' && c.title.trim() && publicBookUrl(c.url)).map(c => c.url)).size;
      } catch { if (explicitCancellation(signal)) signal.throwIfAborted(); detailWarning = true; }
    }
    report.candidates = ranked; report.status = ranked.some(c => c.match === 'verified' && c.chapterCount) ? 'matched' : rows.length ? 'review' : 'empty';
    if (detailWarning) report.message = '部分书籍资料或目录未能读取';
    return report;
  } catch (error) {
    if (explicitCancellation(signal)) signal.throwIfAborted();
    const timeout = sourceSignal.aborted && sourceSignal.reason?.name === 'TimeoutError';
    return { ...report, status: timeout ? 'timeout' : 'failed', message: lookupFailure(error, timeout) };
  }
}
export async function findCatalogVersions(target: LibraryBook, sources: BookSource[], signal: AbortSignal, request = lookupBookApi, options: { keyword?: string; onProgress?: (progress: CatalogLookupProgress) => void } = {}): Promise<CatalogLookupResult> {
  const limited = sources.filter(source => source.enabled && (source.bookSourceType === 2) === (target.contentType === 'comic')).slice(0, 24), reports = limited.map(s => reportFor(s, options.keyword ?? target.name)); let checked = 0;
  const progress: CatalogLookupProgress['sources'] = limited.map(s => ({ sourceId: s.id, sourceName: s.bookSourceName, stage: 'queued' }));
  const notify = () => { if (!signal.aborted) options.onProgress?.({ completed: checked, total: limited.length, sources: progress.map(s => ({ ...s })) }); };
  signal.throwIfAborted(); notify();
  for (let at = 0; at < limited.length; at += 3) {
    if (explicitCancellation(signal)) signal.throwIfAborted(); if (signal.aborted) break;
    await Promise.all(limited.slice(at, at + 3).map(async (source, offset) => {
      const index = at + offset;
      const report = await queryCatalogSource(target, source, signal, request, options.keyword, stage => { progress[index] = { ...progress[index], stage }; notify(); });
      reports[index] = report; checked++;
      progress[index] = { ...progress[index], stage: 'done', status: report.status, count: report.candidates.filter(c => !!c.chapterCount).length }; notify();
    }));
  }
  if (explicitCancellation(signal)) signal.throwIfAborted();
  const versions = reports.flatMap(r => r.candidates.filter(c => !!c.chapterCount && (c.match === 'verified' || c.match === 'unverified')).map(c => ({ book: c.book, verified: c.match === 'verified', chapterCount: c.chapterCount })));
  return { versions: [...new Map(versions.map(v => [`${v.book.sourceId}:${v.book.bookUrl}`, v])).values()].sort((a, b) => Number(b.verified) - Number(a.verified) || b.chapterCount! - a.chapterCount!), reports, checked, errors: reports.filter(r => r.status === 'failed' || r.status === 'timeout').length, timedOut: signal.aborted && signal.reason?.name === 'TimeoutError' };
}
