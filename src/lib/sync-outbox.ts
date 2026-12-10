import { db, retainSharedIntent } from './db';
import { normalizeSyncArtwork, validateSyncRequest, type SyncMeta, type SyncOperation } from './user-sync-model';

/** A bad durable operation must not hold every other record behind a permanently failing batch. */
export async function readSyncBatch(meta: SyncMeta): Promise<SyncOperation[]> {
  const candidates = await db.syncOutbox.orderBy('seq').filter(operation => !operation.blocked).limit(100).toArray();
  const operations: SyncOperation[] = []; let bytes = 0;
  for (const original of candidates) {
    const record = await db[original.table]?.get(original.key) as unknown as Record<string, unknown> | undefined;
    const operation = normalizeSyncArtwork(original, typeof record?.sourceUrl === 'string' ? record.sourceUrl : undefined);
    try {
      validateSyncRequest({ clientId: meta.clientId, serverId: meta.serverId, cursor: meta.cursor, sentAt: Date.now(), operations: [operation], protocol: 2 });
    } catch {
      await db.syncOutbox.update(original.seq!, { blocked: '资料字段不兼容，已保留在本机' }); continue;
    }
    const size = new TextEncoder().encode(JSON.stringify(operation)).byteLength;
    if (operations.length && bytes + size > 1024 * 1024) break;
    if (operation !== original) await db.syncOutbox.update(original.seq!, { fields: operation.fields });
    if (['delete', 'clear', 'put'].includes(operation.kind)) await retainSharedIntent(operation);
    operations.push(operation); bytes += size;
  }
  return operations;
}
