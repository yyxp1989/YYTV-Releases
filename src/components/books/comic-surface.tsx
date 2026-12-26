'use client';
import { readComicImage } from '@/lib/books/local-cache';
import Image from 'next/image';
import { useQuery } from '@tanstack/react-query';
import { sourceFingerprint } from '@/lib/books/source-health';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { BookChapter, BookSource, ComicPage, LibraryBook, ReaderPreferences } from '@/lib/books/types';
import { ReadingWheelGesture, type ReadingPosition } from '@/lib/books/reading-layout';
import type { ReaderSurfaceHandle } from './reader-surface';

interface Props {
  images: ComicPage[]; source: BookSource; book: LibraryBook; chapter: BookChapter;
  preferences: ReaderPreferences; initialPosition: ReadingPosition; blocked: boolean;
  onPosition: (position: ReadingPosition) => void; onPages: (page: number, count: number) => void;
  onBoundary: (direction: -1 | 1) => void;
}
function ComicImage({ page, index, source, book, chapter, onReady }: { page: ComicPage; index: number; source: BookSource; book: LibraryBook; chapter: BookChapter; onReady: (index: number, ratio: number) => void }) {
  const [url, setUrl] = useState(''), [decodeError, setDecodeError] = useState('');
  const image = useQuery({ queryKey: ['comic-image', source.id, sourceFingerprint(source), chapter.url, page], staleTime: 5 * 60 * 1000, gcTime: 1000, retry: false,
    queryFn: async ({ signal }) => {
      return readComicImage(source, book, chapter, page, signal);
    },
  });
  useEffect(() => {
    if (!image.data) { setUrl(''); return; }
    const blobUrl = URL.createObjectURL(image.data); setUrl(blobUrl); setDecodeError('');
    return () => URL.revokeObjectURL(blobUrl);
  }, [image.data]);
  const error = image.error?.message || decodeError;
  return error ? <div className="comic-image-state" role="alert"><p>第 {index + 1} 页 · {error}</p><button className="btn-ghost" onClick={event => { event.stopPropagation(); setDecodeError(''); void image.refetch(); }}>重试此页</button></div> : url ? <Image unoptimized src={url} width={1200} height={1800} alt={`第 ${index + 1} 页`} draggable={false} onLoad={event => { const node = event.currentTarget; onReady(index, node.naturalWidth / node.naturalHeight); }} onError={() => setDecodeError('图片解码失败，请重试')} /> : <div className="comic-image-state" role="status">正在加载第 {index + 1} 页…</div>;
}

