'use client';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { READER_COLUMN_GAP, ReadingWheelGesture, pageFromOffset, paragraphAt, readingParagraphs, type ReadingPosition } from '@/lib/books/reading-layout';
import type { ReaderPreferences } from '@/lib/books/types';
import { Icon } from '../icon';

export interface ReaderSurfaceHandle { turn: (direction: -1 | 1) => void; screen: (direction: -1 | 1) => void; edge: (end: boolean) => void }
interface Props {
  content: string;
  title: string;
  subtitle: string;
  preferences: ReaderPreferences;
  initialPosition: ReadingPosition;
  blocked: boolean;
  hasNextChapter: boolean;
  onPosition: (position: ReadingPosition) => void;
  onPages: (page: number, count: number) => void;
  onBoundary: (direction: -1 | 1) => void;
  onNextChapter: () => void;
}

/** Browser column layout handles line wrapping: no screenshots, text slicing or clipped lines. */
export const ReaderSurface = forwardRef<ReaderSurfaceHandle, Props>(function ReaderSurface({ content, title, subtitle, preferences, initialPosition, blocked, hasNextChapter, onPosition, onPages, onBoundary, onNextChapter }, ref) {
  const paged = preferences.mode === 'paged';
  const paragraphs = useMemo(() => readingParagraphs(content), [content]);
  const length = paragraphs.at(-1)?.end || 0;
  const viewport = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), flow = useRef<HTMLElement>(null);
  const paragraphNodes = useRef<(HTMLParagraphElement | null)[]>([]);
  const last = useRef<ReadingPosition>({ ...initialPosition }), reflowing = useRef(true), blockedRef = useRef(blocked);
  const geometry = useRef({ page: 0, count: 1, stride: 1 }), [page, setPage] = useState(0);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null), pointer = useRef({ x: 0, y: 0, moved: false, selected: false });
  blockedRef.current = blocked;
  const rectAt = useCallback((character: number): DOMRect | null => {
    const target = paragraphAt(paragraphs, Math.max(0, Math.min(length - 1, character)));
    const node = paragraphNodes.current[target.index]?.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE || !node.textContent?.length) return null;
    const range = document.createRange();
    range.setStart(node, target.offset); range.setEnd(node, Math.min(node.textContent.length, target.offset + 1));
    return range.getBoundingClientRect();
  }, [paragraphs, length]);
  const firstCharacter = useCallback((isAfter: (rect: DOMRect) => boolean): number => {
    let low = 0, high = Math.max(0, length - 1);
    while (low < high) { const mid = Math.floor((low + high) / 2), rect = rectAt(mid); if (!rect || isAfter(rect)) high = mid; else low = mid + 1; }
    return low;
  }, [length, rectAt]);
  const commit = useCallback((position: ReadingPosition) => { last.current = position; onPosition(position); }, [onPosition]);
  const scrollPosition = useCallback((): ReadingPosition => {
    const element = viewport.current;
    if (!element) return last.current;
    const top = element.getBoundingClientRect().top + 10;
    return { offset: Math.max(0, Math.min(1, element.scrollTop / Math.max(1, element.scrollHeight - element.clientHeight))), characterOffset: firstCharacter(rect => rect.bottom > top) };
  }, [firstCharacter]);
  const setPagePosition = useCallback((next: number, preserve?: number) => {
    const g = geometry.current, target = Math.max(0, Math.min(g.count - 1, next));
    g.page = target; if (flow.current) flow.current.style.transform = `translate3d(${-target * g.stride}px,0,0)`;
    setPage(target); onPages(target, g.count);
    const left = flow.current?.getBoundingClientRect().left || 0;
    const characterOffset = preserve ?? (target === 0 ? 0 : firstCharacter(rect => rect.left - left >= target * g.stride - 1));
    commit({ offset: target / Math.max(1, g.count - 1), characterOffset });
  }, [commit, firstCharacter, onPages]);
  const reflow = useCallback(() => {
    const container = viewport.current, article = flow.current, stage = frame.current;
    if (!container || !article || !stage) return;
    reflowing.current = true;
    const anchor = last.current, character = anchor.characterOffset === undefined ? undefined : Math.max(0, Math.min(length - 1, anchor.characterOffset));
    if (paged) {
      const stride = stage.clientWidth + READER_COLUMN_GAP;
      const count = Math.max(1, Math.ceil((article.scrollWidth + READER_COLUMN_GAP - 2) / stride));
      geometry.current = { ...geometry.current, count, stride };
      const rect = character === undefined ? null : rectAt(character);
      const target = rect ? Math.floor((rect.left - article.getBoundingClientRect().left + 1) / stride) : pageFromOffset(anchor.offset, count);
      setPagePosition(target, character);
    } else {
      article.style.transform = '';
      if (character === undefined) container.scrollTop = anchor.offset * Math.max(0, container.scrollHeight - container.clientHeight);
      else if (character === 0) container.scrollTop = 0;
      else { const rect = rectAt(character); if (rect) container.scrollTop += rect.top - container.getBoundingClientRect().top - 12; }
      const current = scrollPosition(); commit(current); onPages(0, 1);
    }
    requestAnimationFrame(() => { reflowing.current = false; });
  }, [paged, length, rectAt, setPagePosition, commit, onPages, scrollPosition]);
  useLayoutEffect(() => {
    reflow();
    const observer = new ResizeObserver(reflow);
    if (viewport.current) observer.observe(viewport.current);
    if (frame.current) observer.observe(frame.current);
    document.fonts.addEventListener('loadingdone', reflow);
    return () => { observer.disconnect(); document.fonts.removeEventListener('loadingdone', reflow); };
  }, [reflow, preferences.fontSize, preferences.lineHeight, preferences.width, preferences.font]);
  const turn = useCallback((direction: -1 | 1) => {
    if (blockedRef.current || reflowing.current) return;
    const g = geometry.current, next = g.page + direction;
    if (next < 0 || next >= g.count) onBoundary(direction);
    else setPagePosition(next);
  }, [onBoundary, setPagePosition]);
  const screen = useCallback((direction: -1 | 1) => {
    if (blockedRef.current) return;
    const element = viewport.current; if (!element) return;
    const line = preferences.fontSize * preferences.lineHeight;
    element.scrollBy({ top: direction * Math.max(line, Math.floor(element.clientHeight * .9 / line) * line), behavior: 'instant' });
  }, [preferences.fontSize, preferences.lineHeight]);
  useImperativeHandle(ref, () => ({ turn, screen, edge: end => { if (blockedRef.current) return; if (paged) setPagePosition(end ? geometry.current.count - 1 : 0); else if (viewport.current) viewport.current.scrollTop = end ? viewport.current.scrollHeight : 0; } }), [turn, screen, paged, setPagePosition]);
  useEffect(() => {
    const element = viewport.current; if (!element || !paged) return;
    const gesture = new ReadingWheelGesture();
    const wheel = (event: WheelEvent) => {
      if (blockedRef.current || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const direction = gesture.feed(event.deltaX, event.deltaY, event.deltaMode, performance.now(), element.clientHeight);
      if (direction) turn(direction);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [paged, turn]);
  useEffect(() => () => { if (clickTimer.current) clearTimeout(clickTimer.current); }, []);
  return <div ref={viewport} className={`reader-scroll reader-surface ${paged ? 'is-paged' : 'is-scrolling'}`} tabIndex={0} aria-label="书籍正文" data-page={page + 1}
    onScroll={() => { if (!paged && !reflowing.current) commit(scrollPosition()); }}
    onPointerDown={event => { if (clickTimer.current) clearTimeout(clickTimer.current); pointer.current = { x: event.clientX, y: event.clientY, moved: false, selected: window.getSelection()?.isCollapsed === false }; }}
    onPointerMove={event => { if (Math.hypot(event.clientX - pointer.current.x, event.clientY - pointer.current.y) > 6) pointer.current.moved = true; }}
    onDoubleClick={() => { if (clickTimer.current) clearTimeout(clickTimer.current); }}
    onClick={event => {
      if (!paged || blocked || event.button !== 0 || event.detail > 1 || pointer.current.moved || pointer.current.selected || (event.target instanceof Element && event.target.closest('a,button,input,select,textarea,[contenteditable=true]'))) return;
      const rect = viewport.current!.getBoundingClientRect(), direction = event.clientX - rect.left < rect.width * .25 ? -1 : 1;
      clickTimer.current = setTimeout(() => { if (window.getSelection()?.isCollapsed !== false) turn(direction); }, 300);
    }}>
    <div className="reader-page-stage" ref={frame}><article className="reader-document" ref={flow}>
      <header className="reader-chapter-heading"><p className="reader-chapter-number">{subtitle}</p><h1>{title}</h1></header>
      <div className="reader-text">{paragraphs.map((p, i) => <p key={i} ref={element => { paragraphNodes.current[i] = element; }} data-reading-paragraph={i}>{p.text}</p>)}</div>
      <div className="reader-chapter-end"><span>本章完</span><button className="btn-primary" disabled={!hasNextChapter} onClick={onNextChapter}>{hasNextChapter ? '阅读下一章' : '已到当前最新章节'}<Icon name="chevronRight" /></button></div>
    </article></div>
  </div>;
});
