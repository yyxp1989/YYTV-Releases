'use client';
import { useState } from 'react';
import Image from 'next/image';
import { saveLibraryBook } from '@/lib/books/storage';
import type { LibraryBook, SavedBook } from '@/lib/books/types';
import { Icon } from '../icon';
import { useToast } from '../toast';
import { BookShelfButton } from './book-shelf-button';
import { setBookOnShelf } from '@/lib/books/shelf-actions';
import { shelfBookKind } from '@/lib/books/bookshelf';

export function openBookDetail(book: LibraryBook) { window.dispatchEvent(new CustomEvent('yytv:book-detail', { detail: book })); }
export function openBookFollows() { window.dispatchEvent(new Event('yytv:book-follows')); }
export function BookCover({ book, width }: { book: Pick<LibraryBook, 'cover' | 'name' | 'author'>; width?: 800 | 1800 }) {
  const [failed, setFailed] = useState(false);
  const params = new URLSearchParams({ url: book.cover });
  if (width) params.set('width', String(width));
  return <div className="book-cover">{book.cover && !failed ? <Image unoptimized width={300} height={450} src={`/api/books/cover?${params}`} alt="" loading="lazy" onError={() => setFailed(true)} /> : <div className="book-cover-fallback"><Icon name="book" /><strong>{book.name}</strong><span>{book.author || '作者未提供'}</span></div>}</div>;
}
export function BookCard({ book, saved, continuing = false, shelf = false, followList = false }: { book: LibraryBook; saved?: SavedBook; continuing?: boolean; shelf?: boolean; followList?: boolean }) {
  const { toast } = useToast(), [busy, setBusy] = useState(false);
  return <article className="book-card">
    <button className="book-card-open" onClick={() => openBookDetail(book.catalog && saved ? saved : book)} aria-label={`查看 ${book.name}`}><BookCover key={book.cover} book={book} width={book.contentType === 'comic' ? 800 : undefined} /><span className="book-card-copy"><strong>{book.name}</strong><span>{book.author || '作者未提供'}</span><small>{followList ? book.catalog?.publisher || book.kind : continuing && saved?.progress ? `读至 ${saved.progress.chapterTitle}${saved.progress.pageIndex !== undefined ? ` · 第 ${saved.progress.pageIndex + 1} 页` : ''}` : book.catalog?.rating ? `豆瓣 ${book.catalog.rating.toFixed(1)} · ${book.catalog.publisher || book.kind || '出版图书'}` : book.catalog?.metric || book.latestChapter || book.kind || book.sourceName}</small></span></button>
    {!followList && (saved?.unread || (saved?.followed || saved?.onShelf) && book.status && shelfBookKind(book) !== 'publication') && <div className="book-card-tags">{saved?.unread && <span className="is-update">有更新</span>}{(saved?.followed || saved?.onShelf) && book.status && shelfBookKind(book) !== 'publication' && <span>{book.status === 'completed' ? '已完结' : '连载中'}</span>}</div>}
    {!shelf && !followList && <BookShelfButton book={book} onShelf={saved?.onShelf} className="book-card-shelf" iconOnly />}
    <button className="book-card-action" type="button" disabled={busy} aria-label={shelf ? `移出书架 ${book.name}` : continuing ? `从继续阅读移除 ${book.name}` : `${saved?.followed ? '取消关注' : '关注'} ${book.name}`} title={shelf ? '移出书架' : continuing ? '从继续阅读移除' : saved?.followed ? '取消关注' : '关注书籍'} onClick={() => { setBusy(true); void (shelf ? setBookOnShelf(book, false) : continuing ? saveLibraryBook(book, { dismissedAt: Date.now() }) : saveLibraryBook(book, { followed: !saved?.followed })).catch(() => toast('书籍资料保存失败，请重试', 'error')).finally(() => setBusy(false)); }}><Icon name={shelf || continuing ? 'close' : saved?.followed ? 'check' : 'plus'} /></button>
  </article>;
}
export function BookFollowNav() {
  return <button type="button" className="follow-nav" onClick={openBookFollows} aria-label="我的书单" aria-haspopup="dialog" data-tooltip="我的书单"><Icon name="book" /><span className="follow-nav-label">我的书单</span></button>;
}
