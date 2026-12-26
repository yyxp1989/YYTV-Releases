import type { LibraryCacheRecord, LibraryCacheBody, LibraryCacheSettings, LibraryDownload } from './local-media-types';
import Dexie, { type EntityTable } from 'dexie';
import type { BookContentType, BookSource, LibraryBook, SavedBook, BookProgress, ReaderPreferences, LibraryBackup, BookSourceHealth, BookSourceGroup } from './types';
import { bookHash, migrateBookShelf, mergeBookSources, object, publicBookUrl } from './sources';
import { sourceFingerprint } from './source-health';
import { INDIVIDUAL_BOOK_GROUP, individualBookGroup, subscriptionName } from './source-groups';
import { catalogOnly } from './catalog-model';
import { sourceContentType, validComicPosition } from './comics';

const READING_JOURNAL = 'yytv-library-reading-resume';
export const sameBookLocation = (a: LibraryBook, b: LibraryBook): boolean => a.sourceId === b.sourceId && a.bookUrl === b.bookUrl;
/** Synchronous last-position journal covers reload/OS termination before IndexedDB finishes. */
export function journalBookProgress(book: LibraryBook, progress: BookProgress): void {
  if (typeof localStorage !== 'undefined') localStorage.setItem(READING_JOURNAL, JSON.stringify({ id: book.id, sourceId: book.sourceId, bookUrl: book.bookUrl, progress }));
}
export function recoverBookProgress(book: SavedBook): BookProgress | undefined {
  if (typeof localStorage === 'undefined') return book.progress;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(READING_JOURNAL) || 'null');
    if (!object(value) || value.id !== book.id || value.sourceId !== book.sourceId || value.bookUrl !== undefined && value.bookUrl !== book.bookUrl || !object(value.progress)) return book.progress;
    const p = value.progress;
    if (!publicBookUrl(p.chapterUrl) || typeof p.chapterTitle !== 'string' || !Number.isInteger(p.chapterIndex) || Number(p.chapterIndex) < 0 || typeof p.offset !== 'number' || p.offset < 0 || p.offset > 1 || !Number.isFinite(p.updatedAt) || !validComicPosition(p) || Number(p.updatedAt) <= (book.progress?.updatedAt || 0) || p.characterOffset !== undefined && (!Number.isInteger(p.characterOffset) || Number(p.characterOffset) < 0 || Number(p.characterOffset) > 500000)) return book.progress;
    return p as unknown as BookProgress;
  } catch { return book.progress; }
}

/** Separate database: older YYTV versions keep opening their existing video schema. */
export const libraryDB = new Dexie('yytv-library') as Dexie & {
  mediaCache: EntityTable<LibraryCacheRecord, 'id'>;
  mediaBodies: EntityTable<LibraryCacheBody, 'id'>;
  mediaSettings: EntityTable<LibraryCacheSettings, 'kind'>;
  downloads: EntityTable<LibraryDownload, 'id'>;
  sources: EntityTable<BookSource, 'id'>;
  books: EntityTable<SavedBook, 'id'>;
  preferences: EntityTable<{ id: string; value: ReaderPreferences }, 'id'>;
  chapters: EntityTable<{ url: string; sourceId: string; content: string; savedAt: number }, 'url'>;
  sourceHealth: EntityTable<BookSourceHealth, 'sourceId'>;
  sourceGroups: EntityTable<BookSourceGroup, 'id'>;
};
libraryDB.version(1).stores({ sources: 'id, enabled', books: 'id, updatedAt, addedAt', preferences: 'id', chapters: 'url, sourceId, savedAt' });
libraryDB.version(2).stores({ sourceHealth: 'sourceId, checkedAt, status' });
libraryDB.version(3).stores({ sourceGroups: 'id, kind, updatedAt' }).upgrade(async tx => {
  const ids = await tx.table('sources').toCollection().primaryKeys();
  await tx.table('sourceGroups').put(individualBookGroup(ids as string[]));
});

