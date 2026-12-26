'use client';
import Link from 'next/link';
import { bookAuthorSearch } from '@/lib/books/search-results';
import type { LibraryBook } from '@/lib/books/types';

export function BookAuthorLink({ book, onNavigate }: { book: Pick<LibraryBook, 'author' | 'catalog' | 'contentType'>; onNavigate: () => void }) {
  const search = bookAuthorSearch(book);
  return <p className="book-detail-author">{search ? <Link className="book-author-link" href={search.href} prefetch={false} title={`查看 ${search.author} 的作品`} aria-label={`查看作者 ${search.author} 的作品`} onClick={() => { try { sessionStorage.removeItem('yytv-library-scroll'); } catch { /* Optional scroll recovery must not prevent navigation. */ } onNavigate(); }}>{book.author.trim()}</Link> : book.author.trim() || '作者未提供'}</p>;
}
