import { expect, it, vi } from 'vitest';
import type { CatalogLookupProgress } from './catalog-lookup';
import { catalogBookOptions, findCatalogVersions, independentReadingCandidate, queryCatalogSource } from './catalog-lookup';
import { asCatalogBook } from './catalog-model';
import { parseBookSources } from './sources';
import type { BookChapter, BookSource, LibraryBook } from './types';
const sources = parseBookSources(JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ bookSourceName: `源${i}`, bookSourceUrl: `https://b${i}.example/`, ruleSearch: {} })))).sources;
const target = asCatalogBook('山海来信', '林川', { provider: 'fanqie', itemId: '123', kind: 'web', url: 'https://fanqienovel.com/page/123' });
const row = (source: BookSource, fields: Partial<LibraryBook> = {}): LibraryBook => ({ ...target, sourceId: source.id, sourceName: source.bookSourceName, bookUrl: source.bookSourceUrl + 'read', catalog: undefined, ...fields });
const toc = (source: BookSource, n = 1): BookChapter[] => Array.from({ length: n }, (_, index) => ({ title: `第${index + 1}章`, url: source.bookSourceUrl + 'chapter/' + index, index }));
function mockRequest(search: (source: BookSource, keyword: string, signal: AbortSignal) => Promise<LibraryBook[]>, detail: (book: LibraryBook) => Promise<LibraryBook> = async book => book, chapters: (source: BookSource) => Promise<BookChapter[]> = async source => toc(source)) {
  return vi.fn(async (source: BookSource, action: string, data: Record<string, unknown>, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (action === 'search') return search(source, String(data.keyword), signal);
    if (action === 'detail') return detail(data.book as LibraryBook);
    if (action === 'chapters') return chapters(source);
    throw new Error('Unexpected action');
  });
}
it('uses batches of at most three and keeps source priority when confirmed chapter counts tie', async () => {
  let active = 0, peak = 0;
  const request = mockRequest(async source => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; return [row(source)]; });
  const result = await findCatalogVersions(target, sources, AbortSignal.timeout(1000), request as never);
  expect(peak).toBe(3); expect(result.checked).toBe(6); expect(result.versions).toHaveLength(6); expect(result.versions[0].book.sourceId).toBe(sources[0].id);
});
it('automatically prefers more confirmed chapters even when the better source arrives in a later batch', async () => {
  const request = mockRequest(async source => [row(source)], undefined, async source => toc(source, source.id === sources[5].id ? 8 : 3));
  const result = await findCatalogVersions(target, sources, AbortSignal.timeout(1000), request as never);
  expect(result.versions[0]).toMatchObject({ chapterCount: 8, book: { sourceId: sources[5].id }, verified: true });
});
it('keeps searching after failures and refuses unrelated titles or authors for automatic selection', async () => {
  const request = mockRequest(async source => { if (source.id === sources[0].id) throw new Error('offline'); return [row(source, { author: source.id === sources[3].id ? target.author : '另一作者' })]; });
  const result = await findCatalogVersions(target, sources, AbortSignal.timeout(1000), request as never);
  expect(result).toMatchObject({ errors: 1, checked: 6 }); expect(result.versions).toHaveLength(1);
});
it('verifies publication identity before accepting a reading edition and leaves unknown ISBNs manual', async () => {
  const publication: LibraryBook = { ...target, catalog: { provider: 'douban', itemId: '123', kind: 'publication', url: 'https://book.douban.com/subject/123/', isbn: '9781234567897' } };
  const request = mockRequest(async source => [row(source)], async book => ({ ...book, isbn: '9781234567897' }));
  expect((await findCatalogVersions(publication, sources.slice(0, 1), AbortSignal.timeout(1000), request as never)).versions[0].verified).toBe(true);
  const missing = mockRequest(async source => [row(source)]);
  expect((await findCatalogVersions(publication, sources.slice(0, 1), AbortSignal.timeout(1000), missing as never)).versions[0].verified).toBe(false);
});
it('does not turn cancellation into an empty successful version list', async () => {
  const controller = new AbortController(); controller.abort(); const request = vi.fn();
  await expect(findCatalogVersions(target, sources, controller.signal, request as never)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
});
it('retains raw diagnostic outcomes internally without displaying empty, failed or unrelated sources', async () => {
  const request = mockRequest(async source => { if (source.id === sources[1].id) return []; if (source.id === sources[2].id) throw new Error('HTTP 403'); return [row(source, { name: '毫不相关的书' })]; });
  const result = await findCatalogVersions(target, sources.slice(0, 3), AbortSignal.timeout(1000), request as never);
  expect(result.reports.map(r => r.status)).toEqual(['review', 'empty', 'failed']); expect(result.reports[0].candidates).toHaveLength(1);
  expect(catalogBookOptions(result.reports, target.name)).toEqual([]); expect(result.errors).toBe(1);
});
it('retries an automatic publication subtitle without pretending the returned edition matches', async () => {
  const publication = { ...target, name: '山海来信：写给远方的信', catalog: { provider: 'douban', kind: 'publication', itemId: '123', url: 'https://book.douban.com/subject/123/' } } as LibraryBook;
  const request = mockRequest(async (source, keyword) => keyword === publication.name ? [] : [row(source)]);
  const result = await findCatalogVersions(publication, sources.slice(0, 1), AbortSignal.timeout(1000), request as never);
  expect(result.reports[0].queries).toEqual([publication.name, '山海来信']); expect(result.reports[0].candidates[0].match).toBe('title'); expect(result.versions).toHaveLength(0);
});
it('can confirm an author supplied only on the detail page and explicitly requests candidate identity resolution', async () => {
  const request = mockRequest(async source => [row(source, { author: '' })], async book => ({ ...book, author: target.author }));
  const result = await findCatalogVersions(target, sources.slice(0, 1), AbortSignal.timeout(1000), request as never);
  expect(result.versions[0].verified).toBe(true); expect(request.mock.calls.find(c => c[1] === 'detail')?.[2]).toMatchObject({ resolveIdentity: true });
});
it('retains completed sources when the overall deadline expires', async () => {
  const controller = new AbortController();
  const request = mockRequest(async (source, _keyword, signal) => source.id === sources[0].id ? [row(source, { author: '另一作者' })] : new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const timer = setTimeout(() => controller.abort(new DOMException('deadline', 'TimeoutError')), 20);
  const result = await findCatalogVersions(target, sources.slice(0, 3), controller.signal, request as never); clearTimeout(timer);
  expect(result).toMatchObject({ timedOut: true, checked: 3, errors: 2 }); expect(result.reports.map(r => r.status)).toEqual(['review', 'timeout', 'timeout']); expect(catalogBookOptions(result.reports, target.name)).toHaveLength(1);
});
it('strips secret query parameters from an internal website reference', async () => {
  const request = mockRequest(async source => [row(source)]);
  const result = await queryCatalogSource(target, { ...sources[0], bookSourceUrl: 'https://b0.example/books?token=private' }, AbortSignal.timeout(1000), request as never, '林川');
  expect(result.keyword).toBe('林川'); expect(result.homeUrl).toBe('https://b0.example/');
});
it('opening another book keeps its own identity instead of borrowing the target edition', () => {
  const candidate = { ...target, name: '另一本书', author: '另一作者', id: 'book-edition-douban-123' };
  const independent = independentReadingCandidate(candidate); expect(independent.catalog).toBeUndefined(); expect(independent.id).not.toBe(target.id); expect(independent.id).not.toBe(candidate.id);
});
it('uses one manual title for every bounded source', async () => {
  const request = mockRequest(async source => [row(source)]);
  const result = await findCatalogVersions(target, sources, AbortSignal.timeout(1000), request as never, { keyword: '山海' });
  expect(result.checked).toBe(6); expect(result.reports.every(r => r.queries.length === 1 && r.queries[0] === '山海')).toBe(true);
});
it('preserves separate reading versions with different chapter counts instead of merging by title and author', async () => {
  const request = mockRequest(async source => [row(source)], undefined, async source => toc(source, source.id === sources[1].id ? 4 : 2));
  const result = await findCatalogVersions(target, sources.slice(0, 3), AbortSignal.timeout(1000), request as never);
  const options = catalogBookOptions(result.reports, target.name);
  expect(options).toHaveLength(3); expect(options.map(b => b.candidates[0].chapterCount)).toEqual([4, 2, 2]); expect(options[0].book.sourceId).toBe(sources[1].id);
  expect(catalogBookOptions(result.reports, '不存在的书')).toEqual([]); expect(catalogBookOptions(result.reports, '《》')).toEqual([]);
});
it('hides failed and empty TOCs from both automatic and manual choices', async () => {
  const request = mockRequest(async source => [row(source)], undefined, async source => { if (source.id === sources[1].id) throw new Error('offline'); return source.id === sources[2].id ? [] : toc(source); });
  const result = await findCatalogVersions(target, sources.slice(0, 3), AbortSignal.timeout(1000), request as never);
  expect(result.versions).toHaveLength(1); expect(catalogBookOptions(result.reports, target.name)).toHaveLength(1);
  expect(result.reports[1].candidates[0].chapterCount).toBeUndefined(); expect(result.reports[2].candidates[0].chapterCount).toBe(0);
});
it('counts distinct readable chapters without counting volume headings or duplicate URLs', async () => {
  const request = mockRequest(async source => [row(source)], undefined, async source => [...toc(source, 2), ...toc(source, 1), { title: '第一卷', url: source.bookSourceUrl + 'volume', index: 3, volume: true }]);
  const result = await findCatalogVersions(target, sources.slice(0, 1), AbortSignal.timeout(1000), request as never);
  expect(result.versions[0].chapterCount).toBe(2);
});
it('reports each source as it completes, with real stages and immutable progress snapshots', async () => {
  const progress: CatalogLookupProgress[] = [];
  const request = mockRequest(async source => { await new Promise(resolve => setTimeout(resolve, source.id === sources[0].id ? 2 : 15)); return [row(source)]; });
  await findCatalogVersions(target, sources.slice(0, 3), AbortSignal.timeout(1000), request as never, { onProgress: value => progress.push(value) });
  expect(progress[0]).toMatchObject({ completed: 0, total: 3 }); expect(progress[0].sources.every(s => s.stage === 'queued')).toBe(true);
  expect(progress.some(p => p.completed === 1 && p.sources.some(s => s.stage === 'search'))).toBe(true);
  expect(progress.some(p => p.sources.some(s => s.stage === 'chapters'))).toBe(true);
  expect(progress.at(-1)).toMatchObject({ completed: 3, total: 3 }); expect(progress.at(-1)!.sources.every(s => s.stage === 'done' && s.status === 'matched')).toBe(true);
});
it('emits no progress after cancellation and does not start later source batches', async () => {
  const controller = new AbortController(), progress: CatalogLookupProgress[] = [];
  const request = mockRequest(async (_source, _keyword, signal) => { controller.abort(); signal.throwIfAborted(); return []; });
  await expect(findCatalogVersions(target, sources, controller.signal, request as never, { onProgress: p => progress.push(p) })).rejects.toThrow();
  expect(progress.every(p => p.completed === 0)).toBe(true); expect(request.mock.calls.length).toBeLessThanOrEqual(3);
});