// Additive migration: existing source, shelf, book and progress tables are unchanged.
libraryDB.version(4).stores({ mediaCache: 'id, bookKey, kind, accessedAt', mediaBodies: 'id', mediaSettings: 'kind', downloads: 'id, status, updatedAt' });

// Data-only change: keep the schema readable by the previous client. An interrupted
// transaction rolls back and can retry on open. Removing the old flag prevents re-adding removed books.
libraryDB.on('ready', async () => {
  await libraryDB.books.filter(book => 'followed' in book).modify((book, ctx) => {
    ctx.value = migrateBookShelf(book);
  });
}, true);

export async function saveSourceHealth(source: BookSource, health: BookSourceHealth): Promise<boolean> {
  return libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceHealth, async () => {
    if (health.sourceId !== source.id || !Number.isFinite(health.checkedAt)) return false;
    const current = await libraryDB.sources.get(source.id);
    if (!current || sourceFingerprint(current) !== health.fingerprint || sourceFingerprint(source) !== health.fingerprint) return false;
    const before = await libraryDB.sourceHealth.get(source.id);
    if (before && before.checkedAt > health.checkedAt) return false;
    await libraryDB.sourceHealth.put(health); return true;
  });
}
export async function removeBookSources(ids: string[], groupId?: string): Promise<void> {
  await libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceHealth, libraryDB.sourceGroups, async () => {
    const removed = new Set(ids);
    if (groupId) {
      const group = await libraryDB.sourceGroups.get(groupId);
      if (group) await libraryDB.sourceGroups.update(groupId, { sourceIds: group.sourceIds.filter(id => !removed.has(id)), ...(group.excludedSourceIds ? { excludedSourceIds: group.excludedSourceIds.filter(id => !removed.has(id)) } : {}), ...(group.acceptedSourceIds ? { acceptedSourceIds: group.acceptedSourceIds.filter(id => !removed.has(id)) } : {}), updatedAt: Date.now() });
      const retained = new Set((await libraryDB.sourceGroups.toArray()).flatMap(g => g.sourceIds));
      ids = ids.filter(id => !retained.has(id));
    } else await libraryDB.sourceGroups.toCollection().modify(group => { group.sourceIds = group.sourceIds.filter(id => !removed.has(id)); if (group.excludedSourceIds) group.excludedSourceIds = group.excludedSourceIds.filter(id => !removed.has(id)); if (group.acceptedSourceIds) group.acceptedSourceIds = group.acceptedSourceIds.filter(id => !removed.has(id)); });
    await libraryDB.sources.bulkDelete(ids); await libraryDB.sourceHealth.bulkDelete(ids);
  });
}

