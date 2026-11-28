'use client';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth';
import { Icon } from '../icon';
import { BookCard, BookCover, openBookDetail } from './book-card';
import { QidianCategories } from './qidian-categories';
import { HeroCarousel } from '../hero-carousel';
import { useHeroDeck } from '../use-hero-deck';
import { bookCatalogRequest } from '@/lib/books/client';
import { BOOK_BOARDS, BOOK_BOARD_ORDER, type BookBoardId, type BookBoardResponse, type BookDiscoverySection } from '@/lib/books/catalog-model';
import type { SavedBook } from '@/lib/books/types';

const catalogQuery = (board: BookBoardId, channel = 'male', category = '', page = 1) => new URLSearchParams({ board, channel, category, page: String(page) });
function useBoard(board: BookBoardId, enabled: boolean) {
  const { verified } = useAuth();
  return useQuery({ queryKey: ['book-board', board, 'male', ''], queryFn: ({ signal }) => bookCatalogRequest<BookBoardResponse>(catalogQuery(board), signal), enabled: verified && enabled, staleTime: 10 * 60 * 1000, retry: false });
}
function BookRail({ board, section, saved }: { board: BookBoardId; section: BookDiscoverySection; saved: Map<string, SavedBook> }) {
  const host = useRef<HTMLElement>(null), [visible, setVisible] = useState(false);
  useEffect(() => { const node = host.current; if (!node) return; const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: '180px' }); observer.observe(node); return () => observer.disconnect(); }, []);
  const data = useBoard(board, visible), definition = BOOK_BOARDS[board];
  return <section ref={host} className="book-recommend-rail" aria-label={definition.title}>
    <div className="book-section-heading"><div><h2>{definition.title}</h2><p className="book-muted">{data.data?.title || definition.description}</p></div><Link className="book-see-all" href={`/library?section=${section}&board=${board}`}>查看全部<Icon name="chevronRight" /></Link></div>
    {data.isError ? <div className="book-board-unavailable" role="status"><p>{data.error.message}</p><button className="btn-ghost" onClick={() => void data.refetch()}>重试</button></div> : data.data ? <><div className="book-rail">{data.data.items.slice(0, 10).map(book => <BookCard key={book.id} book={book} saved={saved.get(book.id)} />)}</div><p className="book-board-caption">{data.data.title}{data.data.category && ` · ${data.data.categories.find(c => c.id === data.data.category)?.title || ''}`}{data.data.warning && ` · ${data.data.warning}`}</p></> : <div className="book-rail-placeholder" role="status">{visible ? '正在读取榜单…' : '向下浏览更多推荐'}</div>}
  </section>;
}
function BookFeaturedHero({ section, saved }: { section: BookDiscoverySection; saved: Map<string, SavedBook> }) {
  const { verified } = useAuth();
  // Reuse each platform's leading recommendation query; the rails share these cache entries.
  const boards = section === 'comic' ? BOOK_BOARD_ORDER.comic : BOOK_BOARD_ORDER[section].filter((board, index, all) => all.findIndex(other => BOOK_BOARDS[other].provider === BOOK_BOARDS[board].provider) === index);
  const queries = useQueries({ queries: boards.map(board => ({ queryKey: ['book-board', board, 'male', ''], queryFn: ({ signal }: { signal: AbortSignal }) => bookCatalogRequest<BookBoardResponse>(catalogQuery(board), signal), enabled: verified, staleTime: 10 * 60 * 1000, retry: false })) });
  const ready = (section === 'comic' && queries.some(query => !!query.data?.items.length)) || queries.every(query => !query.isPending), books = [...new Map(queries.flatMap(query => query.data?.items || []).map(book => [book.id, book])).values()];
  const hero = useHeroDeck(ready ? books : [], `yytv-book-hero-${section}-v1`, book => book.catalog?.kind || 'book');
  if (!ready) return <div className="book-hero-loading" role="status">{section === 'comic' ? '正在读取漫画精选…' : '正在读取精选书籍…'}</div>;
  return <HeroCarousel items={hero.items} title={book => book.name} label={section === 'comic' ? '漫画精选轮播，左右滑动或点击画面切换' : '书籍精选轮播，左右滑动或点击画面切换'} className={`book-feature-carousel${section === 'comic' ? ' comic-feature-carousel' : ''}`} onCycle={hero.advance}>{book => <section className="book-feature">{section === 'comic' && book.cover && <span className="comic-feature-backdrop" aria-hidden="true"><BookCover key={book.cover} book={book} /></span>}<div><p className="book-eyebrow">{section === 'comic' ? '漫画精选' : '图书馆精选'} · {book.sourceName}</p><h2 title={book.name}>{book.name}</h2><p className="book-feature-author">{book.author}</p><p className="book-feature-intro">{book.intro || book.kind || [book.catalog?.publisher, book.catalog?.publishedAt].filter(Boolean).join(' · ')}</p><button className="btn-primary" onClick={() => openBookDetail(saved.get(book.id) || book)}><Icon name="book" />{section === 'comic' ? '查看漫画' : '查看书籍'}</button></div>
    <button className="book-feature-cover" aria-label={`查看 ${book.name}`} onClick={() => openBookDetail(saved.get(book.id) || book)}><BookCover key={book.cover} book={book} width={section === 'comic' ? 1800 : undefined} /></button>
  </section>}</HeroCarousel>;
}
export function BookRecommendations({ section, saved, afterHero }: { section: BookDiscoverySection; saved: SavedBook[]; afterHero?: ReactNode }) {
  const params = useSearchParams(), requested = params.get('board') || '', board = Object.hasOwn(BOOK_BOARDS, requested) && (section === 'featured' && BOOK_BOARDS[requested as BookBoardId].section !== 'comic' || BOOK_BOARDS[requested as BookBoardId].section === section) ? requested as BookBoardId : undefined;
  const savedMap = useMemo(() => new Map(saved.map(b => [b.id, b])), [saved]);
  if (board) return <FullBookBoard key={board} board={board} section={section} saved={savedMap} />;
  return <>
    <BookFeaturedHero key={section} section={section} saved={savedMap} />
    {afterHero}
    {section === 'publication' && <nav className="book-publication-categories" aria-label="出版图书分类">{[{ id: 'literary', title: '文学' }, { id: 'novel', title: '小说' }, { id: 'history', title: '历史文化' }, { id: 'social', title: '社会纪实' }, { id: 'tech', title: '科学新知' }, { id: 'art', title: '艺术设计' }].map(c => <Link key={c.id} href={`/library?section=publication&board=douban-hot&tag=${c.id}`}>{c.title}</Link>)}</nav>}
    {(section === 'web' || section === 'featured') && <QidianCategories section={section} />}
    {BOOK_BOARD_ORDER[section].map(id => <BookRail key={id} board={id} section={section} saved={savedMap} />)}
  </>;
}
function FullBookBoard({ board, section, saved }: { board: BookBoardId; section: BookDiscoverySection; saved: Map<string, SavedBook> }) {
  const router = useRouter(), params = useSearchParams(), { verified } = useAuth(), [filtersOpen, setFiltersOpen] = useState(false);
  const channel = params.get('channel') === 'female' ? 'female' : 'male', category = params.get('tag') || '', genre = params.get('genre') || '', status = params.get('status') || '';
  const query = useInfiniteQuery({ queryKey: ['book-board-pages', board, channel, category], initialPageParam: 1, enabled: verified,
    queryFn: ({ pageParam, signal }) => bookCatalogRequest<BookBoardResponse>(catalogQuery(board, channel, category, pageParam), signal), staleTime: 10 * 60 * 1000, retry: false,
    getNextPageParam: (last, pages) => last.hasMore ? pages.length + 1 : undefined });
  const all = useMemo(() => [...new Map((query.data?.pages.flatMap(p => p.items) || []).map(b => [b.id, b])).values()], [query.data]), first = query.data?.pages[0];
  const genres = [...new Set(all.flatMap(b => b.kind.split(/\s*[/|]\s*|,/)).filter(Boolean))].slice(0, 40), filtered = all.filter(b => (!genre || b.kind.split(/\s*[/|]\s*|,/).includes(genre)) && (!status || b.status === status));
  const sentinel = useRef<HTMLDivElement>(null), { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => { const node = sentinel.current; if (!node || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return; const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) void fetchNextPage(); }, { rootMargin: '200px' }); observer.observe(node); return () => observer.disconnect(); }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, filtered.length]);
  const change = (patch: Record<string, string>) => { const next = new URLSearchParams(params.toString()); for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); } router.push(`/library?${next}`, { scroll: false }); };
  const provider = BOOK_BOARDS[board].provider;
  return <section className="book-full-board" aria-label={BOOK_BOARDS[board].title}>
    <Link className="book-catalog-back" href={`/library?section=${section}`}><Icon name="chevronLeft" />返回{section === 'web' ? '网络小说' : section === 'publication' ? '出版图书' : section === 'comic' ? '漫画' : '精选'}</Link>
    <div className="book-section-heading"><div><h2>{BOOK_BOARDS[board].title}</h2><p className="book-muted">{first?.title || BOOK_BOARDS[board].description}</p></div></div>
    {board === 'qidian-category' && <QidianCategories section={section} selected={category} />}
    <div className="book-filter-toolbar"><button aria-expanded={filtersOpen} aria-controls="book-board-filters" onClick={() => setFiltersOpen(v => !v)}><Icon name="filter" />筛选<Icon name="chevronDown" /></button><button aria-label="重置榜单筛选" title="重置筛选" data-tooltip="重置筛选" onClick={() => board === 'qidian-category' ? router.push(`/library?section=${section}&board=qidian-month`, { scroll: false }) : change({ channel: '', tag: '', genre: '', status: '' })}><Icon name="undo" /></button>{(category || genre || status || channel === 'female') && <span className="book-muted">已应用筛选</span>}</div>
    <div className={`book-catalog-layout ${filtersOpen ? 'has-filters' : ''}`}>
      {filtersOpen && <aside id="book-board-filters" className="book-filters" aria-label="榜单筛选">
        {provider === 'fanqie' && <label>频道<select aria-label="频道" className="input" value={channel} onChange={e => change({ channel: e.target.value, tag: '', genre: '', status: '' })}><option value="male">男频</option><option value="female">女频</option></select></label>}
        {!!first?.categories.length && <label>分类<select aria-label="分类" className="input" value={category || first.category} onChange={e => change({ tag: e.target.value, genre: '', status: '' })}>{first.categories.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}</select></label>}
        {genres.length > 1 && <label>题材<select aria-label="题材" className="input" value={genre} onChange={e => change({ genre: e.target.value })}><option value="">全部题材</option>{genres.map(g => <option key={g}>{g}</option>)}</select></label>}
        {provider !== 'douban' && board !== 'comic-completed' && <label>连载状态<select aria-label="连载状态" className="input" value={status} onChange={e => change({ status: e.target.value })}><option value="">全部状态</option><option value="ongoing">连载中</option><option value="completed">已完结</option></select></label>}
        <p>保留平台{section === 'comic' ? '原有' : '排名'}顺序。题材和状态筛选作用于已加载的{section === 'comic' ? '漫画' : '书籍'}。</p>
      </aside>}
      <div className="book-results">
        {query.isPending && <div role="status" className="book-loading"><span />正在读取榜单…</div>}
        {query.isError && <div role="alert" className="book-error"><p>{query.error.message}</p><button className="btn-ghost" onClick={() => void (query.isFetchNextPageError ? fetchNextPage() : query.refetch())}>重试</button></div>}
        {first?.warning && <p role="status" className="book-muted">{first.warning}</p>}
        <div className="book-grid">{filtered.map(book => <BookCard key={book.id} book={book} saved={saved.get(book.id)} />)}</div>
        {!!all.length && !filtered.length && <p className="book-empty">当前已加载书籍中暂无符合筛选条件的项目，可重置筛选或继续向下浏览。</p>}
        {hasNextPage && <div ref={sentinel} className="book-scroll-loader"><button className="btn-ghost" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{isFetchingNextPage ? '正在加载…' : '继续向下浏览'}</button></div>}
        {first && <p className="book-board-caption">{section === 'comic' ? '推荐' : '榜单'}取得时间：{new Date(first.fetchedAt).toLocaleString('zh-CN', { hour12: false })} · <a href={first.url} target="_blank" rel="noreferrer">{section === 'comic' ? '平台页面' : '平台原榜'}</a></p>}
      </div>
    </div>
  </section>;
}
