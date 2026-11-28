'use client';
import { LibraryMediaControls } from './library-media-manager';
import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../auth';
import { useDesktopMedia } from '../use-desktop-media';
import { Header } from '../header';
import { Icon } from '../icon';
import { BookCard } from './book-card';
import { BookSourcesDrawer } from './book-sources';
import { BookRecommendations } from './book-recommendations';
import { SourceBookCatalog } from './source-book-catalog';
import { BookShelf } from './book-shelf';
import { FloatingBookShelf } from './floating-book-shelf';
import { libraryDB } from '@/lib/books/storage';
import { bookCatalogRequest } from '@/lib/books/client';
import { isComicBook, isComicSource } from '@/lib/books/comics';
import { asCatalogBook, BOOK_BOARDS, LIBRARY_SECTIONS, type BookBoardId, type LibrarySection } from '@/lib/books/catalog-model';
import { isShortDramaSeriesId, shortDramaDetailHref, verifiedOriginalNovel } from '@/lib/books/original-novel-search';
import type { BookCatalogRef, LibraryBook, SavedBook } from '@/lib/books/types';

export function LibraryPage() {
  const router = useRouter(), params = useSearchParams(), keyword = (params.get('q') || '').slice(0, 100);
  const { verified } = useAuth();
  const section = (LIBRARY_SECTIONS.some(s => s.id === params.get('section')) ? params.get('section') : 'featured') as LibrarySection;
  const [sourceManager, setSourceManager] = useState(false), [query, setQuery] = useState(keyword);
  const sources = useLiveQuery(() => libraryDB.sources.toArray(), []), saved = useLiveQuery(() => libraryDB.books.toArray(), []);
  useEffect(() => setQuery(keyword), [keyword]);
  useEffect(() => { const open = () => setSourceManager(true); window.addEventListener('yytv:book-source-manager', open); return () => window.removeEventListener('yytv:book-source-manager', open); }, []);
  const comic = section === 'comic', requestedBoard = params.get('board') || '', comicBoard = Object.hasOwn(BOOK_BOARDS, requestedBoard) && BOOK_BOARDS[requestedBoard as BookBoardId].section === 'comic';
  const sourceView = params.get('view') === 'sources', results = section !== 'shelf' && (!!keyword || sourceView);
  const itemId = section === 'web' ? params.get('original') || '' : '';
  const knownOriginal = verifiedOriginalNovel(itemId, keyword);
  const possibleOriginal = params.get('possibleOriginal') === '1';
  const fromDrama = params.get('fromDrama');
  const ref: BookCatalogRef | undefined = /^\d{10,30}$/.test(itemId) && (knownOriginal || possibleOriginal || isShortDramaSeriesId(fromDrama))
    ? { provider: 'fanqie', itemId, kind: 'web', url: `https://fanqienovel.com/page/${itemId}` } : undefined;
  const { data: catalogBook } = useQuery({
    queryKey: ['book-catalog-detail', 'fanqie', itemId],
    queryFn: ({ signal }) => bookCatalogRequest<LibraryBook>(ref!, signal),
    enabled: verified && !!ref, staleTime: 60 * 60 * 1000, retry: false,
  });
  const original = knownOriginal && ref ? asCatalogBook(knownOriginal.title, knownOriginal.author, catalogBook?.catalog || ref, catalogBook ? {
    cover: catalogBook.cover, intro: catalogBook.intro, kind: catalogBook.kind, wordCount: catalogBook.wordCount,
    status: catalogBook.status, latestChapter: catalogBook.latestChapter,
  } : {}) : catalogBook?.name === keyword && catalogBook.author === params.get('preferAuthor') && ref ? catalogBook : undefined;
  const desktopMedia = useDesktopMedia();
  const returnToDrama = desktopMedia ? shortDramaDetailHref(fromDrama) : undefined;
  const shelfUpdates = (saved || []).filter(b => b.onShelf && b.unread).length;
  useEffect(() => { if (results || saved === undefined) return; const y = sessionStorage.getItem('yytv-library-scroll'); if (!y) return; sessionStorage.removeItem('yytv-library-scroll'); const frame = requestAnimationFrame(() => window.scrollTo({ top: Number(y) || 0 })); return () => cancelAnimationFrame(frame); }, [results, saved]);
  const continuing = (saved || []).filter(b => b.progress && (!b.dismissedAt || b.dismissedAt < b.progress.updatedAt) && (section === 'featured' || comic && isComicBook(b) || !comic && !isComicBook(b) && b.catalog?.kind === (section === 'web' ? 'web' : 'publication'))).sort((a, b) => b.progress!.updatedAt - a.progress!.updatedAt).slice(0, 20);
  const continueReading = section !== 'shelf' && continuing.length > 0 ? <section className="book-continue"><div className="book-section-heading"><h2>继续阅读</h2></div><div className="book-rail">{continuing.map(b => <BookCard key={b.id} book={b} saved={b} continuing />)}</div></section> : null;
  const search = (event: FormEvent) => { event.preventDefault(); const next = new URLSearchParams({ section }); if (query.trim()) next.set('q', query.trim()); router.push(`/library?${next}`); };
  return <><Header showSearch librarySection={section} initialQuery={keyword} shortDramaHref={returnToDrama} /><main className="book-library">
    <div className="book-library-heading"><div><p className="book-eyebrow">YYTV LIBRARY</p><h1>图书馆</h1><p>从网络小说、出版好书到漫画，找到下一本想读的作品。</p></div><div className="book-inline-actions"><LibraryMediaControls /><button className="btn-ghost" onClick={() => setSourceManager(true)}><Icon name="gear" />书源管理</button></div></div>
    <nav className="book-library-sections" aria-label="图书馆分页">{LIBRARY_SECTIONS.map(s => <Link key={s.id} aria-current={section === s.id ? 'page' : undefined} href={s.id === 'featured' ? '/library' : `/library?section=${s.id}`}>{s.title}{s.id === 'shelf' && shelfUpdates > 0 && <span className="book-shelf-badge">{shelfUpdates > 99 ? '99+' : shelfUpdates}</span>}</Link>)}</nav>
    <form className="book-local-search" onSubmit={search}>
      <Icon name="search" />
      <input className="input" aria-label="搜索书名或作者" placeholder={section === 'shelf' ? '在书架中搜索书名、作者…' : comic ? '在已启用漫画源中搜索书名、作者…' : '在已启用文本书源中搜索书名、作者…'} value={query} maxLength={100} onChange={e => setQuery(e.target.value)} />
      <button className="btn-primary" type="submit">搜索</button>
      {returnToDrama && <Link className="btn-ghost" href={returnToDrama} prefetch={false}><Icon name="chevronLeft" />返回短剧</Link>}
      {results && <Link className="btn-ghost" href={`/library?section=${section}`}>返回推荐</Link>}
    </form>
    {original && <LibraryOriginalNovel book={original} possible={possibleOriginal} saved={saved} />}
    {!original && (!comic || results) && continueReading}
    {comic && !results && <BookRecommendations section="comic" saved={saved || []} afterHero={continueReading} />}

    {section === 'shelf' ? <BookShelf key={keyword} query={keyword} /> : results || comic && !comicBoard ? <>{comic && !results && <div className="book-section-heading comic-source-heading"><div><h2>漫画源发现</h2><p className="book-muted">直接切换已启用的漫画源，浏览更新与分类。</p></div></div>}<SourceBookCatalog contentType={comic ? 'comic' : 'text'} />{sources !== undefined && !sources.some(s => s.enabled && isComicSource(s) === comic) && <div className="book-empty"><h2>{comic ? '添加并启用漫画源' : '添加并启用阅读书源'}</h2><p>{comic ? '导入 Legado 3 图片书源 JSON，即可浏览漫画源提供的推荐、分类和搜索结果。' : original ? '点击上方原著可查看书籍详情。启用阅读书源后，可以在 YYTV 内查找阅读版本。' : '可以先浏览平台榜单；搜索和阅读全文需要你导入的书源。'}</p><button className="btn-primary" onClick={() => setSourceManager(true)}>管理书源</button></div>}</> : !comic ? <BookRecommendations section={section} saved={saved || []} /> : null}
    {!results && section !== 'shelf' && !comic && <div className="book-library-source-entry"><div><h3>从自己的书源发现更多</h3><p>平台榜单用于选书，正文由你添加的阅读书源提供。</p></div><div className="book-inline-actions"><Link className="btn-ghost" href={`/library?section=${section}&view=sources`}>书源发现<Icon name="chevronRight" /></Link>{!sources?.length && <button className="btn-primary" onClick={() => setSourceManager(true)}>导入书源 JSON</button>}</div></div>}
  </main><FloatingBookShelf /><BookSourcesDrawer open={sourceManager} onClose={() => setSourceManager(false)} initialType={comic ? 'comic' : 'text'} /></>;
}

function LibraryOriginalNovel({ book, possible, saved }: { book: LibraryBook; possible: boolean; saved?: SavedBook[] }) {
  return <section className="book-original-result" aria-labelledby="book-original-title">
    <div className="book-section-heading"><h2 id="book-original-title">{possible ? '可能的原著' : '原著小说'}</h2></div>
    <BookCard book={book} saved={saved?.find(item => item.id === book.id)} />
  </section>;
}