async function assignIndividual(ids: string[]) {
  if (!ids.length) return;
  const group = await libraryDB.sourceGroups.get(INDIVIDUAL_BOOK_GROUP) || individualBookGroup([]);
  await libraryDB.sourceGroups.put({ ...group, sourceIds: [...new Set([...group.sourceIds, ...ids])], updatedAt: Date.now() });
}
export async function importBookSources(incoming: BookSource[], individual = false): Promise<void> {
  await libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceGroups, async () => {
    await libraryDB.sources.bulkPut(mergeBookSources(await libraryDB.sources.toArray(), incoming));
    const assigned = new Set((await libraryDB.sourceGroups.toArray()).flatMap(g => g.sourceIds));
    await assignIndividual(incoming.filter(s => individual || !assigned.has(s.id)).map(s => s.id));
  });
}
export interface BookSubscriptionDraft { id?: string; name: string; url?: string }
export async function importBookSubscription(incoming: BookSource[], draft: BookSubscriptionDraft, allowEmpty = false): Promise<string> {
  const name = subscriptionName(draft.name), url = draft.url ? publicBookUrl(draft.url) : undefined;
  if (draft.url && !url) throw new Error('请输入有效的订阅地址');
  if (!incoming.length && !allowEmpty) throw new Error('订阅中没有可导入的书源');
  return libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceGroups, async () => {
    const groups = await libraryDB.sourceGroups.toArray();
    const before = draft.id ? groups.find(g => g.id === draft.id && g.kind === 'subscription') : url ? groups.find(g => g.kind === 'subscription' && g.url === url) : undefined;
    if (draft.id && !before) throw new Error('该订阅已移除，请重新添加');
    if (groups.some(g => g.kind === 'subscription' && g.id !== before?.id && (g.name === name || url && g.url === url))) throw new Error('订阅名称或地址已存在');
    const now = Date.now(), id = before?.id || `book-subscription-${url ? bookHash(url) : crypto.randomUUID()}`;
    if (!before && groups.length >= 1000) throw new Error('最多保存 1000 个书源分组');
    await libraryDB.sources.bulkPut(mergeBookSources(await libraryDB.sources.toArray(), incoming));
    await libraryDB.sourceGroups.put({ id, kind: 'subscription', name, url, sourceIds: [...new Set([...(before?.sourceIds || []), ...incoming.map(s => s.id)])], ...(before?.excludedSourceIds ? { excludedSourceIds: before.excludedSourceIds } : {}), ...(before?.acceptedSourceIds ? { acceptedSourceIds: before.acceptedSourceIds } : {}), createdAt: before?.createdAt || now, updatedAt: now, fetchedAt: now });
    return id;
  });
}
export async function renameBookSubscription(id: string, value: string): Promise<void> {
  const name = subscriptionName(value);
  await libraryDB.transaction('rw', libraryDB.sourceGroups, async () => {
    const group = await libraryDB.sourceGroups.get(id); if (!group || group.kind !== 'subscription') throw new Error('该订阅已移除');
    if ((await libraryDB.sourceGroups.toArray()).some(g => g.kind === 'subscription' && g.id !== id && g.name === name)) throw new Error('订阅名称已存在');
    await libraryDB.sourceGroups.update(id, { name, updatedAt: Date.now() });
  });
}
export async function removeBookSubscription(id: string, contentType?: BookContentType): Promise<{ removed: number; shared: number }> {
  return libraryDB.transaction('rw', libraryDB.sources, libraryDB.sourceGroups, libraryDB.sourceHealth, async () => {
    const group = await libraryDB.sourceGroups.get(id); if (!group || group.kind !== 'subscription') return { removed: 0, shared: 0 };
    const groupSources = (await libraryDB.sources.bulkGet(group.sourceIds)).filter((s): s is BookSource => !!s);
    const members = [...new Set(groupSources.filter(s => !contentType || sourceContentType(s) === contentType).map(s => s.id))];
    const targetIds = new Set(members), retained = group.sourceIds.filter(id => !targetIds.has(id));
    if (contentType && retained.length) await libraryDB.sourceGroups.update(id, { sourceIds: retained, excludedSourceIds: group.excludedSourceIds?.filter(id => !targetIds.has(id)), acceptedSourceIds: group.acceptedSourceIds?.filter(id => !targetIds.has(id)), updatedAt: Date.now() });
    else await libraryDB.sourceGroups.delete(id);
    const remaining = await libraryDB.sourceGroups.toArray();
    const assigned = new Set(remaining.filter(g => g.kind === 'subscription').flatMap(g => g.sourceIds));
    const removed = members.filter(id => !assigned.has(id));
    // A previous manual import must not turn group removal into a hidden transfer to
    // independent sources. Preserve only references from other subscriptions.
    const removedIds = new Set(removed);
    for (const independent of remaining.filter(g => g.kind === 'individual')) {
      await libraryDB.sourceGroups.update(independent.id, { sourceIds: independent.sourceIds.filter(id => !removedIds.has(id)), updatedAt: Date.now() });
    }
    await libraryDB.sources.bulkDelete(removed);
    await libraryDB.sourceHealth.bulkDelete(removed);
    return { removed: removed.length, shared: members.length - removed.length };
  });
}
export async function saveLibraryBook(book: LibraryBook, patch: Partial<SavedBook> = {}): Promise<SavedBook> {
  return libraryDB.transaction('rw', libraryDB.books, async () => {
    const before = await libraryDB.books.get(book.id);
    // A shelf action must not roll back a later source or metadata update.
    if (before && Object.keys(patch).length && Object.keys(patch).every(key => ['onShelf', 'shelvedAt', 'dismissedAt'].includes(key))) book = before;
    // Only copy metadata: an old SavedBook must never overwrite a newer shelf or progress edit.
    const location = catalogOnly(book) && before && !catalogOnly(before) ? before : book;
    const metadata: LibraryBook = { contentType: book.contentType || before?.contentType, id: book.id, name: book.name, author: book.author, cover: book.cover || before?.cover || '', intro: book.intro || before?.intro || '', kind: book.kind || before?.kind || '', wordCount: location.wordCount, latestChapter: location.latestChapter, status: location.status, sourceId: location.sourceId, sourceName: location.sourceName, bookUrl: location.bookUrl, tocUrl: location.tocUrl, alternatives: location.alternatives, catalog: book.catalog || before?.catalog, isbn: book.isbn || before?.isbn, publisher: book.publisher || before?.publisher, translator: book.translator || before?.translator };
    const result: SavedBook = { ...metadata, addedAt: Date.now(), ...before, ...metadata, ...patch, updatedAt: Date.now() };
    await libraryDB.books.put(result); return result;
  });
}
export async function saveBookProgress(book: LibraryBook, progress: BookProgress): Promise<void> {
  const applied = await libraryDB.transaction('rw', libraryDB.books, async () => {
    const before = await libraryDB.books.get(book.id);
    if (before && (!sameBookLocation(before, book) || before.progress && before.progress.updatedAt > progress.updatedAt)) return false;
    if (before) await libraryDB.books.update(book.id, { progress, unread: false, dismissedAt: undefined, updatedAt: Date.now() });
    else await saveLibraryBook(book, { progress, unread: false, dismissedAt: undefined });
    return true;
  });
  if (applied) clearBookProgressJournal(book, progress);
}
export function clearBookProgressJournal(book: LibraryBook, progress: BookProgress) {
  if (typeof localStorage !== 'undefined') {
    try { const value = JSON.parse(localStorage.getItem(READING_JOURNAL) || 'null'); if (value?.id === book.id && value.sourceId === book.sourceId && (value.bookUrl === undefined || value.bookUrl === book.bookUrl) && value.progress.updatedAt <= progress.updatedAt) localStorage.removeItem(READING_JOURNAL); } catch { /* Leave unrecognized journals untouched. */ }
  }
}
/** Commit an explicit source/position choice only while its original reading state is current. */
export async function switchBookSource(expected: SavedBook, target: LibraryBook, progress: BookProgress, signal: AbortSignal): Promise<SavedBook> {
  const updated = await libraryDB.transaction('rw', libraryDB.books, async () => {
    signal.throwIfAborted();
    const current = await libraryDB.books.get(expected.id);
    signal.throwIfAborted();
    if (!current || target.id !== expected.id || !sameBookLocation(current, expected) || current.progress?.updatedAt !== expected.progress?.updatedAt) throw new Error('阅读来源或进度已变化，请重新查找书源');
    const result = await saveLibraryBook(target, { progress });
    signal.throwIfAborted();
    return result;
  });
  if (typeof localStorage !== 'undefined') try {
    const journal = JSON.parse(localStorage.getItem(READING_JOURNAL) || 'null');
    if (journal?.id === expected.id && journal.sourceId === expected.sourceId && (journal.bookUrl === undefined || journal.bookUrl === expected.bookUrl)) localStorage.removeItem(READING_JOURNAL);
  } catch { /* Optional recovery journal; IndexedDB already committed. */ }
  return updated;
}
export async function exportLibrary(): Promise<LibraryBackup> {
  return libraryDB.transaction('r', libraryDB.sources, libraryDB.books, libraryDB.preferences, libraryDB.sourceGroups, async () => ({ sources: await libraryDB.sources.toArray(), books: await libraryDB.books.toArray(), preferences: (await libraryDB.preferences.get('reader'))?.value, sourceGroups: await libraryDB.sourceGroups.toArray() }));
}
function mergeBackupGroup(before: BookSourceGroup, incoming: BookSourceGroup): BookSourceGroup {
  const latest = before.updatedAt >= incoming.updatedAt ? before : incoming;
  const sourceIds = [...new Set([...before.sourceIds, ...incoming.sourceIds])];
  const result = { ...latest, id: before.id, sourceIds };
  // Equivalent subscriptions on another device may have different local IDs.
  // Keep this device's identity while merging the decisions of each member.
  if (before.id !== incoming.id) { result.name = before.name; result.url = before.url; }
  if (before.kind === 'subscription') {
    const oldIds = new Set(before.sourceIds), newIds = new Set(incoming.sourceIds);
    const oldExcluded = new Set(before.excludedSourceIds), newExcluded = new Set(incoming.excludedSourceIds);
    const oldAccepted = new Set(before.acceptedSourceIds), newAccepted = new Set(incoming.acceptedSourceIds);
    const usesOld = (id: string) => oldIds.has(id) && (!newIds.has(id) || latest === before);
    result.excludedSourceIds = sourceIds.filter(id => (usesOld(id) ? oldExcluded : newExcluded).has(id));
    result.acceptedSourceIds = sourceIds.filter(id => (usesOld(id) ? oldAccepted : newAccepted).has(id));
  }
  return result;
}
export async function importLibrary(backup: LibraryBackup): Promise<void> {
  await libraryDB.transaction('rw', libraryDB.sources, libraryDB.books, libraryDB.preferences, libraryDB.sourceGroups, async () => {
    await libraryDB.sources.bulkPut(mergeBookSources(await libraryDB.sources.toArray(), backup.sources));
    for (const group of backup.sourceGroups || []) {
      const before = await libraryDB.sourceGroups.get(group.id);
      const other = group.kind === 'subscription' ? (await libraryDB.sourceGroups.toArray()).find(g => g.kind === 'subscription' && g.id !== group.id && (g.name === group.name || group.url && g.url === group.url)) : undefined;
      if (other) { await libraryDB.sourceGroups.put(mergeBackupGroup(other, group)); continue; }
      await libraryDB.sourceGroups.put(before ? mergeBackupGroup(before, group) : group);
    }
    const assigned = new Set((await libraryDB.sourceGroups.toArray()).flatMap(g => g.sourceIds));
    await assignIndividual((await libraryDB.sources.toCollection().primaryKeys()).filter(id => !assigned.has(String(id))) as string[]);
    for (const incoming of backup.books) {
      const row = migrateBookShelf(incoming);
      const before = await libraryDB.books.get(row.id);
      if (!before) { await libraryDB.books.put(row); continue; }
      const latest = row.updatedAt > before.updatedAt ? row : before;
      const position = !before.progress ? row : !row.progress ? before : row.progress.updatedAt > before.progress.updatedAt ? row : before;
      const owner = row.progress || before.progress ? position : latest;
      // Merge membership independently of the newest reading snapshot and its source.
      const shelf = before.onShelf ? before : row.onShelf ? row : undefined;
      await libraryDB.books.put({ ...row, ...before, ...latest, ...(shelf && { onShelf: true, shelvedAt: shelf.shelvedAt }), ...(sameBookLocation(row, before) ? {} : { sourceId: owner.sourceId, sourceName: owner.sourceName, bookUrl: owner.bookUrl, tocUrl: owner.tocUrl, alternatives: owner.alternatives, latestChapter: owner.latestChapter, wordCount: owner.wordCount, checkedAt: owner.checkedAt, updateAttemptAt: owner.updateAttemptAt, checkError: owner.checkError }), progress: owner.progress });
    }
    if (backup.preferences) await libraryDB.preferences.put({ id: 'reader', value: backup.preferences });
  });
}
