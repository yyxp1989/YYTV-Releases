'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { HongguoCard, HongguoOriginalNovel } from '@/lib/hongguo';
import { bookApi, mapBookSources } from '@/lib/books/client';
import { dramaNovelTitle, matchDramaNovels } from '@/lib/books/drama-novel-match';
import { isComicSource } from '@/lib/books/comics';
import { activeBookSources } from '@/lib/books/source-groups';
import { preferredBookSources } from '@/lib/books/source-health';
import { libraryDB } from '@/lib/books/storage';
import type { LibraryBook } from '@/lib/books/types';

type CatalogCandidate = { book: LibraryBook; linked?: boolean };
type SavedNovel = HongguoOriginalNovel | null | 'automatic';

function savedNovelKey(seriesId: string) {
  return 'yytv:drama-original:' + seriesId;
}

function readSavedNovel(seriesId: string): SavedNovel {
  try {
    const stored = localStorage.getItem(savedNovelKey(seriesId));
    if (stored === null) return 'automatic';
    const value = JSON.parse(stored);
    if (value === null) return null;
    if (typeof value?.title === 'string' && value.title.trim()) {
      return {
        title: value.title.slice(0, 100),
        author: typeof value.author === 'string' ? value.author.slice(0, 300) : undefined,
        fanqieId: typeof value.fanqieId === 'string' && /^\d{10,30}$/.test(value.fanqieId) ? value.fanqieId : undefined,
      };
    }
  } catch { /* Show the automatic result if stored data is unavailable. */ }
  return 'automatic';
}

function toNovel(book: LibraryBook): HongguoOriginalNovel {
  let fanqieId: string | undefined;
  try {
    const url = new URL(book.catalog?.url || book.bookUrl);
    if (url.origin === 'https://fanqienovel.com') fanqieId = /^\/page\/(\d{10,30})\/?$/.exec(url.pathname)?.[1];
  } catch { /* The book can still be found by title and author. */ }
  return { title: book.name, author: book.author, fanqieId };
}

async function discoverNovels(seriesId: string, main: string, signal: AbortSignal) {
  const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  const params = new URLSearchParams({ series: seriesId, q: main.slice(0, 120) });
  const catalogLookup = fetch(`/api/books/original-candidates?${params}`, { signal: lookupSignal }).then(async response => {
    if (!response.ok) throw new Error('原著目录暂不可用');
    return await response.json() as CatalogCandidate[];
  });
  const userLookup = Promise.all([libraryDB.sources.toArray(), libraryDB.sourceGroups.toArray()]).then(async ([sources, groups]) => {
    const selected = preferredBookSources(activeBookSources(sources, groups)
      .filter(source => !isComicSource(source) && source.searchUrl && source.ruleSearch)).slice(0, 4);
    const data = await mapBookSources(selected,
      source => bookApi<LibraryBook[]>(source, 'search', { keyword: main.slice(0, 100), page: 1 }, lookupSignal, { verification: 'silent' }), lookupSignal);
    if (selected.length && data.errors.length === selected.length) throw new Error('阅读书源暂不可用');
    return data.result.flatMap(rows => rows.slice(0, 12).map(book => ({ book })));
  });
  const [catalog, user] = await Promise.allSettled([catalogLookup, userLookup]);
  signal.throwIfAborted();
  const { automatic, candidates } = matchDramaNovels(main, [
    ...(catalog.status === 'fulfilled' ? catalog.value : []),
    ...(user.status === 'fulfilled' ? user.value : []),
  ]);
  if (!candidates.length) {
    if (catalog.status === 'rejected') throw catalog.reason;
    if (user.status === 'rejected') throw user.reason;
  }
  return { automatic: automatic && toNovel(automatic), candidates: candidates.map(toNovel) };
}

export function useDramaNovel(drama: HongguoCard, known: HongguoOriginalNovel | undefined, ready: boolean, choosing: boolean) {
  const client = useQueryClient();
  const seriesId = drama.seriesId;
  const main = dramaNovelTitle(drama.title);
  const bindingKey = ['short-drama-novel-binding', seriesId];
  const binding = useQuery({
    queryKey: bindingKey,
    enabled: !!seriesId,
    queryFn: () => readSavedNovel(seriesId),
    staleTime: 0, refetchOnWindowFocus: false,
  });
  const lookup = useQuery({
    queryKey: ['short-drama-novel-candidates', seriesId, main],
    enabled: !!seriesId && main.length >= 2 && (choosing || (ready && binding.data === 'automatic' && !known)),
    staleTime: 30 * 60 * 1000, gcTime: 60 * 60 * 1000, retry: false, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => discoverNovels(seriesId, main, signal),
  });

  const save = (novel: HongguoOriginalNovel | null) => {
    localStorage.setItem(savedNovelKey(seriesId), JSON.stringify(novel));
    client.setQueryData(bindingKey, novel);
  };
  return {
    novel: binding.data === 'automatic' ? known || lookup.data?.automatic : binding.data ?? undefined,
    unbound: binding.data === null,
    candidates: lookup.data?.candidates || [],
    searching: lookup.isFetching,
    failed: lookup.isError,
    retry: lookup.refetch,
    save,
  };
}
