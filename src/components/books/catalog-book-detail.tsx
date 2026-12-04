'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { Drawer } from '../drawer';
import { Icon } from '../icon';
import { useToast } from '../toast';
import { BookCover } from './book-card';
import { BookShelfButton } from './book-shelf-button';
import { BookAuthorLink } from './book-author-link';
import { libraryDB, saveLibraryBook } from '@/lib/books/storage';
import { bookCatalogRequest } from '@/lib/books/client';
import { preferredBookSources, sourceFingerprint } from '@/lib/books/source-health';
import { activeBookSources } from '@/lib/books/source-groups';
import { attachCatalogVersion } from '@/lib/books/catalog-model';
import { findCatalogVersions, type CatalogLookupProgress } from '@/lib/books/catalog-lookup';
import type { LibraryBook } from '@/lib/books/types';
import { BookReadingLookup } from './book-reading-lookup';
import { BookLookupProgress } from './book-lookup-progress';

export function CatalogBookDetail({ initial, onClose, onResolved }: { initial: LibraryBook; onClose: () => void; onResolved: (book: LibraryBook) => void }) {
  const { toast } = useToast(), chosen = useRef(false);
  const [progress, setProgress] = useState<CatalogLookupProgress | null>(null);
  const saved = useLiveQuery(() => libraryDB.books.get(initial.id), [initial.id]);
  const sources = useLiveQuery(() => libraryDB.sources.toArray(), []), groups = useLiveQuery(() => libraryDB.sourceGroups.toArray(), []);
  const comic = initial.contentType === 'comic';
  const enabled = useMemo(() => preferredBookSources(groups ? activeBookSources(sources || [], groups).filter(source => (source.bookSourceType === 2) === comic) : []), [sources, groups, comic]);
  const metadata = useQuery({ queryKey: ['book-catalog-detail', initial.catalog!.provider, initial.catalog!.itemId], queryFn: ({ signal }) => bookCatalogRequest<LibraryBook>(initial.catalog!, signal), placeholderData: initial, staleTime: 60 * 60 * 1000, retry: false });
  const book = { ...(metadata.data || initial), id: initial.id, name: initial.name, author: initial.author };
  const versions = useQuery({ queryKey: ['book-reading-versions', initial.id, metadata.dataUpdatedAt, enabled.map(s => `${s.id}:${sourceFingerprint(s)}`)], enabled: !metadata.isFetching && sources !== undefined && groups !== undefined,
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      return { ...await findCatalogVersions(book, enabled, AbortSignal.any([signal, AbortSignal.timeout(45000)]), undefined, { onProgress: value => { if (!signal.aborted) setProgress(value); } }), available: enabled.length };
    }, staleTime: 5 * 60 * 1000, retry: false });
  const automatic = versions.data?.versions.find(v => v.verified)?.book;
  const refetchVersions = versions.refetch, findingVersions = versions.isFetching || versions.isPending;
  useEffect(() => { const ready = (e: Event) => { if (findingVersions && enabled.some(source => source.id === (e as CustomEvent).detail?.sourceId)) void refetchVersions(); }; window.addEventListener('yytv:book-verified', ready); return () => window.removeEventListener('yytv:book-verified', ready); }, [enabled, findingVersions, refetchVersions]);
  useEffect(() => { if (!automatic || chosen.current) return; chosen.current = true; onResolved(attachCatalogVersion({ ...(metadata.data || initial), id: initial.id, name: initial.name, author: initial.author }, automatic)); }, [automatic, onResolved, metadata.data, initial]);
  return <Drawer open onClose={onClose} title={comic ? '漫画详情' : '书籍详情'} width="max-w-[820px]" className="book-detail-drawer" headerAction={<button type="button" className="btn-ghost book-detail-follow" aria-pressed={!!saved?.followed} title={saved?.followed ? '移出备选书单' : '加入备选书单'} onClick={() => void saveLibraryBook(book, { followed: !saved?.followed }).catch(() => toast('关注保存失败', 'error'))}><Icon name={saved?.followed ? 'check' : 'plus'} />{saved?.followed ? '已加入书单' : '加入备选书单'}</button>}>
    <section className="book-detail-header"><BookCover key={book.cover} book={book} /><div><p className="book-eyebrow">{book.sourceName} · {comic ? '漫画' : book.catalog?.kind === 'publication' ? '出版图书' : '网络小说'}</p><h1>{book.name}</h1><BookAuthorLink book={book} onNavigate={onClose} /><div className="book-detail-tags">{book.kind && <span>{book.kind}</span>}{book.catalog?.rating && <span>豆瓣 {book.catalog.rating.toFixed(1)}</span>}{book.catalog?.publisher && <span>{book.catalog.publisher}</span>}{book.catalog?.publishedAt && <span>{book.catalog.publishedAt}</span>}</div>{book.catalog?.translator && <p className="book-muted">译者：{book.catalog.translator}</p>}{book.catalog?.isbn && <p className="book-muted">ISBN：{book.catalog.isbn}</p>}<div className="book-inline-actions"><BookShelfButton book={book} onShelf={saved?.onShelf} /><a className="btn-ghost" href={initial.catalog!.url} target="_blank" rel="noreferrer">平台详情<Icon name="chevronRight" /></a></div></div></section>
    <section className="book-catalog-versions" aria-label="阅读版本"><h3>阅读</h3>
      {metadata.isFetching ? <p role="status" className="book-muted">正在读取书籍资料…</p> : automatic ? <p role="status" className="book-muted">已找到阅读版本，正在打开…</p> : versions.isPending || versions.isFetching ? <BookLookupProgress progress={progress} /> : versions.data?.available === 0 ? <><p>{comic ? '添加漫画源后，可以自动查找阅读版本。也可以先加入书架，稍后再读。' : '添加阅读书源后，可以在 YYTV 内查找这本书。你也可以先加入书架，稍后再读。'}</p><button className="btn-primary" onClick={() => { onClose(); window.dispatchEvent(new Event('yytv:book-source-manager')); }}>{comic ? '添加漫画源' : '添加阅读书源'}</button></> : <BookReadingLookup key={versions.dataUpdatedAt} target={book} sources={enabled} initial={versions.data} onResolved={onResolved} onManage={() => { onClose(); window.dispatchEvent(new Event('yytv:book-source-manager')); }} />}
    </section>
    {metadata.isError && <p className="book-muted">详细资料暂未刷新，正在展示榜单已提供的信息。</p>}
    <div className="book-detail-intro"><h3>内容简介</h3><p>{book.intro || '平台暂未提供简介。'}</p></div>
  </Drawer>;
}
