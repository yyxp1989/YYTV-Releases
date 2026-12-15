'use client';
import { useReadingActions, useReadingBook, useReadingBooks } from './use-reading-library';
import { LibraryMediaManager, LibraryDownloadButton } from './library-media-manager';
import { readBookToc } from '@/lib/books/local-cache';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Drawer } from '../drawer';
import { Icon } from '../icon';
import { useToast } from '../toast';
import { useAuth } from '../auth';
import { BookCard, BookCover } from './book-card';
import { bookApi } from '@/lib/books/client';
import { catalogOnly } from '@/lib/books/catalog-model';
import { CatalogBookDetail } from './catalog-book-detail';
import { BookShelfButton } from './book-shelf-button';
import { BookAuthorLink } from './book-author-link';
import { checkBookUpdates } from '@/lib/books/book-updates';
import type { LibraryBook, BookChapter, SavedBook } from '@/lib/books/types';

export function BookManager() {
  const [selected, setSelected] = useState<LibraryBook | null>(null), [followsOpen, setFollowsOpen] = useState(false);
  useEffect(() => {
    const detail = (e: Event) => { const b = (e as CustomEvent<LibraryBook>).detail; if (b?.id && b.bookUrl) { setFollowsOpen(false); setSelected(b); } };
    const follows = () => setFollowsOpen(true);
    window.addEventListener('yytv:book-detail', detail); window.addEventListener('yytv:book-follows', follows);
    return () => { window.removeEventListener('yytv:book-detail', detail); window.removeEventListener('yytv:book-follows', follows); };
  }, []);
  const resolved = useCallback((book: LibraryBook) => setSelected(book), []);
  return <>{selected && (catalogOnly(selected) ? <CatalogBookDetail key={selected.id} initial={selected} onClose={() => setSelected(null)} onResolved={resolved} /> : <BookDetail key={`${selected.id}:${selected.sourceId}`} initial={selected} onClose={() => setSelected(null)} />)}<BookFollows open={followsOpen} onClose={() => setFollowsOpen(false)} /><BookUpdateManager /><LibraryMediaManager /></>;
}

