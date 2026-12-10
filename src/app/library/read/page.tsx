import { Suspense } from 'react';
import { ReaderPage } from '@/components/books/reader-page';
export const metadata = { title: '阅读' };
export default function Page() { return <Suspense fallback={<p className="book-loading">正在打开阅读窗口…</p>}><ReaderPage /></Suspense>; }
