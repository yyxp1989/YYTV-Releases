'use client';
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { Drawer } from '../drawer';
import { Icon } from '../icon';
import { BookShelf } from './book-shelf';

const SIZE = 52, MARGIN = 12;
const bounded = (point: { x: number; y: number }) => ({ x: Math.max(MARGIN, Math.min(point.x, window.innerWidth - SIZE - MARGIN)), y: Math.max(MARGIN, Math.min(point.y, window.innerHeight - SIZE - MARGIN)) });
export function FloatingBookShelf() {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null), [dragging, setDragging] = useState(false), [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const button = useRef<HTMLButtonElement>(null), pointer = useRef<{ id: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null), suppressClick = useRef(false), tooltip = useId();
  useEffect(() => {
    const resize = () => setPosition(current => current ? bounded(current) : null), detail = () => setOpen(false);
    window.addEventListener('resize', resize); window.addEventListener('yytv:book-detail', detail);
    return () => { window.removeEventListener('resize', resize); window.removeEventListener('yytv:book-detail', detail); };
  }, []);
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick.current = false;
    const rect = event.currentTarget.getBoundingClientRect(); pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const active = pointer.current; if (!active || active.id !== event.pointerId) return;
    const dx = event.clientX - active.x, dy = event.clientY - active.y;
    if (!active.moved && Math.hypot(dx, dy) < 6) return;
    active.moved = true; setDragging(true); setPosition(bounded({ x: active.left + dx, y: active.top + dy }));
  };
  const finish = (event: PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const active = pointer.current; if (!active || active.id !== event.pointerId) return;
    pointer.current = null; setDragging(false); suppressClick.current = active.moved || cancelled;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const close = () => { setOpen(false); requestAnimationFrame(() => button.current?.focus()); };
  return <><button ref={button} type="button" className={`book-shelf-floating${dragging ? ' is-dragging' : ''}${position && position.x < 92 ? ' tooltip-right' : ''}`} style={position ? { left: position.x, top: position.y, right: 'auto', transform: 'none' } : undefined} aria-label="书架" aria-describedby={tooltip} aria-haspopup="dialog" aria-expanded={open} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={e => finish(e, true)} onLostPointerCapture={() => { if (pointer.current?.moved) suppressClick.current = true; pointer.current = null; setDragging(false); }} onClick={event => { if (suppressClick.current && event.detail !== 0) { event.preventDefault(); suppressClick.current = false; return; } suppressClick.current = false; setQuery(''); setOpen(true); }}><Icon name="book" /><span id={tooltip} role="tooltip" className="book-shelf-floating-tooltip">书架</span></button>
    {open && <Drawer open onClose={close} title="书架" width="max-w-[1000px]" className="book-follow-drawer book-shelf-drawer" subheader={<input className="input w-full" type="search" aria-label="搜索书架" placeholder="搜索书名、作者…" value={query} onChange={e => setQuery(e.target.value)} />}><BookShelf query={query} onDiscover={close} /></Drawer>}
  </>;
}
