'use client';
import type { Table } from 'dexie';
import { bootstrapSharedData, db, ensureSyncMeta } from './db';
import { api } from './client-api';
import { readSyncBatch } from './sync-outbox';
import { entityKey, SYNC_DIRTY_EVENT, type SyncRequest, type SyncResponse } from './user-sync-model';

type Status = { ready: boolean; running: boolean; pending: number; blocked: number; lastSuccess?: number; error?: string };
let status: Status = { ready: false, running: false, pending: 0, blocked: 0 };
const listeners = new Set<() => void>();
const publish = (patch: Partial<Status>) => { status = { ...status, ...patch }; for (const listener of listeners) listener(); };
let active: Promise<void> | undefined;
export const userSyncStatus = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, snapshot: () => status };

/** Acknowledgement and incoming materialized records commit together, without generating an echo. */
export async function applySyncResponse(result: SyncResponse): Promise<void> {
  await db.transaction('rw', [db.history, db.progress, db.follows, db.syncOutbox, db.syncMeta], async () => {
    const meta = await ensureSyncMeta();
    await db.syncOutbox.bulkDelete(result.acknowledged);
    if (meta.serverId === result.serverId && result.cursor < meta.cursor && !result.reset) return;
    const recovering = !!meta.serverId && (meta.serverId !== result.serverId || !!result.reset && result.cursor < meta.cursor);
    if (recovering) await bootstrapSharedData({ serverId: result.serverId, cursor: 0 });
    const pending = await db.syncOutbox.toArray(), keys = new Set(pending.map(op => op.entity)), clearing = new Set(pending.filter(op => op.kind === 'clear').map(op => op.table));
    for (const doc of result.documents) {
      if (keys.has(entityKey(doc.table, doc.key)) || clearing.has(doc.table)) continue;
      const table = db[doc.table] as Table;
      if (doc.deleted) await table.delete(doc.key);
      else if (doc.value) await table.put(doc.value);
    }
    // Pull the full new epoch after replay: records skipped behind a pending clear may survive on the server.
    await db.syncMeta.put({ ...await ensureSyncMeta(), cursor: recovering ? 0 : result.cursor, serverId: result.serverId });
  });
}

export function syncUserData(transport: (request: SyncRequest) => Promise<SyncResponse> = request => api.syncUserData(request)): Promise<void> {
  if (active) return active;
  active = (async () => {
    publish({ running: true });
    try {
      await bootstrapSharedData();
      // Drain a bounded batch, leaving any newer edits safely in the durable outbox.
      for (let page = 0; page < 10; page++) {
        const meta = await ensureSyncMeta(), operations = await readSyncBatch(meta);
        const result = await transport({ clientId: meta.clientId, serverId: meta.serverId, cursor: meta.cursor, sentAt: Date.now(), operations, protocol: 2 });
        await applySyncResponse(result);
        const pending = await db.syncOutbox.count(), blocked = await db.syncOutbox.filter(operation => !!operation.blocked).count();
        publish({ pending, blocked, ready: true, lastSuccess: Date.now(), error: blocked ? `${blocked} 条资料暂未同步，已保留本机；其他资料同步正常` : undefined });
        if (pending === blocked) break;
      }
    } catch (error) {
      publish({ ready: true, pending: await db.syncOutbox.count().catch(() => status.pending), error: error instanceof Error ? error.message : '连接中断，联网后自动重试' });
      throw error;
    } finally { publish({ running: false }); }
  })().finally(() => { active = undefined; });
  return active;
}

export function startUserSync(): () => void {
  let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (delay: number) => { clearTimeout(timer); if (!stopped) timer = setTimeout(run, delay); };
  const run = () => { if (stopped) return; void syncUserData().catch(() => {}).finally(() => schedule(status.error ? 10000 : document.hidden ? 8000 : 2000)); };
  const dirty = () => schedule(250), wake = () => schedule(0);
  window.addEventListener(SYNC_DIRTY_EVENT, dirty); window.addEventListener('online', wake); window.addEventListener('focus', wake); window.addEventListener('pagehide', run); document.addEventListener('visibilitychange', wake);
  run();
  return () => { stopped = true; clearTimeout(timer); window.removeEventListener(SYNC_DIRTY_EVENT, dirty); window.removeEventListener('online', wake); window.removeEventListener('focus', wake); window.removeEventListener('pagehide', run); document.removeEventListener('visibilitychange', wake); };
}
