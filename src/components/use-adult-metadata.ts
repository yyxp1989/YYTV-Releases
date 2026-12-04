'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { adultItemId, adultLibrary, adultMetadataBinding, canAutoBindAdultMetadata, saveAutoAdultMetadata } from '@/lib/adult-library';
import { adultMetadataRequestFor, hasCurrentAdultMetadataOutcome, needsAdultMetadata, type AdultMetadataCandidate, type AdultMetadataRecord } from '@/lib/adult-metadata';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import { api } from '@/lib/client-api';
import type { SearchResultItem } from '@/lib/types';

type Entry = { id: string; item: SearchResultItem; needsLookup: boolean };
type QueueState = { section: AdultMediaSection; active: string[]; storageUnavailable?: boolean };
const EMPTY_RECORDS: ReadonlyMap<string, AdultMetadataRecord> = new Map();
const CONCURRENCY = 2;
const BACKOFF_MS = 15_000;
const ERROR_RETRY_MS = 10 * 60_000;

export function useAdultMetadata(section: AdultMediaSection | undefined, rows: SearchResultItem[]) {
  const enqueue = useRef<((entries: Entry[]) => void) | undefined>(undefined);
  const visible = useRef(new Set<string>());
  const [queue, setQueue] = useState<QueueState>();
  const entries = useMemo(() => section ? [...new Map(rows.filter(item => item.isAdult && item.vodId && item.name)
    .map(item => {
      const id = adultItemId(section, item);
      return [id, { id, item, needsLookup: needsAdultMetadata(section, item) }];
    })).values()] : [], [section, rows]);
  const stored = useLiveQuery(async () => {
    if (!entries.length) return EMPTY_RECORDS;
    const records = await adultLibrary.metadata.bulkGet(entries.map(entry => entry.id)).catch(() => undefined);
    if (!records) return null;
    return new Map(records.flatMap(record => record ? [[record.id, record] as const] : []));
  }, [entries]);
  const counts = useMemo(() => {
    const matches = new Map<string, AdultMetadataCandidate>();
    let unmatched = 0;
    let failed = 0;
    let remaining = 0;
    for (const entry of entries) {
      const record = stored?.get(entry.id);
      if (record?.state === 'bound') matches.set(record.id, record.match);
      else if (entry.needsLookup && record?.state === 'pending' && hasCurrentAdultMetadataOutcome(section, record)) {
        if (record.reason === 'unmatched') unmatched++;
        else if (record.reason === 'failed') failed++;
        else remaining++;
      } else if (entry.needsLookup && (!record || record.state === 'pending')) remaining++;
    }
    return { matches, unmatched, failed, remaining };
  }, [entries, section, stored]);

  useEffect(() => {
    setQueue(undefined);
    if (!section) return;
    const mediaSection = section;
    const controller = new AbortController();
    const signal = controller.signal;
    const visited = new Set<string>();
    const retryAt = new Map<string, number>();
    const active = new Map<string, string>();
    let currentEntries: Entry[] = [];
    let pending: Entry[] = [];
    let running = 0;
    let pauseUntil = 0;
    let unavailable = false;
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;

    function report() {
      if (!signal.aborted) setQueue({ section: mediaSection, active: [...active.values()], storageUnavailable: unavailable });
    }

    function fill() {
      clearTimeout(wakeTimer);
      if (signal.aborted || unavailable) return;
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
    }

    async function process({ id, item }: Entry) {
      try {
        const record = await adultLibrary.metadata.get(id);
        if (signal.aborted) return;
        if (!canAutoBindAdultMetadata(mediaSection, record, Date.now())) {
          if (record?.state === 'pending' && record.reason === 'unavailable' && record.retryAt !== undefined) retryAt.set(id, record.retryAt);
          return;
        }
        active.set(id, item.name);
        report();
        const result = await api.adultMetadata(adultMetadataRequestFor(mediaSection, item), signal).catch(() => null);
        if (signal.aborted) return;
        if (result) {
          await saveAutoAdultMetadata(mediaSection, result.matched ? adultMetadataBinding(mediaSection, item, result.matched, 'auto') :
            { id, state: 'pending', reason: 'unmatched' });
        } else {
          pauseUntil = Date.now() + BACKOFF_MS;
          if (record?.state === 'pending' && record.reason === 'unavailable') {
            await saveAutoAdultMetadata(mediaSection, { id, state: 'pending', reason: 'failed' });
          } else {
            const next = Date.now() + ERROR_RETRY_MS;
            await saveAutoAdultMetadata(mediaSection, { id, state: 'pending', retryAt: next, reason: 'unavailable' });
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

    enqueue.current = entries => {
      currentEntries = entries.filter(entry => entry.needsLookup);
      const ready = new Set(pending.map(entry => entry.id));
      pending = currentEntries.filter(entry => !visited.has(entry.id) || ready.has(entry.id));
      fill();
    };
    return () => {
      controller.abort();
      clearTimeout(wakeTimer);
      enqueue.current = undefined;
    };
  }, [section]);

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

  useEffect(() => { enqueue.current?.(entries); }, [entries]);

  const current = queue?.section === section ? queue : undefined;
  return { ...counts, storageUnavailable: stored === null || Boolean(current?.storageUnavailable), active: current?.active ?? [] };
}
