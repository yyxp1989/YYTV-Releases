'use client';

import { useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { achievementById, achievementProgress } from '@/lib/achievements';
import { db } from '@/lib/db';
import { readAchievementWorks, recordAchievementWork, shortAchievementWork, unlockAchievements } from '@/lib/achievement-storage';
import { desktopMediaEnabled } from '@/lib/desktop-media';
import { friendsCall, friendsKey } from '@/lib/friends';
import { requestShowFollowing } from '@/lib/following-events';
import { useFriendsStatus } from './friends-panel';
import { achievementStateKey, shortDramaWatchedKey, useAchievementState } from './friends/achievement-queries';
import { useToast } from './toast';

export function useAchievementProgress(accountId?: string) {
  const local = useLiveQuery(readAchievementWorks, []);
  const native = useQuery({
    queryKey: shortDramaWatchedKey,
    queryFn: () => window.libreTVDesktop?.shortDramaWatched?.() ?? [],
    retry: false,
    staleTime: 60_000,
    enabled: desktopMediaEnabled(),
  });
  const evidence = useQuery({
    queryKey: [...friendsKey, accountId, 'achievement-evidence'],
    queryFn: () => friendsCall('achievement-evidence', {}),
    enabled: !!accountId,
    staleTime: 45_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const ready = !desktopMediaEnabled() || !native.isPending;
  return useMemo(() => ready && local
    ? achievementProgress([...local, ...(native.data ?? []).map(shortAchievementWork)], evidence.data)
    : undefined, [ready, local, native.data, evidence.data]);
}

export function AchievementManager() {
  return desktopMediaEnabled() ? <RunAchievements /> : null;
}

function RunAchievements() {
  const { toast } = useToast();
  const client = useQueryClient();
  const status = useFriendsStatus().data;
  const accountId = status?.setup ? status.account?.id : undefined;
  const remote = useAchievementState(accountId);
  const progress = useAchievementProgress(accountId);
  const awards = useLiveQuery(() => db.achievementAwards.toArray(), []);

  useEffect(() => window.libreTVDesktop?.onHongguoEvent(event => {
    if (event.kind === 'completed') void recordAchievementWork(shortAchievementWork(event.card)).catch(() => {});
    if (event.kind === 'progress' && event.marked) void client.invalidateQueries({ queryKey: shortDramaWatchedKey, exact: true });
  }), [client]);

  useEffect(() => {
    if (!progress) return;
    // The database transaction elects one notifier even when two snapshots arrive together.
    void unlockAchievements(progress).then(added => {
      if (!added.length) return;
      const name = achievementById.get(added[0].id)?.name;
      toast(added.length === 1 ? `解锁成就 · ${name}` : `解锁 ${added.length} 枚观影徽章`, 'success', {
        action: { label: '查看成就', onClick: () => requestShowFollowing({ category:'achievements' }) },
      });
    }).catch(() => {});
  }, [progress, toast]);

  useEffect(() => {
    if (!accountId || !awards?.length || !remote.data) return;
    const existing = new Set(remote.data.awards.map(row => row.id));
    const ids = awards.filter(row => achievementById.has(row.id) && !existing.has(row.id)).map(row => row.id);
    if (!ids.length) return;
    void friendsCall('achievement-update', { accountId, ids }).then(() =>
      client.invalidateQueries({ queryKey: achievementStateKey(accountId), exact:true }),
    ).catch(() => {});
  }, [accountId, awards, remote.data, remote.dataUpdatedAt, client]);

  return null;
}
