'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { adultItemId, adultLibrary, adultMetadataBinding, canAutoBindAdultMetadata, filmTagLookupNumber, replaceAdultMetadata, saveAutoAdultMetadata, saveFilmTags, type AdultMetadataReplacementJob, type BoundAdultMetadata } from '@/lib/adult-library';
import { adultMetadataRequestFor, hasCurrentAdultMetadataOutcome, needsAdultMetadata, type AdultMetadataCandidate, type AdultMetadataRecord } from '@/lib/adult-metadata';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import { api } from '@/lib/client-api';
import type { SearchResultItem } from '@/lib/types';

type Batch = { section: AdultMediaSection; rows: SearchResultItem[] };
type Entry = { id: string; section: AdultMediaSection; item: SearchResultItem; needsLookup: boolean };
type FilmTagJob = { number: string; rows: BoundAdultMetadata[] };
type QueueState = { active: string[]; storageUnavailable: boolean; tagSuspended: boolean; tagging: boolean };
export type AdultMetadataReplacementProgress = {
  section: AdultMediaSection; total: number; checked: number; updated: number; unmatched: number;
  state: 'running' | 'complete' | 'paused'; error?: string;
};
const EMPTY_RECORDS: ReadonlyMap<string, AdultMetadataRecord> = new Map();
const CONCURRENCY = 2;
const BACKOFF_MS = 15_000;
const ERROR_RETRY_MS = 10 * 60_000;

