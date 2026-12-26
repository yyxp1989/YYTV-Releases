'use client';
import { useEffect } from 'react';
import { useAuth } from './auth';
import { db } from '@/lib/db';
import { useAppStore } from '@/lib/store';
import { flushPendingPersistStrict } from '@/lib/persist-storage';
import { saveBeforeUpdate } from '@/lib/app-update';
import { syncUserData } from '@/lib/user-sync';
import { recoverLegacyPresetSources } from '@/lib/legacy-source-migration';

export function NativeUpdateLifecycle() {
  const { verified } = useAuth();
  useEffect(() => {
    const desktop = window.libreTVDesktop; if (!desktop?.onUpdatePrepare) return;
    return desktop.onUpdatePrepare(async nonce => {
      try {
        await saveBeforeUpdate(); flushPendingPersistStrict();
        // Unsent edits already live in the durable IndexedDB outbox. Offline sync never blocks installation.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([syncUserData().catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, 4000); })]).finally(() => clearTimeout(timer));
        await db.transaction('rw', db.tables, async () => {});
        flushPendingPersistStrict();
        await desktop.updatePrepared({ nonce, ok: true, returnPath: location.pathname + location.search });
      } catch {
        await desktop.updatePrepared({ nonce, ok: false, error: '观看资料未能安全保存，请关闭并重新打开 App 后再试' });
      }
    });
  }, []);
  useEffect(() => {
    const desktop = window.libreTVDesktop; if (!verified || !desktop?.updateRendererReady) return;
    let cancelled = false;
    const ready = () => void recoverLegacyPresetSources().then(() => db.open()).then(() => db.transaction('r', [db.history, db.follows, db.progress, db.syncOutbox], async () => {
      await Promise.all([db.history.count(), db.follows.count(), db.progress.count(), db.syncOutbox.count()]);
    })).then(() => {
      flushPendingPersistStrict();
      if (!cancelled) return desktop.updateRendererReady({ legacySourcesReady: !useAppStore.getState().legacySourceRecoveryUnavailable });
    }).catch(() => {});
    if (useAppStore.persist.hasHydrated()) ready();
    const stop = useAppStore.persist.onFinishHydration(ready);
    return () => { cancelled = true; stop(); };
  }, [verified]);
  return null;
}
