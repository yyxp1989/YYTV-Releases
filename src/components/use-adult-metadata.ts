'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useQueryClient } from '@tanstack/react-query';
import {
  adultItemId, adultLibrary, adultMetadataBinding, adultRankBindingId, canAutoBindAdultMetadata, clearAdultMetadataBindings, filmTagLookupNumber,
  replaceAdultMetadata, saveAdultRankMetadata, saveAutoAdultMetadata, saveFilmTags, type AdultMetadataReplacementJob, type BoundAdultMetadata,
} from '@/lib/adult-library';
import { adultMetadataRequestFor, needsAdultMetadata, type AdultMetadataRecord } from '@/lib/adult-metadata';
import { AdultMetadataQueue, H_METADATA_BATCH_LIMIT, H_METADATA_CONNECTION_ERROR, type AdultMetadataJob, type AdultQueueSnapshot } from '@/lib/adult-metadata-queue';
import { adultSectionOf, type AdultMediaSection, type AdultSection } from '@/lib/adult-catalog';
import { collectAdultMetadataBatch } from '@/lib/adult-catalog-queries';
import { api, ApiError, JAVDB_LOGIN_REQUIRED_EVENT } from '@/lib/client-api';
import { useToast } from './toast';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { professionalRankSection, type AdultProfessionalRank, type ProfessionalRankEntry } from '@/lib/adult-professional-rankings';

type Batch = { section: AdultMediaSection; rows: SearchResultItem[] };
type RankBatch = { board: AdultProfessionalRank; rows: ProfessionalRankEntry[] };
export type AdultMetadataReplacementProgress = {
  section: AdultMediaSection; total: number; checked: number; updated: number; unmatched: number;
  state: 'running' | 'complete' | 'paused'; error?: string;
};
const EMPTY_RECORDS: ReadonlyMap<string, AdultMetadataRecord | undefined> = new Map();
const MEDIA_SECTIONS = ['movie', 'anime'] as const;
const metadataConnectionError = (error: unknown) => error instanceof TypeError || error instanceof ApiError && (error.status === 504 || error.status === 0);

function supplementJobs(rows: BoundAdultMetadata[], chain: 'web' | 'app'): AdultMetadataJob[] {
  const films = new Map<string, BoundAdultMetadata[]>();
  const jobs: AdultMetadataJob[] = [];
  for (const row of rows) {
    const number = filmTagLookupNumber(row, Date.now());
    if (!number) continue;
    const group = films.get(number);
    if (group) group.push(row);
    else films.set(number, [row]);
  }
  for (const [number, rows] of films) {
    const id = JSON.stringify(['movie-tags', number, rows.map(row => [row.id, row.updatedAt]).sort()]);
    jobs.push({ section: 'movie', kind: 'tags', requiresJavDb: true, id, title: rows[0].match.title,
      async run(signal) {
        const result = await api.adultMetadata({ section: 'movie', mode: 'tags', number }, signal, chain);
        await saveFilmTags(rows, number, result.tags ?? [], Date.now(), result.javDbTagKeys, signal);
        return result.tags?.length ? 'matched' : 'unmatched';
      } });
  }
  return jobs;
}

function lookupJob(queue: AdultMetadataQueue, section: AdultMediaSection, item: SearchResultItem, force: boolean, chain: 'web' | 'app'): AdultMetadataJob {
  const id = adultItemId(section, item);
  return { id, section, title: item.name, kind: 'lookup', requiresJavDb: true, async run(signal) {
    const saved = await adultLibrary.metadata.get(id);
    signal.throwIfAborted();
    if (force ? saved?.state === 'bound' || saved?.state === 'unbound' : !canAutoBindAdultMetadata(section, saved, Date.now())) return 'skipped';
    const { matched } = await api.adultMetadata(adultMetadataRequestFor(section, item), signal, chain);
    const record = matched ? adultMetadataBinding(section, item, matched, 'auto') : { id, state: 'pending', reason: 'unmatched' } as const;
    if (!await saveAutoAdultMetadata(section, record, signal, force)) return 'skipped';
    if (record.state === 'bound') queue.add(supplementJobs([record], chain), force);
    return matched ? 'matched' : 'unmatched';
  } };
}

