'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { drawHeroDeck, type HeroCandidate, type HeroDeck } from '@/lib/hero-shuffle';

/** Keep the current batch stable when ratings change or more recommendations arrive. */
export function useHeroDeck<T extends { id: string }>(items: T[], storageKey: string, kind: (item: T) => string, priority?: (item: T) => boolean, draw = drawHeroDeck) {
  const key = JSON.stringify(items.map(item => ({ id: item.id, kind: kind(item), priority: priority?.(item) })).sort((a, b) => a.id.localeCompare(b.id)));
  const pool = useMemo(() => JSON.parse(key) as HeroCandidate[], [key]);
  const deck = useRef<HeroDeck>({ ids: [], seen: [] }), initialized = useRef('');
  const [ids, setIds] = useState<string[]>([]);
  const advance = useCallback(() => {
    if (!pool.length) return;
    if (initialized.current !== storageKey) {
      initialized.current = storageKey; deck.current = { ids: [], seen: [] };
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
        if (Array.isArray(saved?.ids) && Array.isArray(saved?.seen)) deck.current = { ids: saved.ids.filter((id: unknown) => typeof id === 'string'), seen: saved.seen.filter((id: unknown) => typeof id === 'string') };
      } catch { /* Shuffle history is optional. */ }
    }
    deck.current = draw(pool, deck.current);
    setIds(deck.current.ids);
    try { localStorage.setItem(storageKey, JSON.stringify(deck.current)); } catch { /* Browsing works without storage. */ }
  }, [pool, storageKey, draw]);
  useEffect(() => {
    const valid = new Set(pool.map(item => item.id)), active = deck.current.ids.filter(id => valid.has(id));
    if (initialized.current !== storageKey || !active.length || ((!priority || draw !== drawHeroDeck) && active.length < Math.min(5, valid.size))) advance();
    else if (active.length !== deck.current.ids.length) { deck.current = { ...deck.current, ids: active }; setIds(active); }
  }, [pool, advance, storageKey, priority, draw]);
  return { items: ids.flatMap(id => { const item = items.find(candidate => candidate.id === id); return item ? [item] : []; }), advance, canAdvance: pool.length > 1 };
}
