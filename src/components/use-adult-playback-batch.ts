'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prepareBatchCoverSearch } from '@/lib/adult-batch-cover-index';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import type { AdultCoverCandidate } from '@/lib/adult-cover-match';
import { startCoverTask, waitForCoverWork, type CoverTask } from '@/lib/adult-cover-task';
import { adultLibrary, indexedAnimeRankReference, type BoundAdultMetadata } from '@/lib/adult-library';
import { adultPlaybackCover, adultPlaybackCoverScan, lookupAdultSavedPlayback } from '@/lib/adult-playback-lookup';
import { matchJavDbAnimeIndex, type AnimeIndexOutcome } from '@/lib/javdb-anime-matching';
import type { ProfessionalRankEntry } from '@/lib/adult-professional-rankings';
import { ApiError } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import type { SourceConfig } from '@/lib/types';

type Target = { key: string; row: BoundAdultMetadata };
type Review = { rowId: string; updatedAt: number | undefined; candidates: AdultCoverCandidate[] };
type IndexedReview = { entry: ProfessionalRankEntry; row: BoundAdultMetadata; candidates: AdultCoverCandidate[] };
type BatchState = {
  phase: 'queued' | 'running' | 'stopped' | 'complete';
  total: number;
  checked: number;
  matched: number;
  unmatched: number;
  incomplete: number;
  reviews: ReadonlyMap<string, Review>;
  indexedReviews: ReadonlyMap<string, IndexedReview>;
  animeIndex?: AnimeIndexOutcome;
  message?: string;
};

export type AdultPlaybackBatch = ReturnType<typeof useAdultPlaybackBatch>;

export function useAdultPlaybackBatch(sources: Record<AdultMediaSection, SourceConfig[]>, hidden: readonly string[],
  onRankEnrich: (entry: ProfessionalRankEntry) => void, desktop: boolean, clearing: boolean) {
  const client = useQueryClient();
  const chain = useAppStore(state => state.adultMetadataChain);
  const active = useRef(new Map<AdultMediaSection, { controller: AbortController; sources: SourceConfig[]; started: boolean; chain: 'web' | 'app' }>());
  const queue = useRef(Promise.resolve());
  const [runs, setRuns] = useState<Partial<Record<AdultMediaSection, BatchState>>>({});

  useEffect(() => {
    const tasks = active.current;
    return () => { for (const { controller } of tasks.values()) controller.abort(); };
  }, []);

  useEffect(() => {
    for (const [section, task] of active.current) {
      if (clearing || sources[section] !== task.sources || hidden.includes(section) || section === 'anime' && chain !== task.chain) task.controller.abort();
    }
  }, [chain, clearing, hidden, sources]);

  function start(section: AdultMediaSection, targets: Target[]) {
    const available = sources[section];
    const discoverAnime = section === 'anime' && desktop;
    if (clearing || !available.length || !targets.length && !discoverAnime || active.current.has(section)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const task = { controller, sources: available, started: false, chain };
    active.current.set(section, task);
    let state: BatchState = {
      phase: 'queued', total: targets.length, checked: 0, matched: 0, unmatched: 0, incomplete: 0,
      reviews: runs[section]?.reviews ?? new Map(),
      indexedReviews: new Map(),
    };
    const publish = (changes: Partial<BatchState>) => {
      const next = { ...state, ...changes };
      state = next;
      setRuns(current => ({ ...current, [section]: next }));
    };
    publish({});
    let coverSearch: Awaited<ReturnType<typeof prepareBatchCoverSearch>> | null;
    async function run(scope: CoverTask) {
      if (discoverAnime) {
        try {
          await matchJavDbAnimeIndex(client, chain, available, signal, scope, animeIndex => publish({ animeIndex }), result => {
            signal.throwIfAborted();
            if (result.matched) {
              publish({ matched: state.matched + 1 });
              if (useAppStore.getState().adultAutoMetadata) onRankEnrich(result.entry);
            } else {
              const row = indexedAnimeRankReference(result.entry);
              const indexedReviews = new Map(state.indexedReviews);
              indexedReviews.set(row.match.id, { row, entry: result.entry, candidates: result.candidates });
              publish({ indexedReviews });
            }
          });
          if (state.animeIndex?.sourceCount === 0) publish({ message: '源库索引尚未就绪，可浏览源库后再试。' });
        } catch (error) {
          signal.throwIfAborted();
          publish({ message: error instanceof ApiError && error.status === 428 ? '请先登录 JavDB，再继续补查。'
            : error instanceof ApiError && error.status === 429 ? 'JavDB 暂停访问，已保留索引进度。'
              : '索引暂未更新完，已保留当前结果。' });
        }
      }
      for (const { key, row } of targets) {
        signal.throwIfAborted();
        try {
          const current = await waitForCoverWork(adultLibrary.metadata.get(row.id), signal);
          signal.throwIfAborted();
          if (current?.state !== 'bound' || current.updatedAt !== row.updatedAt || current.manualPlayback) {
            scope.progress();
            publish({ checked: state.checked + 1 });
            continue;
          }
          const result = await waitForCoverWork(lookupAdultSavedPlayback(section, available, row, signal), signal);
          scope.progress();
          const cover = result.items.length || section === 'movie' && result.suggestions.length ? undefined : adultPlaybackCover(section, row);
          let progress;
          if (cover) {
            if (desktop && coverSearch === undefined) {
              coverSearch = await prepareBatchCoverSearch(section, available, signal, scope).catch(() => undefined) ?? null;
              signal.throwIfAborted();
            }
            const coverSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
            if (coverSearch) {
              try {
                progress = await coverSearch.search(row, cover, coverSignal);
              } catch {
                coverSignal.throwIfAborted();
                await coverSearch.close();
                coverSearch = null;
              }
            }
            if (!progress) {
              const scan = adultPlaybackCoverScan(client, section, available, row, cover);
              await scan.scan(coverSignal, undefined, 'index');
              progress = scan.progress();
            }
          }
          scope.progress();
          const candidates = [...progress?.candidates ?? [], ...result.suggestions];
          if (candidates.length && !result.items.length) {
            const reviews = new Map(state.reviews);
            reviews.set(key, { rowId: row.id, updatedAt: row.updatedAt, candidates });
            publish({ checked: state.checked + 1, reviews });
          } else if (result.items.length) publish({ checked: state.checked + 1, matched: state.matched + 1 });
          else if (result.incomplete || progress?.more || progress?.noReference || progress?.failed) {
            publish({ checked: state.checked + 1, incomplete: state.incomplete + 1 });
          } else publish({ checked: state.checked + 1, unmatched: state.unmatched + 1 });
        } catch {
          if (signal.aborted) break;
          scope.progress();
          publish({ checked: state.checked + 1, incomplete: state.incomplete + 1 });
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    // Both sections share a worker so bulk lookups cannot fan out against the same sources.
    queue.current = queue.current.then(async () => {
      signal.throwIfAborted();
      task.started = true;
      publish({ phase: 'running' });
      const lifetime = startCoverTask(controller);
      try {
        const scope = await lifetime.scope();
        signal.throwIfAborted();
        await waitForCoverWork(run(scope), signal);
      } finally {
        lifetime.close();
        coverSearch = null;
      }
    }).catch(() => {}).finally(() => {
      if (active.current.get(section) !== task) return;
      active.current.delete(section);
      publish({ phase: signal.aborted ? 'stopped' : 'complete',
        ...(signal.reason?.name === 'TimeoutError' ? { message: '匹配超时已停止，已保留当前结果。' } : {}) });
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
