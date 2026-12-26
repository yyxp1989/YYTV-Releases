'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { type SharedBook } from '@/lib/friends';
import { savedBookMatch, sharedBookTarget } from '@/lib/books/book-share';
import { findCatalogVersions, independentReadingCandidate, type CatalogLookupProgress } from '@/lib/books/catalog-lookup';
import { preferredBookSources, sourceFingerprint } from '@/lib/books/source-health';
import type { LibraryBook } from '@/lib/books/types';
import { Drawer } from '../drawer';
import { BookCover } from './book-card';
import { BookLookupProgress } from './book-lookup-progress';
import { BookReadingLookup } from './book-reading-lookup';
import { BookSourcesDrawer } from './book-sources';
import { useReadingBooks, useReadingSources } from './use-reading-library';

export function SharedBookLookup({ work, onResolved, onClose }: {
  work: SharedBook; onResolved: (book: LibraryBook) => void; onClose: () => void;
}) {
  const target = useMemo(() => sharedBookTarget(work), [work]);
  const comic = work.kind === 'comic';
  const [manage, setManage] = useState(false);
  const [progress, setProgress] = useState<CatalogLookupProgress | null>(null);
  const { sources } = useReadingSources();
  const saved = useReadingBooks();
  const enabled = useMemo(() => preferredBookSources((sources || []).filter(source =>
    source.enabled && (source.bookSourceType === 2) === comic)), [sources, comic]);
  const existing = useMemo(() => saved && savedBookMatch(target, saved, new Set(enabled.map(s => s.id))), [saved, enabled, target]);
  const versions = useQuery({
    queryKey: ['shared-book-versions', target.id, enabled.map(s => [s.id, sourceFingerprint(s)])],
    enabled: !manage && !!saved && !existing && enabled.length > 0,
    queryFn: ({ signal }) => findCatalogVersions(target, enabled, AbortSignal.any([signal, AbortSignal.timeout(45000)]),
      undefined, { onProgress: value => { if (!signal.aborted) setProgress(value); } }),
    staleTime: 60_000, retry: false,
  });
  const matched = versions.data?.versions.find(v => v.verified)?.book;
  useEffect(() => {
    if (manage || !saved) return;
    if (existing) onResolved(existing);
    else if (matched) onResolved(independentReadingCandidate(matched));
  }, [manage, saved, existing, matched, onResolved]);

  if (manage) return <BookSourcesDrawer open initialType={comic ? 'comic' : 'text'} onClose={() => setManage(false)} />;
  return <Drawer open onClose={onClose} title={comic ? '漫画详情' : '书籍详情'} width="max-w-[820px]" className="book-detail-drawer">
    <section className="book-detail-header"><BookCover book={target} /><div>
      <p className="book-eyebrow">观影搭子推荐</p><h1>{target.name}</h1>
      <p className="book-detail-author">{target.author || '作者未提供'}</p>
    </div></section>
    <section className="book-catalog-versions" aria-label="阅读版本">
      {!sources || !saved || existing || matched ? <p role="status">正在读取本机书架…</p> :
        !enabled.length ? <button className="btn-primary" onClick={() => setManage(true)}>{comic ? '添加漫画源' : '添加阅读书源'}</button> :
        versions.isPending ? <BookLookupProgress progress={progress} /> :
        <BookReadingLookup key={versions.dataUpdatedAt} target={target} sources={enabled} initial={versions.data}
          onResolved={onResolved} onManage={() => setManage(true)} />}
    </section>
  </Drawer>;
}
