'use client';

import { useMemo } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../auth';
import { checkBookUpdates } from '@/lib/books/book-updates';
import { setBookOnShelf } from '@/lib/books/shelf-actions';
import { activeBookSources } from '@/lib/books/source-groups';
import { clearBookProgressJournal, libraryDB, saveBookProgress, saveLibraryBook, switchBookSource } from '@/lib/books/storage';
import type { LanReadingChange, LanReadingLibrary, LanReadingResult } from '@/lib/books/lan-reading-types';
import type { BookProgress, LibraryBook, SavedBook } from '@/lib/books/types';

const readingKey = ['lan-reading-library'] as const;
const readingQuery = {
  queryKey: readingKey,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<LanReadingLibrary> => {
    const response = await fetch('/api/lan/reading', { signal });
    if (response.status === 401) window.dispatchEvent(new CustomEvent('libretv:unauthorized'));
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '暂时无法读取 Mac 上的图书馆');
    return data;
  },
  staleTime: 3000,
};

function useSharedReading(watch: boolean, needed = true) {
  const { lanCategories, verified, checked } = useAuth();
  const shared = lanCategories !== undefined;
  const query = useQuery({
    ...readingQuery,
    enabled: needed && verified && lanCategories?.includes('library') === true,
    refetchInterval: watch ? 10_000 : false,
    refetchOnWindowFocus: watch,
  });
  return { checked, shared, data: verified ? query.data : undefined, error: verified ? query.error : null, retry: query.refetch };
}

async function localSources() {
  const [sources, groups] = await Promise.all([libraryDB.sources.toArray(), libraryDB.sourceGroups.toArray()]);
  return activeBookSources(sources, groups);
}

export function useReadingSources() {
  const { checked, shared, data, error, retry } = useSharedReading(false);
  const local = useLiveQuery(() => checked && !shared ? localSources() : undefined, [checked, shared]);
  return { sources: shared ? data?.sources : local, shared, error, retry };
}

export function useReadingBooks(watch = false, needed = true) {
  const { checked, shared, data } = useSharedReading(watch, needed);
  const local = useLiveQuery(async () => checked && !shared && needed ? libraryDB.books.toArray() : undefined, [checked, shared, needed]);
  return shared ? data?.books : local;
}

export function useReadingBook(id: string, watch = false) {
  const { checked, shared, data } = useSharedReading(watch);
  const local = useLiveQuery(() => checked && !shared ? libraryDB.books.get(id) : undefined, [checked, shared, id]);
  return shared ? data?.books.find(book => book.id === id) : local;
}

async function changeReading(client: QueryClient, change: LanReadingChange, signal?: AbortSignal) {
  const body = JSON.stringify(change);
  const response = await fetch('/api/lan/reading', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal,
    keepalive: change.action === 'progress' && new TextEncoder().encode(body).length < 60 * 1024,
  });
  if (response.status === 401) window.dispatchEvent(new CustomEvent('libretv:unauthorized'));
  const result: LanReadingResult = await response.json();
  if (!response.ok) throw new Error(result.error || '图书馆资料保存失败');
  const { book } = result;
  if (book) {
    await client.cancelQueries({ queryKey: readingKey });
    client.setQueryData<LanReadingLibrary>(readingKey, current => {
      if (!current) return current;
      const previous = current.books.find(row => row.id === book.id);
      if (previous && previous.updatedAt > book.updatedAt) return current;
      return { ...current, books: previous ? current.books.map(row => row.id === book.id ? book : row) : [...current.books, book] };
    });
    if (change.action !== 'progress') void client.invalidateQueries({ queryKey: readingKey });
  }
  return result;
}

export function useReadingActions() {
  const { checked, lanCategories } = useAuth();
  const shared = lanCategories !== undefined;
  const client = useQueryClient();
  return useMemo(() => {
    const snapshot = () => client.fetchQuery(readingQuery);
    const change = (input: LanReadingChange, signal?: AbortSignal) => changeReading(client, input, signal);
    return {
      ready: checked, shared,
      getBook: async (id: string) => shared ? (await snapshot()).books.find(book => book.id === id) : libraryDB.books.get(id),
      getSource: async (id: string) => shared ? (await snapshot()).sources.find(source => source.id === id) : libraryDB.sources.get(id),
      getSources: async () => shared ? (await snapshot()).sources : localSources(),
      follow: async (book: LibraryBook, followed: boolean) => shared ? change({ action: 'follow', book, followed }) : saveLibraryBook(book, { followed }),
      shelf: async (book: LibraryBook, onShelf: boolean, removeFromFollows = false) => shared
        ? change({ action: 'shelf', book, onShelf, removeFromFollows }) : setBookOnShelf(book, onShelf, { removeFromFollows }),
      dismiss: async (book: LibraryBook) => shared ? change({ action: 'dismiss', book }) : saveLibraryBook(book, { dismissedAt: Date.now() }),
      open: async (book: LibraryBook, progress?: BookProgress, expected?: SavedBook) => shared
        ? change({ action: 'open', book, progress, expected }) : saveLibraryBook(book, progress ? { progress } : {}),
      progress: async (book: LibraryBook, progress: BookProgress) => {
        if (!shared) return saveBookProgress(book, progress);
        const { id, sourceId, bookUrl } = book;
        await change({ action: 'progress', book: { id, sourceId, bookUrl }, progress });
        clearBookProgressJournal(book, progress);
      },
      switchSource: async (expected: SavedBook, book: LibraryBook, progress: BookProgress, signal: AbortSignal) => {
        if (!shared) return switchBookSource(expected, book, progress, signal);
        const result = await change({ action: 'switch', book, progress, expected }, signal);
        if (!result.book) throw new Error('阅读来源保存失败');
        return result.book;
      },
      checkUpdates: async () => {
        if (shared) {
          await change({ action: 'check' });
          return 'Mac 正在查询书架更新';
        }
        const result = await checkBookUpdates({ scope: 'shelf', force: true });
        return `已查询 ${result.checked} 本连载作品${result.errors ? ` · ${result.errors} 本暂未完成，可稍后重试` : ''}`;
      },
    };
  }, [checked, client, shared]);
}
