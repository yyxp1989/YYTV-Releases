'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { SavedBook } from '@/lib/books/types';
import { bookCanCheckUpdates, shelfBookKind, shelfBookStatus } from '@/lib/books/bookshelf';
import { checkBookUpdates } from '@/lib/books/book-updates';
import { BookCard } from './book-card';
import { Icon } from '../icon';

const FILTERS = [{ id: 'all', label: '全部' }, { id: 'serial', label: '连载中' }, { id: 'completed', label: '已完结' }, { id: 'publication', label: '出版图书' }, { id: 'comic', label: '漫画' }] as const;
export function BookShelf({ books, query, controls, onDiscover, onOpenBook }: { books: SavedBook[] | undefined; query: string; controls?: ReactNode; onDiscover?: () => void; onOpenBook?: () => void }) {
  const [filter, setFilter] = useState<typeof FILTERS[number]['id']>('all'), [count, setCount] = useState(24), [checking, setChecking] = useState(false), [message, setMessage] = useState('');
  const sentinel = useRef<HTMLDivElement>(null);
  const rows = (books || []).filter(b => (!query || `${b.name} ${b.author}`.toLowerCase().includes(query.toLowerCase())) && (filter === 'all' || filter === 'comic' && shelfBookKind(b) === 'comic' || filter === 'serial' && bookCanCheckUpdates(b) || filter === 'publication' && shelfBookKind(b) === 'publication' || filter === 'completed' && shelfBookKind(b) !== 'publication' && b.status === 'completed')).sort((a, b) => Number(!!b.unread) - Number(!!a.unread) || (b.progress?.updatedAt || b.shelvedAt || b.addedAt) - (a.progress?.updatedAt || a.shelvedAt || a.addedAt));
  const eligible = (books || []).filter(bookCanCheckUpdates), unknown = (books || []).filter(b => shelfBookKind(b) !== 'publication' && b.status !== 'completed' && !bookCanCheckUpdates(b)).length;
  const last = Math.max(0, ...(books || []).map(b => b.checkedAt || 0));
  useEffect(() => { const node = sentinel.current; if (!node || count >= rows.length) return; const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) setCount(n => n + 24); }, { rootMargin: '200px' }); observer.observe(node); return () => observer.disconnect(); }, [count, rows.length]);
  return <section className="book-shelf" aria-label="我的书架">
    <div className="book-section-heading">{controls ?? <div><h2>我的书架 <span className="book-shelf-total">{books?.length || 0}</span></h2><p className="book-muted">连载网文和漫画每 5 小时查询更新，已完结作品和出版图书不查询。</p></div>}<button className="btn-ghost" disabled={checking || !eligible.length} onClick={() => { setChecking(true); setMessage(''); void checkBookUpdates({ scope: 'shelf', force: true }).then(r => setMessage(`已查询 ${r.checked} 本连载作品${r.errors ? ` · ${r.errors} 本暂未完成，可稍后重试` : ''}`)).catch(() => setMessage('本次查询未完成，请重试')).finally(() => setChecking(false)); }}><Icon name="refresh" />{checking ? '查询中…' : '检查更新'}</button></div>
    <nav className="book-explore-tabs" aria-label="书架分类">{FILTERS.map(f => <button key={f.id} aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); setCount(24); }}>{f.label}</button>)}</nav>
    {message && <p role="status" className="book-muted">{message}</p>}
    {!!last && <p className="book-muted">最近已查询更新 {new Date(last).toLocaleString('zh-CN', { hour12: false })}</p>}
    {!!unknown && <p className="book-muted">{unknown} 本书的连载状态尚未确认，暂不自动查询。</p>}
    {books === undefined ? <p role="status" className="book-loading">正在读取书架…</p> : !books.length ? <div className="book-empty"><Icon name="bookshelf" /><h3>把想读的书放进书架</h3><p>在书籍封面、详情或阅读窗口点击“加入书架”，以后从这里接着读。</p><Link className="btn-primary" href="/library" onClick={onDiscover}>发现好书</Link></div> : <>
      <div className="book-grid book-shelf-grid">{rows.slice(0, count).map(book => <div key={book.id} className="book-shelf-item"><BookCard book={book} saved={book} shelf onOpen={onOpenBook} /><div className="book-follow-meta"><span>{shelfBookStatus(book)}</span><p>{book.progress ? `读至 ${book.progress.chapterTitle}${book.progress.pageIndex !== undefined ? ` · 第 ${book.progress.pageIndex + 1} 页` : ''}` : '尚未开始阅读'}</p>{shelfBookKind(book) === 'publication' ? <p>{[book.catalog?.publisher || book.publisher, book.catalog?.publishedAt].filter(Boolean).join(' · ') || '出版资料待补充'}</p> : <p>最新：{book.latestChapter || '来源未提供'}</p>}</div></div>)}</div>
      {!rows.length && <p className="book-empty">书架中没有符合条件的书籍。</p>}
      {count < rows.length && <div ref={sentinel} role="status" className="book-scroll-loader">向下滚动加载更多</div>}
    </>}
  </section>;
}