function rankJobs(rank: RankBatch | undefined, stored: ReadonlyMap<string, AdultMetadataRecord | undefined>, force: boolean,
  chain: 'web' | 'app'): AdultMetadataJob[] {
  if (!rank) return [];
  const section = professionalRankSection(rank.board);
  return rank.rows.flatMap(entry => {
    if (!entry.sourcePath && !entry.number) return [];
    const id = adultRankBindingId(entry, section);
    const record = stored.get(id);
    if (force ? record?.state === 'bound' || record?.state === 'unbound' : !canAutoBindAdultMetadata(section, record, Date.now())) return [];
    return [{ id, section, title: entry.title, kind: 'lookup', requiresJavDb: true, priority: true,
      async run(signal) {
        const current = await adultLibrary.metadata.get(id);
        signal.throwIfAborted();
        if (force ? current?.state === 'bound' || current?.state === 'unbound' : !canAutoBindAdultMetadata(section, current, Date.now())) return 'skipped';
        const result = await api.adultRankDisplay(rank.board, entry.id, signal, chain, entry.page);
        signal.throwIfAborted();
        const match = result?.match?.provider === 'javdb' && (section === 'anime' || result.match.number) && (!entry.number || entry.number === result.match.number)
          ? { ...result.match, cover: result.match.cover || entry.cover } : undefined;
        if (!await saveAdultRankMetadata(id, match, signal, force, section)) return 'skipped';
        return match ? 'matched' : 'unmatched';
      } }];
  });
}

