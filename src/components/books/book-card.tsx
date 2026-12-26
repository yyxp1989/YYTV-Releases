'use client';
import { useReadingActions } from './use-reading-library';
import { useState } from 'react';
import Image from 'next/image';
import type { LibraryBook, SavedBook } from '@/lib/books/types';
import { FriendShareButton } from '../friends/share-button';
import { bookShare } from '@/lib/books/book-share';
import { Icon } from '../icon';
import { useToast } from '../toast';
import { BookShelfButton } from './book-shelf-button';
import { shelfBookKind } from '@/lib/books/bookshelf';

export function openBookDetail(book: LibraryBook) { window.dispatchEvent(new CustomEvent('yytv:book-detail', { detail: book })); }
export function BookCoverShare({ book }: { book: LibraryBook }) {
  return <div className="book-share-layer"><FriendShareButton compact className="book-card-share" draft={bookShare(book)} /></div>;
}
export function BookCover({ book, width }: { book: Pick<LibraryBook, 'cover' | 'name' | 'author'>; width?: 800 | 1800 }) {
  const [failed, setFailed] = useState(false);
  const params = new URLSearchParams({ url: book.cover });
  if (width) params.set('width', String(width));
  return <div className="book-cover">{book.cover && !failed ? <Image unoptimized width={300} height={450} src={`/api/books/cover?${params}`} alt="" loading="lazy" onError={() => setFailed(true)} /> : <div className="book-cover-fallback"><Icon name="book" /><strong>{book.name}</strong><span>{book.author || '作者未提供'}</span></div>}</div>;
}
export function BookCard({ book, saved, continuing = false, shelf = false, onOpen }: { book: LibraryBook; saved?: SavedBook; continuing?: boolean; shelf?: boolean; onOpen?: () => void }) {
  const { toast } = useToast(), [busy, setBusy] = useState(false);
  const { shelf: shelfAction, dismiss } = useReadingActions();
  const showStatus = saved?.onShelf && book.status && shelfBookKind(book) !== 'publication';
  return <article className="book-card">
    <button className="book-card-open" onClick={() => { onOpen?.(); openBookDetail(book.catalog && saved ? saved : book); }} aria-label={`查看 ${book.name}`}><BookCover key={book.cover} book={book} width={book.contentType === 'comic' ? 800 : undefined} /><span className="book-card-copy"><strong>{book.name}</strong><span>{book.author || '作者未提供'}</span><small>{continuing && saved?.progress ? `读至 ${saved.progress.chapterTitle}${saved.progress.pageIndex !== undefined ? ` · 第 ${saved.progress.pageIndex + 1} 页` : ''}` : book.catalog?.rating ? `豆瓣 ${book.catalog.rating.toFixed(1)} · ${book.catalog.publisher || book.kind || '出版图书'}` : book.catalog?.metric || book.latestChapter || book.kind || book.sourceName}</small></span></button>
    <BookCoverShare book={book} />
    {(saved?.unread || showStatus) && <div className="book-card-tags">{saved?.unread && <span className="is-update">有更新</span>}{showStatus && <span>{book.status === 'completed' ? '已完结' : '连载中'}</span>}</div>}
    {!shelf && <BookShelfButton book={book} onShelf={saved?.onShelf} className="book-card-shelf" iconOnly />}
    {(shelf || continuing) && <button className="book-card-action" type="button" disabled={busy}
      aria-label={`${shelf ? '移出书架' : '从继续阅读移除'} ${book.name}`} title={shelf ? '移出书架' : '从继续阅读移除'}
      onClick={() => {
        setBusy(true);
        void (shelf ? shelfAction(book, false) : dismiss(book)).catch(() => toast('书籍资料保存失败，请重试', 'error')).finally(() => setBusy(false));
      }}><Icon name="close" /></button>}
  </article>;
}
