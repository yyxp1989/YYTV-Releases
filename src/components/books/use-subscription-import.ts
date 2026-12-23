'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { bookApi } from '@/lib/books/client';
import { autoImportBookSubscription, resolveBookSubscription, type BookSubscriptionImportResult, type BookImportProgress } from '@/lib/books/subscription-import';
import { libraryDB, type BookSubscriptionDraft } from '@/lib/books/storage';
import type { BookSource, BookSourceHealth } from '@/lib/books/types';
import type { ReviewBookSources } from '@/lib/books/import-collisions';

export function useBookSubscriptionImport(onError: (message: string) => void, reviewSources: ReviewBookSources) {
  const controller = useRef<AbortController | null>(null), live = useRef(true);
  const [active, setActive] = useState(false), [phase, setPhase] = useState<'fetch' | 'review' | 'probe'>('fetch'), [progress, setProgress] = useState<BookImportProgress>({ completed: 0, total: 0, reused: 0 });
  const [result, setResult] = useState<BookSubscriptionImportResult | null>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; controller.current?.abort(); }; }, []);
  const cancel = useCallback(() => controller.current?.abort(), []);
  const run = useCallback(async (draft: BookSubscriptionDraft, file?: { sources: BookSource[]; name: string; preserveEnabled?: boolean }): Promise<BookSubscriptionImportResult | undefined> => {
    if (controller.current) return;
    const request = new AbortController(); controller.current = request;
    setActive(true); setResult(null); setPhase(file ? 'probe' : 'fetch'); setProgress({ completed: 0, total: 0, reused: 0 });
    try {
      const subscription = resolveBookSubscription(draft, await libraryDB.sourceGroups.toArray(), file?.name);
      let sources = file?.sources;
      if (!sources) {
        const res = await fetch('/api/books/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: subscription.url }), signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]) });
        const data = await res.json(); if (!res.ok) throw new Error(data.error || '书源下载失败'); sources = data.result.sources;
      }
      request.signal.throwIfAborted(); if (live.current) setPhase('review');
      const reviewed = await reviewSources(sources!, request.signal);
      if (!reviewed?.sources.length) return;
      request.signal.throwIfAborted(); if (live.current) setPhase('probe');
      const imported = await autoImportBookSubscription(reviewed.sources, subscription, { signal: request.signal, preserveEnabled: file?.preserveEnabled, probe: (source, signal) => bookApi<BookSourceHealth>(source, 'probe', {}, signal), onProgress: value => { if (live.current) setProgress(value); } });
      if (live.current) setResult(imported);
      return imported;
    } catch (error) { if (!request.signal.aborted && live.current) onError(error instanceof Error ? error.message : '订阅导入未完成，请重试'); }
    finally { if (controller.current === request) controller.current = null; if (live.current) setActive(false); }
  }, [onError, reviewSources]);
  return { active, phase, progress, result, dismiss: () => setResult(null), run, cancel };
}
