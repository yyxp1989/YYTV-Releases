'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icon';

export function MediaShelf({ title, children, hint, action, controls = false }: { title: string; children: ReactNode; hint?: string; action?: ReactNode; controls?: boolean }) {
  const id = useId(), rail = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const element = rail.current; if (!controls || !element) return;
    const update = () => {
      const left = element.scrollLeft > 2, right = element.scrollLeft + element.clientWidth < element.scrollWidth - 2;
      setEdges(previous => previous.left === left && previous.right === right ? previous : { left, right });
    };
    update();
    const resize = new ResizeObserver(update), changes = new MutationObserver(update);
    resize.observe(element); changes.observe(element, { childList: true }); element.addEventListener('scroll', update, { passive: true });
    return () => { resize.disconnect(); changes.disconnect(); element.removeEventListener('scroll', update); };
  }, [controls]);
  const move = (direction: number) => {
    const element = rail.current; if (element) element.scrollBy({ left: direction * element.clientWidth * .8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return <section className="media-shelf" aria-labelledby={id}>
    <div className="shelf-heading"><div><h2 id={id}>{title}</h2>{hint && <p>{hint}</p>}</div><div className="shelf-actions">{action}{controls && (edges.left || edges.right) && <div className="shelf-scroll-buttons"><button type="button" disabled={!edges.left} aria-label={`向左浏览${title}`} title="向左浏览" onClick={() => move(-1)}><Icon name="chevronLeft" /></button><button type="button" disabled={!edges.right} aria-label={`向右浏览${title}`} title="向右浏览" onClick={() => move(1)}><Icon name="chevronRight" /></button></div>}</div></div>
    <div ref={rail} className="media-rail" role="region" aria-label={`${title}片单`} tabIndex={0} onKeyDown={(event) => {
      if (event.target !== event.currentTarget || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault(); move(event.key === 'ArrowLeft' ? -1 : 1);
    }}>{children}</div>
  </section>;
}