export function useAdultMetadata(batches: Batch[], savedFilms?: BoundAdultMetadata[] | null) {
  const enqueue = useRef<((entries: Entry[], tags: FilmTagJob[]) => void) | undefined>(undefined);
  const enqueueReplacement = useRef<((jobs: AdultMetadataReplacementJob[]) => void) | undefined>(undefined);
  const visible = useRef(new Set<string>());
  const [queue, setQueue] = useState<QueueState>();
  const [replacement, setReplacement] = useState<AdultMetadataReplacementProgress>();
  const entries = useMemo(() => {
    const distinct = new Map<string, Entry>();
    for (const { section, rows } of batches) for (const item of rows) {
      if (!item.isAdult || !item.vodId || !item.name) continue;
      const id = adultItemId(section, item);
      if (!distinct.has(id)) distinct.set(id, { id, section, item, needsLookup: needsAdultMetadata(section, item) });
    }
    return [...distinct.values()];
  }, [batches]);
  const stored = useLiveQuery(async () => {
    if (!entries.length) return EMPTY_RECORDS;
    const records = await adultLibrary.metadata.bulkGet(entries.map(entry => entry.id)).catch(() => undefined);
    if (!records) return null;
    return new Map(records.flatMap(record => record ? [[record.id, record] as const] : []));
  }, [entries]);
  const filmTags = useMemo(() => {
    const candidates = new Map<string, AdultMetadataRecord>(stored ?? []);
    for (const row of savedFilms ?? []) candidates.set(row.id, row);
    const grouped = new Map<string, BoundAdultMetadata[]>();
    const now = Date.now();
    for (const row of candidates.values()) {
      if (row.state !== 'bound') continue;
      const number = filmTagLookupNumber(row, now);
      if (!number) continue;
      const rows = grouped.get(number);
      if (rows) rows.push(row);
      else grouped.set(number, [row]);
    }
    return [...grouped].map(([number, rows]) => ({ number, rows }));
  }, [savedFilms, stored]);
  const counts = useMemo(() => {
    const matches = new Map<string, AdultMetadataCandidate>();
    let unmatched = 0;
    let failed = 0;
    let remaining = 0;
    for (const entry of entries) {
      const record = stored?.get(entry.id);
      if (record?.state === 'bound') matches.set(record.id, record.match);
      else if (entry.needsLookup && record?.state === 'pending' && hasCurrentAdultMetadataOutcome(entry.section, record)) {
        if (record.reason === 'unmatched') unmatched++;
        else if (record.reason === 'failed') failed++;
        else remaining++;
      } else if (entry.needsLookup && (!record || record.state === 'pending')) remaining++;
    }
    return { matches, unmatched, failed, remaining };
  }, [entries, stored]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const visited = new Set<string>();
    const retryAt = new Map<string, number>();
    const active = new Map<string, string>();
    const attemptedTagBindings = new Set<string>();
    const tagBindingVersion = (row: BoundAdultMetadata) => JSON.stringify([row.id, row.match.id, row.updatedAt, row.method]);
    let currentEntries: Entry[] = [];
    let pending: Entry[] = [];
    let tagJobs: FilmTagJob[] = [];
    let tagging = false;
    let tagSuspended = false;
    let manual: { jobs: AdultMetadataReplacementJob[]; progress: AdultMetadataReplacementProgress } | undefined;
    let replacing = false;
    let running = 0;
    let pauseUntil = 0;
    let unavailable = false;
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;

    function report() {
      if (!signal.aborted) setQueue({ active: [...active.values()], storageUnavailable: unavailable, tagging, tagSuspended });
    }

    function fill() {
      clearTimeout(wakeTimer);
      if (signal.aborted) return;
      if (unavailable) {
        if (manual && !replacing) {
          setReplacement({ ...manual.progress, state: 'paused', error: '暂时无法读取片库。' });
          manual = undefined;
        }
        return;
      }
      if (manual && !replacing && !tagging && running < CONCURRENCY) {
        const job = manual.jobs[manual.progress.checked];
        replacing = true;
        running++;
        void processReplacement(manual, job);
      }
      const now = Date.now();
      let wake = pending.length && pauseUntil > now ? pauseUntil : Infinity;
      for (const entry of currentEntries) {
        const retryTime = retryAt.get(entry.id);
        if (retryTime === undefined) continue;
        if (retryTime > now) { wake = Math.min(wake, retryTime); continue; }
        retryAt.delete(entry.id);
        pending.push(entry);
      }
      while (running < CONCURRENCY && pending.length && pauseUntil <= now) {
        const index = pending.findIndex(entry => visible.current.has(entry.id));
        const entry = pending.splice(Math.max(index, 0), 1)[0];
        visited.add(entry.id);
        running++;
        void process(entry);
      }
      if (pending.length && pauseUntil > now) wake = Math.min(wake, pauseUntil);
      if (Number.isFinite(wake)) wakeTimer = setTimeout(fill, Math.max(0, wake - Date.now()));
      if (running >= CONCURRENCY || tagging || tagSuspended || manual) return;
      const job = tagJobs.find(job => job.rows.some(row => !attemptedTagBindings.has(tagBindingVersion(row))));
      if (!job) return;
      job.rows.forEach(row => attemptedTagBindings.add(tagBindingVersion(row)));
      tagging = true;
      running++;
      void processTags(job);
    }

    async function processReplacement(run: NonNullable<typeof manual>, job: AdultMetadataReplacementJob) {
      const progress = run.progress;
      try {
        const result = await api.adultMetadata(job.request, signal);
        if (signal.aborted) return;
        const updated = result.matched && await replaceAdultMetadata(job, result.matched);
        progress.checked++;
        if (updated) progress.updated++;
        else progress.unmatched++;
        if (progress.checked === progress.total) progress.state = 'complete';
      } catch {
        if (signal.aborted) return;
        if (job.request.provider === 'javdb') {
          tagSuspended = true;
          report();
        }
        progress.state = 'paused';
        progress.error = '本次替换已暂停，请稍后再试。';
      } finally {
        running--;
        replacing = false;
        if (!signal.aborted) {
          if (progress.state !== 'running') manual = undefined;
          setReplacement({ ...progress });
          fill();
        }
      }
    }

    async function processTags({ number, rows }: FilmTagJob) {
      report();
      try {
        const result = await api.adultMetadata({ section: 'movie', mode: 'tags', number }, signal).catch(() => undefined);
        if (signal.aborted) return;
        const tags = result?.tags ?? null;
        if (tags === null) tagSuspended = true;
        await saveFilmTags(rows, number, tags, Date.now(), result?.javDbTagKeys);
      } catch {
        if (!signal.aborted) unavailable = true;
      } finally {
        running--;
        tagging = false;
        report();
        fill();
      }
    }

    async function process({ id, item, section }: Entry) {
      try {
        const record = await adultLibrary.metadata.get(id);
        if (signal.aborted) return;
        if (!canAutoBindAdultMetadata(section, record, Date.now())) {
          if (record?.state === 'pending' && record.reason === 'unavailable' && record.retryAt !== undefined) retryAt.set(id, record.retryAt);
          return;
        }
        active.set(id, item.name);
        report();
        const result = await api.adultMetadata(adultMetadataRequestFor(section, item), signal).catch(() => null);
        if (signal.aborted) return;
        if (result) {
          await saveAutoAdultMetadata(section, result.matched ? adultMetadataBinding(section, item, result.matched, 'auto') :
            { id, state: 'pending', reason: 'unmatched' });
        } else {
          pauseUntil = Date.now() + BACKOFF_MS;
          if (record?.state === 'pending' && record.reason === 'unavailable') {
            await saveAutoAdultMetadata(section, { id, state: 'pending', reason: 'failed' });
          } else {
            const next = Date.now() + ERROR_RETRY_MS;
            await saveAutoAdultMetadata(section, { id, state: 'pending', retryAt: next, reason: 'unavailable' });
            retryAt.set(id, next);
          }
        }
      } catch {
        if (!signal.aborted) unavailable = true;
      } finally {
        running--;
        if (active.delete(id) || unavailable) report();
        fill();
      }
    }

    enqueue.current = (entries, tags) => {
      currentEntries = entries.filter(entry => entry.needsLookup);
      tagJobs = tags;
      const ready = new Set(pending.map(entry => entry.id));
      pending = currentEntries.filter(entry => !visited.has(entry.id) || ready.has(entry.id));
      fill();
    };
    enqueueReplacement.current = jobs => {
      if (manual || signal.aborted || !jobs.length) return;
      const progress: AdultMetadataReplacementProgress = {
        section: jobs[0].request.section, total: jobs.length, checked: 0, updated: 0, unmatched: 0, state: 'running',
      };
      if (unavailable) {
        setReplacement({ ...progress, state: 'paused', error: '暂时无法读取片库。' });
        return;
      }
      manual = { jobs, progress };
      setReplacement({ ...progress });
      fill();
    };
    return () => {
      controller.abort();
      clearTimeout(wakeTimer);
      enqueue.current = undefined;
      enqueueReplacement.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!entries.length || typeof IntersectionObserver === 'undefined') return;
    const inView = new Map<Element, string[]>();
    const observer = new IntersectionObserver(changes => {
      for (const change of changes) {
        if (change.isIntersecting) inView.set(change.target, JSON.parse((change.target as HTMLElement).dataset.hMetadataItems || '[]') as string[]);
        else inView.delete(change.target);
      }
      visible.current = new Set([...inView.values()].flat());
    });
    document.querySelectorAll('[data-h-metadata-items]').forEach(element => observer.observe(element));
    return () => { observer.disconnect(); visible.current.clear(); };
  }, [entries]);

  useEffect(() => { enqueue.current?.(entries, filmTags); }, [entries, filmTags]);

  return { ...counts, replacement, startReplacement: (jobs: AdultMetadataReplacementJob[]) => enqueueReplacement.current?.(jobs),
    storageUnavailable: stored === null || savedFilms === null || Boolean(queue?.storageUnavailable),
    active: queue?.active ?? [], tagRemaining: filmTags.length, tagging: !!queue?.tagging, tagSuspended: !!queue?.tagSuspended };
}
