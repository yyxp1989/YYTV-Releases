'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Icon } from './icon';

function isHeroControl(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('button, a, input, select, textarea, [role="button"], [contenteditable="true"]');
}

export function HeroCarousel<T extends { id: string }>({ items, title, label, onCycle, children, className = '', allowSingleCycle = false }: { items: T[]; title: (item: T) => string; label: string; onCycle: () => void; children: (item: T) => ReactNode; className?: string; allowSingleCycle?: boolean }) {
  const [selected, setSelected] = useState('');
  const selectedRef = useRef('');
  const select = (id: string) => { selectedRef.current = id; setSelected(id); };
  const [rotating, setRotating] = useState(true);
  const [dragging, setDragging] = useState(false);
  const frame = useRef<HTMLDivElement>(null), pointer = useRef<{ id: number; x: number; y: number } | null>(null), suppressClickUntil = useRef(0);
  const featured = items;
  const keys = JSON.stringify(featured.map((entry) => entry.id));
  const switchable = featured.length > 1 || (featured.length === 1 && allowSingleCycle);
  const move = useCallback((direction: number) => {
    if (!switchable) return;
    const ids: string[] = JSON.parse(keys);
    const index = Math.max(0, ids.indexOf(selectedRef.current));
    if (direction > 0 && index === ids.length - 1) { selectedRef.current = ''; setSelected(''); onCycle(); }
    else { const next = ids[(index + direction + ids.length) % ids.length]; selectedRef.current = next; setSelected(next); }
  }, [keys, onCycle, switchable]);
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setRotating(!preference.matches); apply();
    preference.addEventListener('change', apply); return () => preference.removeEventListener('change', apply);
  }, []);
  useEffect(() => {
    if (!rotating || dragging || !switchable) return;
    const timer = setInterval(() => {
      if (document.hidden || document.querySelector('[role="dialog"]')) return;
      move(1);
    }, 5000);
    return () => clearInterval(timer);
  }, [move, selected, rotating, dragging, switchable]);
  useEffect(() => {
    const element = frame.current;
    if (!element || !switchable) return;
    let distance = 0, lastAt = 0, consumed = false;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const x = event.deltaX || (event.shiftKey ? event.deltaY : 0), y = event.shiftKey && !event.deltaX ? 0 : event.deltaY;
      if (Math.abs(x) <= Math.abs(y)) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastAt > 220) { distance = 0; consumed = false; }
      lastAt = now;
      if (consumed) return;
      distance += x * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientWidth : 1);
      if (Math.abs(distance) >= 48) { move(distance > 0 ? 1 : -1); consumed = true; }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [move, switchable]);
  const cancelPointer = () => { pointer.current = null; setDragging(false); };
  const finishPointer = (event: PointerEvent<HTMLDivElement>) => {
    const start = pointer.current;
    if (!start || start.id !== event.pointerId) return;
    cancelPointer();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const x = event.clientX - start.x, y = event.clientY - start.y;
    if (Math.max(Math.abs(x), Math.abs(y)) > 8) suppressClickUntil.current = performance.now() + 500;
    if (Math.abs(x) >= 48 && Math.abs(x) > Math.abs(y) * 1.2) move(x < 0 ? 1 : -1);
  };
  const item = featured.find((x) => x.id === selected) || featured[0];
  return item ? <div ref={frame} className={`catalog-hero-frame ${className}${switchable ? ' is-switchable' : ''}${dragging ? ' is-dragging' : ''}`} role="region" aria-roledescription="轮播图" aria-label={label} tabIndex={switchable ? 0 : undefined}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClickUntil.current = 0;
      if (!switchable || isHeroControl(event.target)) return;
      pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }; setDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerUp={finishPointer} onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer} onDragStart={(event) => event.preventDefault()}
    onClickCapture={(event) => { if (performance.now() < suppressClickUntil.current) { suppressClickUntil.current = 0; event.preventDefault(); event.stopPropagation(); } }}
    onClick={(event) => { if (!isHeroControl(event.target)) move(1); }} onKeyDown={(event) => {
      if (event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) return;
      event.preventDefault(); move(event.key === 'ArrowLeft' ? -1 : 1);
    }}><HeroCrossfade item={item}>{children}</HeroCrossfade>
    {switchable && <div className="hero-controls">
      <div className="hero-choices" role="group" aria-label="切换推荐">{featured.map((movie, index) => <button key={`hero-slot-${index}`} type="button" aria-label={`推荐 ${index + 1}：${title(movie)}`} aria-pressed={movie.id === item.id} onClick={() => select(movie.id)}><span /></button>)}</div>
      <button className="hero-rotation" type="button" aria-label={rotating ? '暂停自动轮播' : '开启自动轮播'} title={rotating ? '暂停自动轮播' : '开启自动轮播'} onClick={() => setRotating((previous) => !previous)}><Icon name={rotating ? 'pause' : 'play'} className="w-4 h-4" /></button>
    </div>}
  </div> : null;
}

function HeroCrossfade<T extends { id: string }>({ item, children }: { item: T; children: (item: T) => ReactNode }) {
  const [slides, setSlides] = useState<{ current: T; previous: T | null }>({ current: item, previous: null });
  // Preserve the existing keyed layer so an interrupted fade continues from its current opacity.
  if (slides.current !== item) setSlides({ current: item, previous: slides.current.id !== item.id ? slides.current : slides.previous });
  useEffect(() => {
    if (!slides.previous) return;
    const timer = setTimeout(() => setSlides((current) => ({ ...current, previous: null })), 500);
    return () => clearTimeout(timer);
  }, [slides.previous, slides.current.id]);
  // Keep DOM order stable when reversing, so CSS does not treat a moved layer as a fresh entry.
  const layers = (slides.previous && slides.previous.id !== item.id ? [slides.previous, item] : [item]).sort((a, b) => a.id.localeCompare(b.id));
  return <div className="hero-stack">{layers.map((film) => {
    const active = film.id === item.id;
    return <div key={film.id} className={`hero-slide-layer ${active ? 'is-current' : 'is-exiting'}`} aria-hidden={active ? undefined : true} inert={!active}>{children(film)}</div>;
  })}</div>;
}
