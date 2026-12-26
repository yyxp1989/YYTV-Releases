'use client';

import { api } from './client-api';
import { catalogYear, sameTitle } from './catalog';
import { db, updateShared, MAX_HISTORY, type HistoryEntry } from './db';
import { inferFollowKind } from './following';
import { historyDetailMatches, historyKind } from './history-catalog';
import { resolveSource, useAppStore } from './store';

let task: Promise<void> | undefined;
let requested = false;

async function updateUnclassified(row: HistoryEntry, patch: Partial<HistoryEntry>) {
  await updateShared('history', row.id, current => {
    // A delayed lookup must not recreate a deleted row or overwrite a newer, confirmed identity.
    if (historyKind(current) !== 'unknown' || !sameTitle(current.title, row.title) || catalogYear(current.year) !== catalogYear(row.year)) return;
    return patch;
  });
}

/** One shared two-request queue, including repeated mounts and live-query updates. */
export function syncHistoryKinds(): Promise<void> {
  requested = true;
  if (!task) task = (async () => {
    while (requested) {
      requested = false;
      const [rows, follows] = await Promise.all([db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(), db.follows.toArray()]);
      const pending = rows.filter((row) => historyKind(row) === 'unknown');
      let index = 0;
      await Promise.all([0, 1].map(async () => {
        while (index < pending.length) {
          const row = pending[index++];
          const localKind = historyKind(row, follows);
          if (localKind !== 'unknown') { await updateUnclassified(row, { kind: localKind }); continue; }
          if ((row.kindCheckedAt || 0) > Date.now() - 15 * 60_000) continue;
          const source = resolveSource(useAppStore.getState(), row.sourceKey, { url: row.sourceUrl });
          if (!source || !row.vodId || /^https?:\/\//.test(row.vodId)) continue;
          const patch: Partial<HistoryEntry> = { kindCheckedAt: Date.now() };
          try {
            const detail = await api.detail(row.vodId, source, AbortSignal.timeout(8000));
            if (historyDetailMatches(row, detail.videoInfo)) {
              patch.typeName = detail.videoInfo.typeName;
              patch.kind = inferFollowKind(detail.videoInfo.typeName);
            }
          } catch { /* Keep the original progress and retry an unavailable source later. */ }
          await updateUnclassified(row, patch);
        }
      }));
    }
  })().finally(() => { task = undefined; });
  return task;
}