export const ComicSurface = forwardRef<ReaderSurfaceHandle, Props>(function ComicSurface({ images, source, book, chapter, preferences, initialPosition, blocked, onPosition, onPages, onBoundary }, ref) {
  const mode = preferences.comicMode || 'single', scroll = mode === 'scroll', step = mode === 'double' ? 2 : 1;
  const initial = Math.max(0, Math.min(images.length - 1, initialPosition.pageIndex ?? Math.round(initialPosition.offset * Math.max(0, images.length - 1))));
  const [page, setPage] = useState(initial), [ratios, setRatios] = useState<Record<number, number>>({});
  const viewport = useRef<HTMLDivElement>(null), nodes = useRef<(HTMLElement | null)[]>([]), position = useRef<ReadingPosition>({ ...initialPosition, pageIndex: initial });
  const pageRef = useRef(initial), ready = useRef(false), blockedRef = useRef(blocked), restoring = useRef(true), previousMode = useRef(mode), gesture = useRef(new ReadingWheelGesture());
  blockedRef.current = blocked;
  const publish = useCallback((index: number, pageOffset = 0) => {
    const current = Math.max(0, Math.min(images.length - 1, index));
    pageRef.current = current; setPage(current);
    position.current = { offset: current / Math.max(1, images.length - 1), pageIndex: current, pageOffset };
    onPages(current, images.length); onPosition(position.current);
  }, [images.length, onPages, onPosition]);
  const jump = useCallback((index: number, pageOffset = 0) => {
    if (scroll && viewport.current && nodes.current[index]) {
      const node = nodes.current[index]!;
      viewport.current.scrollTop = node.offsetTop + pageOffset * Math.max(0, node.offsetHeight - 1);
    }
    publish(index, pageOffset);
  }, [scroll, publish]);
  const turn = useCallback((direction: -1 | 1) => {
    if (blockedRef.current) return;
    const next = pageRef.current + direction * step;
    if (next < 0 || next >= images.length) { onBoundary(direction); return; }
    jump(next);
  }, [images.length, step, onBoundary, jump]);
  useImperativeHandle(ref, () => ({ turn, screen: direction => viewport.current?.scrollBy({ top: direction * viewport.current.clientHeight * .9 }), edge: end => jump(end ? images.length - 1 : 0) }), [turn, jump, images.length]);
  useLayoutEffect(() => {
    if (!scroll) { restoring.current = false; return; }
    restoring.current = true;
    const saved = position.current, frame = requestAnimationFrame(() => {
      const node = nodes.current[saved.pageIndex || 0];
      if (node && viewport.current) viewport.current.scrollTop = node.offsetTop + (saved.pageOffset || 0) * Math.max(0, node.offsetHeight - 1);
      restoring.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [scroll, preferences.comicZoom, ratios]);
  useEffect(() => {
    onPages(pageRef.current, images.length);
    if (previousMode.current !== mode) { previousMode.current = mode; setPage(pageRef.current); }
  }, [mode, images.length, onPages]);
  const imageReady = useCallback((index: number, ratio: number) => {
    setRatios(values => values[index] === ratio ? values : { ...values, [index]: ratio });
    if (index === pageRef.current && !ready.current) { ready.current = true; publish(index, position.current.pageOffset || 0); }
  }, [publish]);
  useEffect(() => {
    const element = viewport.current; if (!element || scroll) return;
    const handler = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || blockedRef.current || event.target instanceof HTMLElement && event.target.closest('button,input,select')) return;
      if (element.scrollHeight > element.clientHeight + 4 && Math.abs(event.deltaY) > Math.abs(event.deltaX)) return;
      event.preventDefault(); const direction = gesture.current.feed(event.deltaX, event.deltaY, event.deltaMode, event.timeStamp, element.clientHeight);
      if (direction) turn(preferences.comicDirection === 'rtl' && Math.abs(event.deltaX) > Math.abs(event.deltaY) ? direction === 1 ? -1 : 1 : direction);
    };
    element.addEventListener('wheel', handler, { passive: false }); return () => element.removeEventListener('wheel', handler);
  }, [scroll, turn, preferences.comicDirection]);
  const pointer = useRef({ x: 0, y: 0 });
  const rendered = scroll ? images.map((image, index) => ({ image, index })) : images.slice(page, page + step).map((image, index) => ({ image, index: page + index }));
  return <div ref={viewport} className={`reader-scroll comic-viewport comic-${mode}`} tabIndex={0} aria-label="漫画阅读区域" style={{ '--comic-zoom': (preferences.comicZoom || 100) / 100 } as CSSProperties}
    onScroll={() => {
      if (!scroll || restoring.current || !ready.current || blockedRef.current) return;
      const element = viewport.current; if (!element) return;
      const middle = element.scrollTop + Math.min(60, element.clientHeight / 4);
      let index = 0;
      for (let i = 0; i < nodes.current.length; i++) { if ((nodes.current[i]?.offsetTop ?? Infinity) > middle) break; index = i; }
      const node = nodes.current[index]; publish(index, node ? Math.max(0, Math.min(1, (element.scrollTop - node.offsetTop) / Math.max(1, node.offsetHeight - 1))) : 0);
    }}
    onPointerDown={event => { pointer.current = { x: event.clientX, y: event.clientY }; }}
    onClick={event => {
      if (scroll || blockedRef.current || event.detail > 1 || (preferences.comicZoom || 100) > 100 || Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) > 8 || (event.target instanceof HTMLElement && event.target.closest('button,a,input,select'))) return;
      const box = event.currentTarget.getBoundingClientRect(), left = (event.clientX - box.left) / box.width < .25;
      turn(preferences.comicDirection === 'rtl' ? left ? 1 : -1 : left ? -1 : 1);
    }}>
    <div className="comic-pages" dir={preferences.comicDirection || 'ltr'}>{rendered.map(({ image, index }) => <section className="comic-page" ref={node => { nodes.current[index] = node; }} key={image.url} data-comic-page={index + 1} style={scroll ? { aspectRatio: ratios[index] || 2 / 3 } : undefined}>
      {Math.abs(index - page) <= 3 ? <ComicImage page={image} index={index} source={source} book={book} chapter={chapter} onReady={imageReady} /> : <span className="comic-placeholder">第 {index + 1} 页</span>}
    </section>)}</div>
    {!scroll && <div className="comic-preload" aria-hidden="true">{images.slice(page + step, page + step + 1).map((image, offset) => <ComicImage key={image.url} page={image} index={page + step + offset} source={source} book={book} chapter={chapter} onReady={imageReady} />)}</div>}
    {scroll && page >= images.length - 1 && <div className="comic-chapter-end"><button className="btn-ghost" onClick={() => onBoundary(1)}>继续下一话</button></div>}
  </div>;
});