export function useAdultMetadata({ batches, rankBatch, defaultFilmRank, saved, automatic, hidden, catalogs, blocked, onAutomatic, onBatchLoginRequired, chain, onChain }: {
  batches: Batch[];
  rankBatch?: RankBatch;
  defaultFilmRank: AdultProfessionalRank;
  saved?: BoundAdultMetadata[] | null;
  automatic: boolean;
  hidden: AdultSection[];
  catalogs: Record<AdultMediaSection, SourceConfig[]>;
  blocked: (item: SearchResultItem) => boolean;
  onAutomatic: (enabled: boolean) => void;
  onBatchLoginRequired: () => void;
  chain: 'web' | 'app';
  onChain: (chain: 'web' | 'app') => void;
}) {
  const client = useQueryClient();
  const { toast } = useToast();
  const collection = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(false);
  const replacementRun = useRef<AdultMetadataReplacementProgress | undefined>(undefined);
  const replacementTarget = useRef<AdultMetadataReplacementJob['request']['provider'] | undefined>(undefined);
  const clearRun = useRef(false);
  const [snapshot, setSnapshot] = useState<AdultQueueSnapshot>();
  const [batch, setBatch] = useState<number>();
  const [batchMessage, setBatchMessage] = useState('');
  const javDbBlocked = useRef(false);
  const javDbStatusRevision = useRef(0);
  const appStatusRevision = useRef(0);
  const [javDbLoginRequired, setJavDbLoginRequired] = useState(false);
  const [javDbSignedIn, setJavDbSignedIn] = useState(false);
  const [appSignedIn, setAppSignedIn] = useState(false);
  const [javDbRevision, setJavDbRevision] = useState(0);
  const [loginAvailable, setLoginAvailable] = useState(false);
  const [loginRequest, setLoginRequest] = useState(0);
  const [clearing, setClearing] = useState<AdultMediaSection>();
  const [replacement, setReplacement] = useState<AdultMetadataReplacementProgress>();
  const endReplacement = useCallback((error: string) => {
    if (replacementRun.current?.state === 'running') {
      replacementRun.current = { ...replacementRun.current, state: 'paused', error };
      setReplacement(replacementRun.current);
    }
  }, []);
  const [queue] = useState(() => {
    const next = new AdultMetadataQueue(value => { if (mounted.current) setSnapshot(value); }, () => {
      collection.current?.abort();
      setBatch(undefined);
      endReplacement('补全取源网络连接失败');
      onAutomatic(false);
      toast(H_METADATA_CONNECTION_ERROR, 'error', { duration: 7000 });
    }, metadataConnectionError);
    next.pauseJavDb();
    return next;
  });

  const entries = useMemo(() => {
    const distinct = new Map<string, { section: AdultMediaSection; item: SearchResultItem }>();
    for (const { section, rows } of batches) for (const item of rows) {
      if (item.isAdult && item.vodId && item.name) distinct.set(adultItemId(section, item), { section, item });
    }
    return distinct;
  }, [batches]);
  const stored = useLiveQuery(async () => {
    const ids = [...new Set([...entries.keys(), ...(rankBatch?.rows.map(entry => adultRankBindingId(entry, professionalRankSection(rankBatch.board))) ?? [])])];
    if (!ids.length) return EMPTY_RECORDS;
    const records = await adultLibrary.metadata.bulkGet(ids).catch(() => undefined);
    return records ? new Map(ids.map((id, index) => [id, records[index]])) : null;
  }, [entries, rankBatch]);
  const matches = useMemo(() => new Map([...stored?.values() ?? []].flatMap(record =>
    record?.state === 'bound' ? [[record.id, record.match] as const] : [])), [stored]);

  useEffect(() => {
    mounted.current = true;
    queue.resume();
    return () => {
      mounted.current = false;
      collection.current?.abort();
      void queue.stop();
    };
  }, [queue]);
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop?.javDbLogin) return;
    setLoginAvailable(true);
    let active = true;
    let changed = false;
    const requireLogin = () => {
      changed = true;
      if (chain === 'app') {
        appStatusRevision.current++;
        setAppSignedIn(false);
      }
      if (javDbBlocked.current) return;
      javDbBlocked.current = true;
      setJavDbSignedIn(false);
      queue.pauseJavDb();
      if (replacementRun.current?.state === 'running' && replacementTarget.current === 'javdb') endReplacement('请先登录 JavDB');
      setJavDbLoginRequired(true);
      setLoginRequest(value => value + 1);
    };
    const statusRevision = javDbStatusRevision.current;
    void desktop.javDbLogin('status').then(status => {
      if (!active || changed || statusRevision !== javDbStatusRevision.current) return;
      if (status.hasSession) {
        setJavDbSignedIn(true);
        if (chain === 'web') queue.resumeJavDb();
      }
      else if (chain !== 'app') requireLogin();
    }).catch(() => { if (active && statusRevision === javDbStatusRevision.current && chain !== 'app') requireLogin(); });
    const onLoginRequired = (event: Event) => {
      if ((event as CustomEvent).detail === chain) requireLogin();
    };
    window.addEventListener(JAVDB_LOGIN_REQUIRED_EVENT, onLoginRequired);
    return () => { active = false; window.removeEventListener(JAVDB_LOGIN_REQUIRED_EVENT, onLoginRequired); };
  }, [endReplacement, queue, chain]);
  const anyMediaVisible = MEDIA_SECTIONS.some(section => !hidden.includes(section));
  const refreshApp = useCallback(async (signal?: AbortSignal) => {
    const revision = ++appStatusRevision.current;
    if (chain !== 'app' || !anyMediaVisible) { setAppSignedIn(false); return false; }
    let configured = false;
    try {
      const status = await api.javdbAppStatus(signal);
      configured = status.configured;
    } catch { /* Keep the queue paused until JavDB is available. */ }
    if (!signal?.aborted && revision === appStatusRevision.current) setAppSignedIn(configured);
    return configured;
  }, [chain, anyMediaVisible]);
  useEffect(() => {
    const controller = new AbortController();
    void refreshApp(controller.signal);
    return () => controller.abort();
  }, [refreshApp]);
  const appSessionChanged = (signedIn: boolean) => {
    appStatusRevision.current++;
    setAppSignedIn(signedIn);
    if (chain === 'app' && signedIn) {
      void client.invalidateQueries({ predicate: ({ queryKey }) =>
        queryKey[0] === 'adult-professional-board' && queryKey[3] === 'app' });
    }
  };
  const signedIn = chain === 'app' ? appSignedIn : javDbSignedIn;
  useEffect(() => {
    if (signedIn) {
      javDbBlocked.current = false;
      setJavDbLoginRequired(false);
      queue.resumeJavDb();
    } else queue.pauseJavDb();
  }, [signedIn, queue]);
  useEffect(() => {
    for (const section of MEDIA_SECTIONS) queue.setEnabled(section, !hidden.includes(section));
    if (collection.current) {
      collection.current.abort();
      collection.current = undefined;
      setBatch(undefined);
    }
    if (replacementRun.current && hidden.includes(replacementRun.current.section)) endReplacement('该栏目已关闭');
  }, [endReplacement, hidden, queue]);
  useEffect(() => {
    if (!automatic || !signedIn || clearing || !stored || snapshot?.error) return;
    const jobs = [...entries].flatMap(([id, { section, item }]) => {
      if (!needsAdultMetadata(section, item)) return [];
      const record = stored.get(id);
      if (record?.state === 'pending' && record.reason === 'unavailable') {
        return [{ ...lookupJob(queue, section, item, false, chain), notBefore: record.retryAt }];
      }
      return canAutoBindAdultMetadata(section, record, Date.now()) ? [lookupJob(queue, section, item, false, chain)] : [];
    });
    const bound = new Map((saved ?? []).map(row => [row.id, row]));
    for (const row of stored.values()) if (row?.state === 'bound') bound.set(row.id, row);
    queue.add([...rankJobs(rankBatch, stored, false, chain), ...jobs, ...supplementJobs([...bound.values()].filter(row => !row.item || !blocked(row.item)), chain)]);
  }, [automatic, blocked, clearing, entries, rankBatch, javDbRevision, signedIn, chain, queue, saved, snapshot?.error, stored]);

  const stop = (message = '已取消') => {
    collection.current?.abort();
    collection.current = undefined;
    setBatch(undefined);
    setBatchMessage('');
    endReplacement(message);
    onAutomatic(false);
    return queue.stop();
  };

  const toggleAutomatic = async () => {
    if (!snapshot?.error && automatic) { await stop(); return; }
    await queue.drain();
    if (clearRun.current || !mounted.current) return;
    queue.resume(true);
    setLoginRequest(value => value + 1);
    onAutomatic(true);
  };

  const startBatch = async () => {
    if (collection.current || clearRun.current) return;
    const controller = new AbortController();
    setLoginRequest(value => value + 1);
    collection.current = controller;
    const { signal } = controller;
    const ids = new Set<string>();
    setBatch(0);
    setBatchMessage('');
    try {
      if (chain === 'app') {
        const configured = await refreshApp(signal);
        signal.throwIfAborted();
        if (!configured) {
          onBatchLoginRequired();
          return;
        }
      } else {
        if (!window.libreTVDesktop?.javDbLogin) {
          setBatchMessage('请在桌面版登录 JavDB 后执行一键补全。');
          return;
        }
        const status = await window.libreTVDesktop.javDbLogin('status');
        signal.throwIfAborted();
        if (!status.hasSession) {
          javDbSessionChanged(false);
          onBatchLoginRequired();
          return;
        }
      }
      await queue.drain();
      signal.throwIfAborted();
      queue.resume(Boolean(snapshot?.error));
      if (rankBatch || !hidden.includes('movie')) {
        const rank = rankBatch ?? await client.fetchQuery({
          queryKey: ['adult-professional-board', defaultFilmRank, 'movie', chain],
          queryFn: ({ signal: querySignal }) => api.adultProfessionalRank(defaultFilmRank, AbortSignal.any([signal, querySignal]), chain),
          staleTime: 60 * 60_000,
          retry: false,
        }).then(board => ({ board: defaultFilmRank, rows: board.entries })).catch(() => undefined);
        signal.throwIfAborted();
        const rankIds = rank?.rows.map(entry => adultRankBindingId(entry, professionalRankSection(rank.board))) ?? [];
        const records = await adultLibrary.metadata.bulkGet(rankIds);
        signal.throwIfAborted();
        const jobs = rankJobs(rank, new Map(rankIds.map((id, index) => [id, records[index]])), true, chain).slice(0, H_METADATA_BATCH_LIMIT);
        jobs.forEach(({ id }) => ids.add(id));
        queue.add(jobs, true);
        setBatch(ids.size);
      }
      const capacity = H_METADATA_BATCH_LIMIT - ids.size;
      const { failures } = capacity ? await collectAdultMetadataBatch(client, catalogs, async (section, rows) => {
        const candidates = new Map(rows.flatMap(item => {
          if (!item.vodId || !item.name || !item.isAdult || adultSectionOf(item) !== section || blocked(item) ||
              section === 'movie' && !needsAdultMetadata(section, item)) return [];
          const id = adultItemId(section, item);
          return ids.has(id) ? [] : [[id, item] as const];
        }));
        const records = await adultLibrary.metadata.bulkGet([...candidates.keys()]);
        signal.throwIfAborted();
        const jobs: AdultMetadataJob[] = [];
        [...candidates].forEach(([id, item], index) => {
          if (ids.size >= H_METADATA_BATCH_LIMIT || records[index]?.state === 'bound' || records[index]?.state === 'unbound') return;
          ids.add(id);
          jobs.push(lookupJob(queue, section, item, true, chain));
        });
        queue.add(jobs, true);
        setBatch(ids.size);
        return jobs.length;
      }, capacity, signal) : { failures: 0 };
      if (!signal.aborted) setBatchMessage(ids.size ? `已选取 ${ids.size} 部待补全片目${failures ? '，部分源库未能读取' : ''}`
        : failures ? '部分源库未能读取，暂未找到待补全片目。' : '源库暂无待补全片目。');
    } catch {
      if (!signal.aborted) setBatchMessage('暂时无法读取源库，请重试。');
    } finally {
      if (collection.current === controller) { collection.current = undefined; setBatch(undefined); }
    }
  };

  const startReplacement = (jobs: AdultMetadataReplacementJob[]) => {
    if (!jobs.length || replacementRun.current?.state === 'running' || clearRun.current) return;
    const { section } = jobs[0].request;
    if (hidden.includes(section)) return;
    const progress: AdultMetadataReplacementProgress = { section, total: jobs.length, checked: 0, updated: 0, unmatched: 0, state: 'running' };
    replacementRun.current = progress;
    replacementTarget.current = jobs[0].request.provider;
    if (replacementTarget.current === 'javdb' && javDbBlocked.current) {
      endReplacement('请先登录 JavDB');
      return;
    }
    queue.resume();
    setReplacement({ ...progress });
    const report = (updated: boolean) => {
      if (replacementRun.current !== progress) return;
      progress.checked++;
      if (updated) progress.updated++;
      else progress.unmatched++;
      if (progress.checked === progress.total) progress.state = 'complete';
      setReplacement({ ...progress });
    };
    queue.add(jobs.map(job => ({ section, kind: 'replace', requiresJavDb: job.request.provider === 'javdb', id: JSON.stringify(['replace', job.request]),
      title: job.rows[0].match.title, async run(signal) {
        try {
          const result = await api.adultMetadata(job.request, signal);
          signal.throwIfAborted();
          const updated = !!result.matched && await replaceAdultMetadata(job, result.matched, signal);
          report(updated);
          return updated ? 'matched' : 'unmatched';
        } catch (error) {
          if (!signal.aborted && !metadataConnectionError(error)) report(false);
          throw error;
        }
      } })), true);
  };

  const clearSection = async (section: AdultMediaSection) => {
    if (clearRun.current) return;
    clearRun.current = true;
    setClearing(section);
    try {
      await stop('已取消，正在清空补全资料');
      await clearAdultMetadataBindings(section);
      await api.clearAdultMetadataStorage(section);
      await client.invalidateQueries({ queryKey: ['adult-metadata-storage', section] });
    } finally {
      clearRun.current = false;
      if (mounted.current) setClearing(undefined);
    }
  };

  const javDbSessionChanged = (signedIn: boolean) => {
    javDbStatusRevision.current++;
    if (!signedIn && replacementTarget.current === 'javdb') endReplacement('请先登录 JavDB');
    if (chain === 'web') {
      javDbBlocked.current = !signedIn;
      setJavDbLoginRequired(!signedIn);
      if (signedIn) queue.resumeJavDb();
      else queue.pauseJavDb();
    }
    setJavDbSignedIn(signedIn);
    setJavDbRevision(value => value + 1);
    void client.invalidateQueries({ queryKey: ['adult-rank-display'] });
    void client.invalidateQueries({ predicate: ({ queryKey: [name, , section] }) =>
      name === 'adult-professional-board' && (section === 'movie' || section === 'anime') });
  };

  return { matches, records: stored, snapshot, replacement, startReplacement, clearing, clearSection, toggleAutomatic, javDbLoginRequired, javDbSessionChanged, loginAvailable, loginRequest,
    chain, setChain: onChain, appSignedIn, appSessionChanged,
    cancelAll: () => void stop(), startBatch, batch, batchMessage, storageUnavailable: stored === null };
}
