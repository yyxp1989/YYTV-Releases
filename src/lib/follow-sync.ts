'use client';
import { knownMediaKind } from './history-catalog';
import { api } from './client-api';
import { db, updateShared } from './db';
import { inspectFollow } from './follow-check';
import { selectedVodSources, useAppStore } from './store';
import { followTab, mergeFollowAvailability } from './following';

const listeners = new Set<() => void>();
let revision = 0, active: Promise<void> | undefined;
const queue = new Map<string, boolean>(), requested = new Set<string>();
let status = { running: false, completed: 0, total: 0 };
const publish = () => { revision++; for (const listener of listeners) listener(); };
export const followSync = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, snapshot: () => revision, status: () => status };
export function enqueueFollowChecks(ids: string[], { includeCompleted = false }: { includeCompleted?: boolean } = {}): Promise<void> {
  if (!active) { requested.clear(); status = { running: true, completed: 0, total: 0 }; }
  for (const id of ids) {
    if (!requested.has(id)) { queue.set(id, includeCompleted); requested.add(id); status.total++; }
    else if (includeCompleted && queue.has(id)) queue.set(id, true);
  }
  if (!queue.size && !active) { status.running = false; publish(); return Promise.resolve(); }
  publish();
  if (active) return active;
  active = (async () => {
    await Promise.all(Array.from({ length: 2 }, async () => {
      while (queue.size) {
        const [id, includeCompleted] = queue.entries().next().value!; queue.delete(id);
        try {
          const entry = await db.follows.get(id); if (!entry || (!includeCompleted && followTab(entry) === 'completed')) continue;
          const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 90000);
          try {
            const result = await inspectFollow(entry, selectedVodSources(useAppStore.getState()), {
              search: (title, sources, signal) => api.search(title, sources, useAppStore.getState().yellowFilter, { signal, kind: knownMediaKind(entry.kind), includeBackups: true }),
              detail: (candidate, source, signal) => api.detail(candidate.vodId, source, signal, knownMediaKind(entry.kind)),
              episodes: (identity, signal) => identity.kind === 'movie' || !identity.year ? Promise.resolve({}) : api.followEpisodes(identity, signal),
            }, controller.signal);
            // Update only availability fields; concurrent playback progress stays intact.
            await updateShared('follows', id, latest => ({ ...result, ...mergeFollowAvailability(latest, result.availability) }));
          } finally { clearTimeout(timeout); }
        } catch (error) { await updateShared('follows', id, { checkedAt: Date.now(), checkError: error instanceof Error && error.name !== 'AbortError' ? error.message : '检查超时，已保留上次结果' }); }
        finally { status.completed++; publish(); }
      }
    }));
  })().finally(() => { active = undefined; status = { ...status, running: false }; publish(); });
  return active;
}
