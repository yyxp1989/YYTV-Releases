'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import type { AdultCoverCandidate } from '@/lib/adult-cover-match';
import { adultLibrary, type BoundAdultMetadata } from '@/lib/adult-library';
import { adultPlaybackCover, adultPlaybackCoverScan, lookupAdultSavedPlayback } from '@/lib/adult-playback-lookup';
import type { SourceConfig } from '@/lib/types';

type Target = { key: string; row: BoundAdultMetadata };
type Review = { rowId: string; updatedAt: number | undefined; candidates: AdultCoverCandidate[] };
type BatchState = {
  phase: 'queued' | 'running' | 'stopped' | 'complete';
  total: number;
  checked: number;
  matched: number;
  unmatched: number;
  incomplete: number;
  reviews: ReadonlyMap<string, Review>;
};

export type AdultPlaybackBatch = ReturnType<typeof useAdultPlaybackBatch>;

export function useAdultPlaybackBatch(sources: Record<AdultMediaSection, SourceConfig[]>, hidden: readonly string[]) {
  const client = useQueryClient();
  const active = useRef(new Map<AdultMediaSection, { controller: AbortController; sources: SourceConfig[]; started: boolean }>());
  const queue = useRef(Promise.resolve());
  const [runs, setRuns] = useState<Partial<Record<AdultMediaSection, BatchState>>>({});

  useEffect(() => {
    const tasks = active.current;
    return () => { for (const { controller } of tasks.values()) controller.abort(); };
  }, []);

  useEffect(() => {
    for (const [section, task] of active.current) {
      if (sources[section] !== task.sources || hidden.includes(section)) task.controller.abort();
    }
  }, [hidden, sources]);

  function start(section: AdultMediaSection, targets: Target[]) {
    const available = sources[section];
    if (!available.length || !targets.length || active.current.has(section)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const task = { controller, sources: available, started: false };
    active.current.set(section, task);
    let state: BatchState = {
      phase: 'queued', total: targets.length, checked: 0, matched: 0, unmatched: 0, incomplete: 0,
      reviews: runs[section]?.reviews ?? new Map(),
    };
    const publish = (changes: Partial<BatchState>) => {
      const next = { ...state, ...changes };
      state = next;
      setRuns(current => ({ ...current, [section]: next }));
    };
    publish({});
    // Both sections share a worker so bulk lookups cannot fan out against the same sources.
    queue.current = queue.current.then(async () => {
      signal.throwIfAborted();
      task.started = true;
      publish({ phase: 'running' });
      for (const { key, row } of targets) {
        signal.throwIfAborted();
        try {
          const current = await adultLibrary.metadata.get(row.id);
          signal.throwIfAborted();
          if (current?.state !== 'bound' || current.updatedAt !== row.updatedAt || current.manualPlayback) {
            publish({ checked: state.checked + 1 });
            continue;
          }
          const result = await lookupAdultSavedPlayback(section, available, row, signal);
          const cover = result.items.length || result.suggestions.length ? undefined : adultPlaybackCover(section, row);
          const scan = cover ? adultPlaybackCoverScan(client, section, available, row, cover) : undefined;
          if (scan) await scan.scan(AbortSignal.any([signal, AbortSignal.timeout(8000)]), undefined, 'index');
          signal.throwIfAborted();
          const progress = scan?.progress();
          const candidates = [...result.suggestions, ...progress?.candidates ?? []];
          if (candidates.length) {
            const reviews = new Map(state.reviews);
            reviews.set(key, { rowId: row.id, updatedAt: row.updatedAt, candidates });
            publish({ checked: state.checked + 1, reviews });
          } else if (result.items.length) publish({ checked: state.checked + 1, matched: state.matched + 1 });
          else if (result.incomplete || progress?.more || progress?.noReference || progress?.failed) {
            publish({ checked: state.checked + 1, incomplete: state.incomplete + 1 });
          } else publish({ checked: state.checked + 1, unmatched: state.unmatched + 1 });
        } catch {
          if (signal.aborted) break;
          publish({ checked: state.checked + 1, incomplete: state.incomplete + 1 });
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }).catch(() => {}).finally(() => {
      if (active.current.get(section) !== task) return;
      active.current.delete(section);
      publish({ phase: signal.aborted ? 'stopped' : 'complete' });
    });
  }

  function stop(section: AdultMediaSection) {
    const task = active.current.get(section);
    if (!task) return;
    task.controller.abort();
    if (task.started) return;
    active.current.delete(section);
    setRuns(current => {
      const run = current[section];
      return run ? { ...current, [section]: { ...run, phase: 'stopped' } } : current;
    });
  }

  return { runs, start, stop };
}
