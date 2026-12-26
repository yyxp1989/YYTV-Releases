'use client';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { userSyncStatus } from '@/lib/user-sync';
import { useAuth } from './auth';
import { db } from '@/lib/db';
import { enqueueFollowChecks } from '@/lib/follow-sync';
import { followTab } from '@/lib/following';
import type { FollowEntry } from '@/lib/following';
import { useAppStore } from '@/lib/store';
import { FollowPolling } from '@/lib/follow-polling';
import { changedFollowNotices } from '@/lib/follow-notifications';
import { requestShowFollowing, SHORT_DRAMA_FOLLOW_PREFIX } from '@/lib/following-events';
import { accountFavoritesKey, refreshShortDramaFollows, resetShortDramaFollows, serialsKey } from '@/lib/short-drama-follows';
import { useToast } from './toast';
import { desktopMediaEnabled } from '@/lib/desktop-media';

/** Remains mounted across routes; polling never restarts when switching catalog pages. */
export function FollowManager() {
  const client = useQueryClient();
  const { toast } = useToast();
  const { verified } = useAuth(); const sources = useAppStore((state) => state.envSources); const selected = useAppStore((state) => state.selectedKeys);
  const entries = useLiveQuery(() => db.follows.toArray(), []);
  const previous = useRef<Map<string, FollowEntry> | undefined>(undefined);
  const sync = useSyncExternalStore(userSyncStatus.subscribe, userSyncStatus.snapshot, userSyncStatus.snapshot);
  const ready = verified && sync.ready && useAppStore.persist.hasHydrated() && !!(sources.length || selected.length) && entries !== undefined;
  // Establish the baseline before startup checks; also catch updates arriving from LAN devices.
  useEffect(() => {
    if (!verified || !sync.ready) { previous.current = undefined; return; }
    if (!entries || !desktopMediaEnabled()) return;
    const notices = previous.current ? changedFollowNotices(previous.current, entries) : [];
    previous.current = new Map(entries.map(entry => [entry.id, entry]));
    for (let i = 0; i < notices.length; i += 64) void window.libreTVDesktop?.followNotify(notices.slice(i, i + 64)).catch(() => {});
  }, [entries, verified, sync.ready]);
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktopMediaEnabled() || !desktop?.onFollowOpen) return;
    const open = async (id: string) => {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      document.querySelector<HTMLElement>('.art-fullscreen-web .art-control-fullscreenWeb')?.click();
      requestShowFollowing(id.startsWith(SHORT_DRAMA_FOLLOW_PREFIX)
        ? { id: id.slice(SHORT_DRAMA_FOLLOW_PREFIX.length), category: 'shortDrama' } : { id });
    };
    const stop = desktop.onFollowOpen(id => { void open(id); });
    void desktop.followReady().then(id => { if (id) void open(id); }).catch(() => {});
    return stop;
  }, []);
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktopMediaEnabled() || !desktop?.onShortDramaFollowChange) return;
    const refresh = (reset = false, serial = false) => {
      if (serial) {
        void client.invalidateQueries({ queryKey: serialsKey });
        return;
      }
      if (reset) {
        resetShortDramaFollows();
        void client.resetQueries({ queryKey: accountFavoritesKey });
      }
      void refreshShortDramaFollows().catch(() => {});
    };
    const stopUpdates = desktop.onShortDramaFollowChange(refresh);
    const stopReserved = desktop.onShortDramaReserved(title => toast(`已预约《${title}》`, 'success', {
      action: { label: '查看预约', onClick: () => requestShowFollowing({ category: 'shortDrama' }) },
    }));
    refresh();
    return () => { stopUpdates(); stopReserved(); };
  }, [client, toast]);
  useEffect(() => {
    if (!ready) return;
    const polling = new FollowPolling(async () => {
      const entries = await db.follows.toArray();
      await enqueueFollowChecks(entries.filter(entry => followTab(entry) === 'updating').map(entry => entry.id));
    }, () => navigator.onLine !== false);
    const visible = () => { if (!document.hidden) polling.wake(); };
    const stopWake = window.libreTVDesktop?.onFollowWake(polling.wake);
    window.addEventListener('online', polling.wake); window.addEventListener('focus', polling.wake);
    document.addEventListener('visibilitychange', visible);
    polling.start();
    return () => {
      polling.stop(); stopWake?.();
      window.removeEventListener('online', polling.wake); window.removeEventListener('focus', polling.wake);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [ready]);
  return null;
}
