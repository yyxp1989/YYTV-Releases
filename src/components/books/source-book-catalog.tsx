'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../auth';
import { Icon } from '../icon';
import { BookCard } from './book-card';
import { libraryDB } from '@/lib/books/storage';
import { bookApi, mapBookSources } from '@/lib/books/client';
import { mergeBooks } from '@/lib/books/sources';
import { preferredBookSources } from '@/lib/books/source-health';
import { isComicSource } from '@/lib/books/comics';
import { activeBookSources } from '@/lib/books/source-groups';
import { bookSearchResults } from '@/lib/books/search-results';
import type { LibraryBook, ExploreCategory } from '@/lib/books/types';

export function SourceBookCatalog({ contentType = 'text' }: { contentType?: 'text' | 'comic' }) {
  const comic = contentType === 'comic';
  const router = useRouter(), params = useSearchParams();
  const { verified } = useAuth();
  const sources = useLiveQuery(() => libraryDB.sources.toArray(), []), saved = useLiveQuery(() => libraryDB.books.toArray(), []), groups = useLiveQuery(() => libraryDB.sourceGroups.toArray(), []);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const keyword = (params.get('q') || '').slice(0, 100), author = (params.get('author') || '').slice(0, 300), sourceId = params.get('source') || '', genre = params.get('genre') || '', status = params.get('status') || '', categoryIndex = Math.max(0, Number(params.get('category')) || 0);
  const preferredAuthor = !comic && !author ? (params.get('preferAuthor') || '').slice(0, 300) : '';
  const enabled = useMemo(() => preferredBookSources(groups ? activeBookSources(sources || [], groups).filter(source => isComicSource(source) === comic) : []), [sources, groups, comic]);
  const exploreSource = enabled.find(s => s.id === sourceId) || enabled.find(s => s.enabledExplore !== false && s.exploreUrl && (s.ruleExplore || s.ruleSearch));
  const categories = useQuery({ queryKey: ['book-categories', exploreSource], queryFn: ({ signal }) => bookApi<ExploreCategory[]>(exploreSource!, 'categories', {}, signal), enabled: verified && !!exploreSource, staleTime: 5 * 60 * 1000 });
  const category = categories.data?.[categoryIndex];
  const searchSources = sourceId ? enabled.filter(s => s.id === sourceId) : enabled.slice(0, 24);
  const requestSources = keyword ? searchSources : exploreSource ? [exploreSource] : [];
  const books = useInfiniteQuery({
    queryKey: ['library-books', keyword, requestSources, category?.url], initialPageParam: 1,
    enabled: verified && sources !== undefined && requestSources.length > 0 && (!!keyword || !!category), staleTime: 5 * 60 * 1000,
    queryFn: async ({ pageParam, signal }) => {
      const data = await mapBookSources(requestSources, source => bookApi<LibraryBook[]>(source, keyword ? 'search' : 'explore', { keyword, page: pageParam, ...(keyword ? {} : { url: category?.url }) }, signal, { verification: 'defer' }), signal);
      if (!data.result.length && data.errors.length) throw new Error(data.errors[0]);
      return { items: mergeBooks(data.result.flat()), errors: data.errors };
    },
    getNextPageParam: (last, pages) => {
      const before = new Set(pages.slice(0, -1).flatMap(p => p.items.map(b => b.id)));
      return last.items.some(b => !before.has(b.id)) ? pages.length + 1 : undefined;
    },
  });
  // Keep query pages intact: an unrelated first page must not hide a valid next page.
  const allBooks = useMemo(() => bookSearchResults(mergeBooks(books.data?.pages.flatMap(p => p.items) || []), keyword, author, preferredAuthor), [books.data, keyword, author, preferredAuthor]);
  const genres = [...new Set(allBooks.flatMap(b => b.kind.split(/[,，|/\s]+/)).filter(v => v && !/完结|完本|连载/.test(v)))].slice(0, 40);
  const showStatus = allBooks.some(b => b.status);
  const filtered = allBooks.filter(b => (!genre || b.kind.split(/[,，|/\s]+/).includes(genre)) && (!status || b.status === status));
  const savedMap = new Map((saved || []).map(b => [b.id, b]));
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = books;
  useEffect(() => {
    const node = sentinel.current; if (!node || !filtered.length || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    const observer = new IntersectionObserver(rows => { if (rows.some(r => r.isIntersecting)) void fetchNextPage(); }, { rootMargin: '300px' }); observer.observe(node); return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError, filtered.length]);
  useEffect(() => {
    if (!books.data) return;
    const y = sessionStorage.getItem('yytv-library-scroll'); if (!y) return;
    sessionStorage.removeItem('yytv-library-scroll'); requestAnimationFrame(() => window.scrollTo({ top: Number(y) || 0 }));
  }, [books.data]);
  const change = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    router.push(`/library${next.size ? `?${next}` : ''}`, { scroll: false });
  };
  const sourcePicker = <label className={comic ? 'book-comic-source-switch' : undefined}><span>书源</span><select className="input" aria-label={comic ? '切换漫画源' : '书源'} value={sourceId} onChange={e => change({ source: e.target.value, category: '', genre: '', status: '' })}><option value="">{keyword ? '全部已启用书源' : comic && exploreSource ? `自动选择 · ${exploreSource.bookSourceName}` : '自动选择发现书源'}</option>{enabled.map(s => <option key={s.id} value={s.id}>{s.bookSourceName}</option>)}</select></label>;
  const categoryTabs = !keyword && !!categories.data?.length && <nav className="book-explore-tabs" aria-label="书源发现分类">{categories.data.map((c, i) => <button key={`${i}:${c.title}`} aria-pressed={categoryIndex === i} onClick={() => change({ category: i ? String(i) : '', genre: '', status: '' })}>{c.title}</button>)}</nav>;
  return <section className="book-source-catalog">
    {!!sources?.length && enabled.length > 0 && <section className="book-discover">
      <div className="book-section-heading"><h2>{keyword ? author ? `${author} 的作品` : `“${keyword}”的搜索结果` : comic ? '发现漫画' : '发现书籍'}</h2><span>{allBooks.length > 0 ? `${filtered.length} ${comic ? '部漫画' : '本书籍'}` : ''}</span></div>
      <div className="book-filter-toolbar"><button aria-expanded={filtersOpen} aria-controls="book-filters" onClick={() => setFiltersOpen(v => !v)}><Icon name="filter" />筛选<Icon name="chevronDown" /></button><button type="button" aria-label="重置书籍筛选" title="重置筛选" data-tooltip="重置筛选" onClick={() => change({ ...(!comic ? { source: '' } : {}), genre: '', status: '', category: '' })}><Icon name="undo" /></button>{!!(!comic && sourceId || genre || status) && <span className="book-muted">已应用筛选</span>}</div>
      <div className={`book-catalog-layout ${filtersOpen ? 'has-filters' : ''}`}>
        {filtersOpen && <aside id="book-filters" className="book-filters" aria-label="书籍筛选">{!comic && sourcePicker}{genres.length > 0 && <label>分类 / 题材<select className="input" value={genre} onChange={e => change({ genre: e.target.value })}><option value="">全部分类</option>{genres.map(g => <option key={g}>{g}</option>)}</select></label>}{showStatus && <label>连载状态<select className="input" value={status} onChange={e => change({ status: e.target.value })}><option value="">全部状态</option><option value="ongoing">连载中</option><option value="completed">已完结</option></select></label>}<p>分类与状态根据已加载书籍信息筛选，滚动加载后继续扩展。</p></aside>}
        <div className="book-results">
          {comic ? <div className="book-comic-navigation">{sourcePicker}{categoryTabs}</div> : categoryTabs}
          {!keyword && exploreSource && <p className="book-muted">当前栏目由 {exploreSource.bookSourceName} 提供</p>}
          {keyword && enabled.length > 24 && !sourceId && <p className="book-muted">本次搜索前 24 个已启用书源，{comic ? '可在上方直接切换漫画源。' : '可在筛选中指定其他书源。'}</p>}
          {(books.isFetching && !books.data || categories.isLoading && !keyword) && <div role="status" className="book-loading"><span />{comic ? '正在寻找漫画…' : '正在寻找书籍…'}</div>}
          {!keyword && !categories.isLoading && !category && <div className="book-empty"><Icon name="search" /><h3>从书名或作者开始搜索</h3><p>{categories.isError ? '该书源的发现栏目暂时无法加载，可以重试或使用搜索。' : `这个书源没有提供发现栏目，可以直接搜索，或${comic ? '在上方直接切换漫画源' : '在筛选中切换书源'}。`}</p>{categories.isError && <button className="btn-ghost" onClick={() => void categories.refetch()}>重试发现栏目</button>}</div>}
          {books.isError && <div className="book-error" role="alert"><p>{books.error.message}</p><button className="btn-ghost" onClick={() => void (books.isFetchNextPageError ? books.fetchNextPage() : books.refetch())}>重试</button></div>}
          {!!books.data && !filtered.length && <div className="book-empty"><h3>{allBooks.length ? '没有符合筛选条件的书籍' : '暂未找到书籍'}</h3><p>{allBooks.length ? '可以重置筛选，或向下加载更多书籍。' : '换个书名、作者，或切换其他书源再试。'}</p></div>}
          <div className="book-grid">{filtered.map(b => <BookCard key={b.id} book={b} saved={savedMap.get(b.id)} />)}</div>
          {!!books.data?.pages.some(p => p.errors.length) && <details className="book-source-errors"><summary>部分书源暂未返回结果</summary>{books.data.pages.flatMap(p => p.errors).map((e, i) => <p key={i}>{e}</p>)}</details>}
          {hasNextPage && <div ref={sentinel} className="book-scroll-loader"><button className="btn-ghost" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{isFetchingNextPage ? '正在加载…' : '继续向下浏览'}</button></div>}
        </div>
      </div>
    </section>}
  </section>;
}