function BookDetail({ initial, onClose }: { initial: LibraryBook; onClose: () => void }) {
  const router = useRouter(), { toast } = useToast();
  const [book, setBook] = useState(initial), [chapters, setChapters] = useState<BookChapter[]>([]), [busy, setBusy] = useState(true), [error, setError] = useState(''), [tab, setTab] = useState<'intro' | 'chapters'>('intro'), [chapterQuery, setChapterQuery] = useState(''), [windowCount, setWindowCount] = useState(100);
  const saved = useReadingBook(initial.id, true);
  const { getSource, follow, open, ready, shared } = useReadingActions();
  const [chaptersDescending, setChaptersDescending] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController(); setBusy(true); setError(''); setChapters([]);
    void (async () => {
      const source = await getSource(book.sourceId); if (!source) throw new Error(shared ? '此书源已在 Mac 上停用或移除' : '此书源已移除，请在书源管理重新导入，或选择其他来源');
      const detailed = await bookApi<LibraryBook>(source, 'detail', { book }, controller.signal);
      if (controller.signal.aborted) return; setBook(detailed);
      const rows = await readBookToc(source, detailed, controller.signal);
      if (!controller.signal.aborted) setChapters(rows);
    })().catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '书籍加载失败'); }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
    // The source selector explicitly starts a fresh detail lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.sourceId, book.bookUrl, getSource, ready, reload, shared]);
  const read = async (chapter?: BookChapter) => {
    try {
      const changedSource = !!saved?.progress && (saved.sourceId !== book.sourceId || saved.bookUrl !== book.bookUrl);
      const matched = saved?.progress ? chapters.find(c => c.url === saved.progress!.chapterUrl) || chapters.find(c => c.title.replace(/\s/g, '') === saved.progress!.chapterTitle.replace(/\s/g, '')) : undefined;
      if (!chapter && saved?.progress && !matched) { setTab('chapters'); toast('原章节已变化，请选择继续阅读的章节', 'info'); return; }
      const target = chapter || matched || chapters[0];
      if (!target) return;
      await open(book, chapter || changedSource ? { chapterUrl: target.url, chapterTitle: target.title, chapterIndex: target.index, offset: 0, updatedAt: Date.now() } : undefined, saved);
      const from = location.pathname.startsWith('/library') && !location.pathname.startsWith('/library/read') ? location.pathname + location.search : '/library';
      sessionStorage.setItem('yytv-library-scroll', String(window.scrollY));
      router.push(`/library/read?id=${encodeURIComponent(book.id)}&from=${encodeURIComponent(from)}`); onClose();
    } catch { toast('阅读进度未能保存，请重试', 'error'); }
  };
  const filtered = chapters.filter(c => !chapterQuery || c.title.includes(chapterQuery));
  const ordered = chaptersDescending ? [...filtered].reverse() : filtered;
  return <Drawer open onClose={onClose} title={book.contentType === 'comic' ? '漫画详情' : '书籍详情'} width="max-w-[820px]" className="book-detail-drawer" headerAction={<button type="button" className="btn-ghost book-detail-follow" aria-pressed={!!saved?.followed} title={saved?.followed ? '移出备选书单' : '加入备选书单'} onClick={() => void follow(book, !saved?.followed).catch(() => toast('关注保存失败', 'error'))}><Icon name={saved?.followed ? 'check' : 'plus'} />{saved?.followed ? '已加入书单' : '加入备选书单'}</button>}>
    <section className="book-detail-header"><BookCover key={book.cover} book={book} /><div><p className="book-eyebrow">YYTV 图书馆</p><h1>{book.name}</h1><BookAuthorLink book={book} onNavigate={onClose} /><div className="book-detail-tags">{book.kind && <span>{book.kind}</span>}{book.wordCount && <span>{book.wordCount}</span>}{chapters.length > 0 && <span>目录 {chapters.length} {book.contentType === 'comic' ? '话' : '章'}</span>}</div><p className="book-muted">{book.latestChapter && `最新：${book.latestChapter}`}</p><div className="book-inline-actions"><button className="btn-primary" disabled={!chapters.length} onClick={() => void read()}><Icon name="book" />{saved?.progress ? '继续阅读' : '开始阅读'}</button><BookShelfButton book={book} onShelf={saved?.onShelf} /><LibraryDownloadButton book={book} chapters={chapters} /></div></div></section>
    <p className="book-muted">当前阅读书源：{book.sourceName}</p>
    {book.catalog?.kind === 'publication' && <dl className="book-edition-info">{[['豆瓣评分', book.catalog.rating?.toFixed(1)], ['出版社', book.catalog.publisher], ['出版时间', book.catalog.publishedAt], ['译者', book.catalog.translator], ['ISBN', book.catalog.isbn]].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {(book.alternatives?.length || 0) > 1 && <label className="book-source-select">书籍来源<select className="input" value={`${book.sourceId}:${book.bookUrl}`} onChange={e => { const target = book.alternatives?.find(l => `${l.sourceId}:${l.bookUrl}` === e.target.value); if (target) setBook({ ...initial, ...target, tocUrl: undefined }); }}>{book.alternatives!.map(l => <option key={`${l.sourceId}:${l.bookUrl}`} value={`${l.sourceId}:${l.bookUrl}`}>{l.sourceName}</option>)}</select></label>}
    <nav className="book-section-tabs" aria-label="书籍内容"><button aria-pressed={tab === 'intro'} onClick={() => setTab('intro')}>简介</button><button aria-pressed={tab === 'chapters'} onClick={() => setTab('chapters')}>章节目录{chapters.length > 0 && ` · ${chapters.length}`}</button></nav>
    {busy && <p role="status" className="book-muted">正在读取书籍资料与目录…</p>}
    {error && <div role="alert" className="book-error"><p>{error}</p><button className="btn-ghost" onClick={() => setReload(v => v + 1)}>重新加载</button></div>}
    {tab === 'intro' ? <div className="book-detail-intro"><h3>内容简介</h3><p>{book.intro || '书源暂未提供简介。'}</p>{saved?.progress && <p className="book-resume-hint">上次读到：{saved.progress.chapterTitle}</p>}</div> : <><div className="book-chapter-controls"><input className="input" placeholder="搜索章节…" aria-label="搜索章节" value={chapterQuery} onChange={e => { setChapterQuery(e.target.value); setWindowCount(100); }} /><button type="button" className={`btn-ghost book-chapter-order${chaptersDescending ? ' is-descending' : ''}`} aria-pressed={chaptersDescending} aria-label={`切换为${chaptersDescending ? '正序' : '倒序'}`} title={`当前${chaptersDescending ? '倒序' : '正序'}，点击切换${chaptersDescending ? '正序' : '倒序'}`} disabled={busy || chapters.length < 2} onClick={() => { setChaptersDescending(value => !value); setWindowCount(100); }}><Icon name="arrowDown" />{chaptersDescending ? '倒序' : '正序'}</button></div><div className="book-chapter-grid">{ordered.slice(0, windowCount).map(c => <button key={c.url} className={saved?.progress?.chapterUrl === c.url ? 'is-current' : ''} onClick={() => void read(c)}>{c.title}</button>)}</div>{ordered.length > windowCount && <button className="btn-ghost" onClick={() => setWindowCount(v => v + 200)}>展开更多章节</button>}</>}
  </Drawer>;
}
function BookFollows({ open, onClose }: { open: boolean; onClose: () => void }) {
  const all = useReadingBooks(true, open), [query, setQuery] = useState(''), [count, setCount] = useState(24);
  const [loadNode, setLoadNode] = useState<HTMLDivElement | null>(null);
  const entries = (all || []).filter(b => b.followed).sort((a, b) => b.addedAt - a.addedAt);
  const filtered = entries.filter(b => `${b.name} ${b.author}`.toLowerCase().includes(query.toLowerCase()));
  useEffect(() => {
    const node = loadNode; if (!node || !open) return;
    const observer = new IntersectionObserver(rows => { if (rows.some(r => r.isIntersecting)) setCount(v => v + 24); }, { rootMargin: '200px' }); observer.observe(node); return () => observer.disconnect();
  }, [open, count, filtered.length, loadNode]);
  return <Drawer open={open} onClose={onClose} title="我的书单" width="max-w-[1000px]" className="book-follow-drawer" subheader={<div className="book-follow-controls"><input className="input" aria-label="搜索书单" placeholder="搜索书名、作者…" value={query} onChange={e => { setQuery(e.target.value); setCount(24); }} /></div>}>
    <p className="book-muted book-follow-description">先收藏想读的书，确定后移入书架。</p>
    {all === undefined ? <p role="status">正在读取我的书单…</p> : !entries.length ? <div className="book-empty"><Icon name="bookmark" /><h3>收藏下一本想读的书</h3><p>在封面或书籍详情点击关注，先加入备选；准备阅读时再移入书架。</p></div> : <><p className="book-muted">{filtered.length} 本备选书籍</p><div className="book-grid book-follow-grid">{filtered.slice(0, count).map(book => <FollowedBookCard key={book.id} book={book} />)}</div>{!filtered.length && <p className="book-muted">没有符合条件的书籍</p>}{count < filtered.length && <div ref={setLoadNode} role="status" className="book-scroll-loader">向下滚动加载更多</div>}</>}
  </Drawer>;
}
function FollowedBookCard({ book }: { book: SavedBook }) {
  const [moving, setMoving] = useState(false), { toast } = useToast();
  const { shelf } = useReadingActions();
  return <div className="book-follow-item"><BookCard book={book} saved={book} followList /><button type="button" className="btn-ghost book-follow-move" disabled={moving} aria-label={`移入书架 ${book.name}`} title="移入书架并从我的书单移出" onClick={() => { if (moving) return; setMoving(true); void shelf(book, true, true).then(() => toast('已移入书架', 'success')).catch(() => toast('书架保存失败，请重试', 'error')).finally(() => setMoving(false)); }}><Icon name="bookshelf" />{moving ? '正在移入…' : '移入书架'}</button></div>;
}

function BookUpdateManager() {
  const { verified, lanCategories } = useAuth();
  const run = useCallback(() => { if (navigator.onLine === false) return; void checkBookUpdates({ scope: 'shelf' }).catch(() => {}); }, []);
  useEffect(() => {
    if (!verified || lanCategories) return;
    const timer = setTimeout(run, 12000), interval = setInterval(run, 60000);
    document.addEventListener('visibilitychange', run); window.addEventListener('focus', run); window.addEventListener('online', run);
    return () => { clearTimeout(timer); clearInterval(interval); document.removeEventListener('visibilitychange', run); window.removeEventListener('focus', run); window.removeEventListener('online', run); };
  }, [run, verified, lanCategories]);
  return null;
}
