'use client';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BookCover } from './book-card';
import { lookupBookApi } from '@/lib/books/client';
import { attachCatalogVersion } from '@/lib/books/catalog-model';
import { catalogBookOptions, findCatalogVersions, independentReadingCandidate, type CatalogBookOption, type CatalogLookupResult, type CatalogLookupProgress } from '@/lib/books/catalog-lookup';
import { BookLookupProgress } from './book-lookup-progress';
import type { BookSource, LibraryBook } from '@/lib/books/types';

export function BookReadingLookup({ target, sources, initial, onResolved, onManage }: { target: LibraryBook; sources: BookSource[]; initial?: CatalogLookupResult; onResolved: (book: LibraryBook) => void; onManage: () => void }) {
  const [keyword, setKeyword] = useState(target.name), [searched, setSearched] = useState(target.name), [result, setResult] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState(''), [count, setCount] = useState(8);
  const request = useRef<AbortController | null>(null), live = useRef(true);
  const [progress, setProgress] = useState<CatalogLookupProgress | null>(null);
  const form = useRef<HTMLFormElement>(null), retryVerified = useRef(false);
  useEffect(() => { const ready = (e: Event) => { if (!sources.some(source => source.id === (e as CustomEvent).detail?.sourceId)) return; retryVerified.current = true; if (!busy) { retryVerified.current = false; form.current?.requestSubmit(); } }; window.addEventListener('yytv:book-verified', ready); return () => window.removeEventListener('yytv:book-verified', ready); }, [sources, busy]);
  useEffect(() => { if (!busy && retryVerified.current) { retryVerified.current = false; form.current?.requestSubmit(); } }, [busy]);
  useEffect(() => { live.current = true; return () => { live.current = false; request.current?.abort(); }; }, []);
  const books = useMemo(() => catalogBookOptions(result?.reports || [], searched), [result, searched]);
  const search = async (e: FormEvent) => {
    e.preventDefault(); const term = keyword.trim(); if (!term || busy) return;
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(''); setResult(undefined); setSearched(term); setCount(8); setProgress(null);
    try {
      const found = await findCatalogVersions(target, sources, AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]), lookupBookApi, { keyword: term, onProgress: value => { if (live.current && !controller.signal.aborted && request.current === controller) setProgress(value); } });
      if (!live.current || controller.signal.aborted) return;
      const confirmed = catalogBookOptions(found.reports, term).flatMap(b => b.candidates).find(c => c.match === 'verified');
      if (confirmed) onResolved(target.catalog ? attachCatalogVersion(target, confirmed.book) : independentReadingCandidate(confirmed.book));
      else setResult(found);
    } catch { if (live.current && !controller.signal.aborted) setError('本次搜索未完成，请重试。'); }
    finally { if (live.current && request.current === controller) setBusy(false); }
  };
  const openBook = (option: CatalogBookOption) => {
    if (busy) return;
    const first = option.candidates[0];
    onResolved(target.catalog && (first.match === 'verified' || first.match === 'unverified') ? attachCatalogVersion(target, first.book) : independentReadingCandidate(first.book));
  };
  const disabled = busy;
  return <div className="book-reading-lookup">
    <p className="book-muted">暂未自动找到可确认的阅读版本，可以调整书名再搜一次。</p>
    <form ref={form} className="book-lookup-search" onSubmit={e => void search(e)}><input className="input" type="search" required aria-label="搜索阅读书名" placeholder="输入书名，自动查找阅读版本" maxLength={100} value={keyword} disabled={disabled} onChange={e => setKeyword(e.target.value)} /><button className="btn-primary" disabled={disabled || !keyword.trim()}>{busy ? '搜索中…' : '搜索'}</button>{busy && <button type="button" className="btn-ghost" onClick={() => { retryVerified.current = false; request.current?.abort(); setBusy(false); setError('已停止搜索，可以重新搜索。'); }}>停止</button>}</form>
    {busy ? <BookLookupProgress progress={progress} /> : <>
      <p role="status" className="book-muted">{books.length ? `找到 ${books.length} 个阅读版本 · 按章节数排序` : result ? '暂未找到可阅读版本，可换一个书名或添加书源。' : ''}</p>
      <div className="book-lookup-results" aria-label="可选书籍">{books.slice(0, count).map(option => {
        const candidate = option.candidates[0], book = option.book;
        return <article key={option.id} className="book-lookup-candidate"><BookCover key={book.cover} book={book} /><div><h4>{book.name}</h4><p>{book.author || '作者未提供'}</p>{book.intro && <p className="book-lookup-intro">{book.intro}</p>}{[book.publisher, book.translator && `译者 ${book.translator}`, book.isbn && `ISBN ${book.isbn}`].some(Boolean) && <p className="book-muted">{[book.publisher, book.translator && `译者 ${book.translator}`, book.isbn && `ISBN ${book.isbn}`].filter(Boolean).join(' · ')}</p>}<p className="book-lookup-match">目录 {candidate.chapterCount} 章</p>{candidate.match !== 'verified' && <p className="book-muted">{candidate.reason}</p>}<small className="book-lookup-attribution">{book.sourceName}</small><div className="book-inline-actions"><button className="btn-ghost" disabled={disabled} onClick={() => openBook(option)}>{candidate.match === 'unverified' ? '使用此版本（未核验）' : candidate.match === 'verified' ? '开始阅读' : '查看书籍'}</button></div></div></article>;
      })}</div>
      {count < books.length && <button className="btn-ghost" onClick={() => setCount(n => n + 12)}>展开更多书籍</button>}
      {!!result?.errors && <p className="book-muted">部分来源暂未完成查询，可稍后重试。</p>}
      {result?.timedOut && <p className="book-muted">已保留本次查询到的书籍。</p>}
    </>}
    {error && <p role="alert" className="book-error">{error}</p>}
    <button className="book-lookup-manage" onClick={onManage}>管理或添加书源</button>
  </div>;
}
