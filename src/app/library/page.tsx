import { Suspense } from 'react';
import { LibraryPage } from '@/components/books/library-page';
export const metadata = { title: '图书馆' };
export default function Page() { return <Suspense fallback={<p className="book-loading">正在打开图书馆…</p>}><LibraryPage /></Suspense>; }
