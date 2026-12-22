import { libraryDB, saveLibraryBook } from './storage';
import { activeBookSources } from './source-groups';
import { bookApi, bookCatalogRequest } from './client';
import { bookCanCheckUpdates, bookUpdateDue } from './bookshelf';
import { catalogOnly } from './catalog-model';
import type { BookSource, LibraryBook, SavedBook } from './types';

export type BookUpdateScope = 'all' | 'shelf' | 'follows';
export interface BookUpdateResult { checked: number; updated: number; errors: number }
interface BookUpdateOptions { scope?: BookUpdateScope; force?: boolean }
interface BookUpdateDependencies {
  now: () => number;
  sourceDetail: (source: BookSource, book: SavedBook, signal: AbortSignal) => Promise<LibraryBook>;
  catalogDetail: (book: SavedBook, signal: AbortSignal) => Promise<LibraryBook>;
}
const defaults: BookUpdateDependencies = {
  now: () => Date.now(),
  sourceDetail: (source, book, signal) => bookApi(source, 'detail', { book }, signal, { verification: 'silent' }),
  catalogDetail: (book, signal) => bookCatalogRequest(book.catalog!, signal),
};
const running = new Map<string, Promise<BookUpdateResult>>(); let queue = Promise.resolve();
// Legacy follow-only requests are inert: the follow list is a shortlist, not an update subscription.
const inScope = (book: SavedBook, scope: BookUpdateScope) => !!book.onShelf && scope !== 'follows';
/** Persisted per-book due times survive restart. Manual checks use the same serial-only policy. */
export function checkBookUpdates(options: BookUpdateOptions = {}, dependencies: Partial<BookUpdateDependencies> = {}): Promise<BookUpdateResult> {
  const scope = options.scope || 'all', key = `${scope}:${!!options.force}`, existing = running.get(key); if (existing) return existing;
  const deps = { ...defaults, ...dependencies };
  const work = queue.then(async () => {
    const result: BookUpdateResult = { checked: 0, updated: 0, errors: 0 };
    const entries = (await libraryDB.books.toArray()).filter(b => inScope(b, scope) && bookCanCheckUpdates(b) && (options.force || bookUpdateDue(b, deps.now()))).sort((a, b) => (a.updateAttemptAt || a.checkedAt || 0) - (b.updateAttemptAt || b.checkedAt || 0));
    if (!entries.length) return result;
    const sources = activeBookSources(await libraryDB.sources.toArray(), await libraryDB.sourceGroups.toArray()); let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(2, entries.length) }, async () => {
      while (cursor < entries.length) {
        const before = entries[cursor++], attemptAt = deps.now();
        const claimed = await libraryDB.transaction('rw', libraryDB.books, async () => {
          const current = await libraryDB.books.get(before.id);
          if (!current || !inScope(current, scope) || !bookCanCheckUpdates(current) || current.sourceId !== before.sourceId || current.bookUrl !== before.bookUrl || !options.force && !bookUpdateDue(current, attemptAt)) return false;
          await libraryDB.books.update(before.id, { updateAttemptAt: attemptAt }); return true;
        });
        if (!claimed) continue;
        result.checked++;
        try {
          const signal = AbortSignal.timeout(28000), source = sources.find(s => s.id === before.sourceId && s.enabled);
          let detail: LibraryBook;
          if (catalogOnly(before) || !source) {
            if (!['web', 'comic'].includes(before.catalog?.kind || '')) throw new Error('原阅读书源暂不可用');
            detail = await deps.catalogDetail(before, signal);
          } else {
            try { detail = await deps.sourceDetail(source, before, signal); }
            catch (error) { signal.throwIfAborted(); if (!['web', 'comic'].includes(before.catalog?.kind || '')) throw error; detail = await deps.catalogDetail(before, signal); }
          }
          await libraryDB.transaction('rw', libraryDB.books, async () => {
            const current = await libraryDB.books.get(before.id);
            if (!current || !inScope(current, scope) || !bookCanCheckUpdates(current) || current.sourceId !== before.sourceId || current.bookUrl !== before.bookUrl || current.updateAttemptAt !== attemptAt) return;
            const changed = !!(detail.latestChapter && current.latestChapter && detail.latestChapter.trim() !== current.latestChapter.trim());
            // Update metadata only: a platform fallback must not replace the selected reading location.
            await saveLibraryBook({ ...current, cover: current.catalog && !catalogOnly(detail) ? current.cover || detail.cover : detail.cover || current.cover, intro: current.catalog && !catalogOnly(detail) ? current.intro || detail.intro : detail.intro || current.intro, latestChapter: detail.latestChapter || current.latestChapter, status: detail.status || current.status, isbn: detail.isbn || current.isbn, publisher: detail.publisher || current.publisher, translator: detail.translator || current.translator, catalog: current.catalog ? { ...current.catalog, ...detail.catalog } : undefined }, { checkedAt: deps.now(), checkError: undefined, unread: current.unread || changed });
            if (changed) result.updated++;
          });
        } catch {
          result.errors++;
          await libraryDB.transaction('rw', libraryDB.books, async () => { const current = await libraryDB.books.get(before.id); if (current && inScope(current, scope) && current.sourceId === before.sourceId && current.bookUrl === before.bookUrl && current.updateAttemptAt === attemptAt) await libraryDB.books.update(before.id, { checkError: '本次查询未完成，可稍后重试' }); });
        }
      }
    }));
    return result;
  }).finally(() => running.delete(key));
  running.set(key, work); queue = work.then(() => {}, () => {}); return work;
}
