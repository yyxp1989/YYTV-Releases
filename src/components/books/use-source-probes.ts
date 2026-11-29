'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BookSource, BookSourceHealth } from '@/lib/books/types';
import { bookApi } from '@/lib/books/client';
import { saveSourceHealth } from '@/lib/books/storage';

export function useBookSourceProbes(onError: (message: string) => void) {
  const controller = useRef<AbortController | null>(null), live = useRef(true);
  const [active, setActive] = useState(false), [running, setRunning] = useState<string[]>([]), [progress, setProgress] = useState({ completed: 0, total: 0, cancelled: false });
  useEffect(() => { live.current = true; return () => { live.current = false; controller.current?.abort(); }; }, []);
  const cancel = useCallback(() => controller.current?.abort(), []);
  const run = useCallback(async (sources: BookSource[], keyword: string) => {
    if (controller.current || !sources.length) return;
    if (sources.length > 100) { onError('单次最多检测 100 个书源，请筛选或多选后分批检测'); return; }
    const request = new AbortController(); controller.current = request;
    setActive(true); setProgress({ completed: 0, total: sources.length, cancelled: false });
    let cursor = 0, completed = 0;
    await Promise.all(Array.from({ length: Math.min(2, sources.length) }, async () => {
      while (cursor < sources.length && !request.signal.aborted) {
        const source = sources[cursor++];
        if (live.current) setRunning(before => [...before, source.id]);
        try {
          const result = await bookApi<BookSourceHealth>(source, 'probe', { keyword }, request.signal, { verification: sources.length === 1 ? 'wait' : 'silent' });
          if (!request.signal.aborted) await saveSourceHealth(source, result);
        } catch (error) { if (!request.signal.aborted && live.current) onError(`${source.bookSourceName}：${error instanceof Error ? error.message : '检测请求未完成'}`); }
        finally { if (!request.signal.aborted) completed++; if (live.current) { setRunning(before => before.filter(id => id !== source.id)); setProgress({ completed, total: sources.length, cancelled: request.signal.aborted }); } }
      }
    }));
    if (controller.current === request) controller.current = null;
    if (live.current) { setActive(false); setRunning([]); setProgress({ completed, total: sources.length, cancelled: request.signal.aborted }); }
  }, [onError]);
  return { active, running, progress, run, cancel };
}
