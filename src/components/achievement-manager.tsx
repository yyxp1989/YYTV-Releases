'use client';

import { useEffect, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { achievementById, achievementProgress, canSyncAchievement } from '@/lib/achievements';
import { db } from '@/lib/db';
import { recordAchievementWork, shortAchievementWork, unlockAchievements } from '@/lib/achievement-storage';
import { desktopMediaEnabled } from '@/lib/desktop-media';
import { friendsCall, friendsKey } from '@/lib/friends';
import type { HongguoAchievementDetails } from '@/lib/hongguo';
import { requestShowFollowing } from '@/lib/following-events';
import { useFriendsStatus } from './friends-panel';
import { achievementStateKey, shortDramaWatchedKey, useAchievementState, useFinishedWorks } from './friends/achievement-queries';
import { useToast } from './toast';

const SHORT_DETAIL_BATCH = 12;
const combineShortDetails = (results: { data?: HongguoAchievementDetails[] }[]) =>
  results.flatMap(result => result.data ?? []);

export function useAchievementProgress(accountId?: string) {
  return useAchievementSnapshot(accountId).progress;
}

function useAchievementSnapshot(accountId?: string) {
  const { works, finishedCount } = useFinishedWorks();
  const batches = useMemo(() => {
    const ids = [...new Set(works?.flatMap(work => work.kind === 'short' && work.seriesId &&
      /^(?!0+$)\d{1,30}$/.test(work.seriesId) ? [work.seriesId] : []))].sort();
    const chunks = [];
    for (let offset = 0; offset < ids.length; offset += SHORT_DETAIL_BATCH) {
      chunks.push(ids.slice(offset, offset + SHORT_DETAIL_BATCH));
    }
    return chunks;
  }, [works]);
  const fetchDetails = typeof window !== 'undefined' ? window.libreTVDesktop?.shortDramaAchievementDetails : undefined;
  const details = useQueries({
    queries: fetchDetails ? batches.map(ids => ({
      queryKey: ['short-drama-achievement-details', ids],
      queryFn: () => fetchDetails(ids),
      staleTime: 300_000,
      refetchInterval: 300_000,
      retry: false,
    })) : [],
    combine: combineShortDetails,
  });
  const evidence = useQuery({
    queryKey: [...friendsKey, accountId, 'achievement-evidence'],
    queryFn: () => friendsCall('achievement-evidence', {}),
    enabled: !!accountId,
    staleTime: 45_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const progress = useMemo(() => {
    if (!works) return undefined;
    const byId = new Map(details.map(row => [row.seriesId, row]));
    const enriched = works.map(work => {
      const detail = work.kind === 'short' && work.seriesId ? byId.get(work.seriesId) : undefined;
      return detail ? { ...work, tags: [...(work.tags ?? []), ...detail.tags], shortSeason: detail.shortSeason } : work;
    });
    return achievementProgress(enriched, evidence.data);
  }, [works, details, evidence.data]);
  return { progress, finishedCount };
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
  const { progress, finishedCount } = useAchievementSnapshot(accountId);
  const awards = useLiveQuery(() => db.achievementAwards.toArray(), []);

  useEffect(() => window.libreTVDesktop?.onHongguoEvent(event => {
    if (event.kind === 'completed') void recordAchievementWork(shortAchievementWork(event.card)).catch(() => {});
    if (event.kind === 'progress' && (event.marked || event.finished)) {
      void client.invalidateQueries({ queryKey: shortDramaWatchedKey, exact: true });
    }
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
    if (!accountId || !awards || !remote.data) return;
    const existing = new Set(remote.data.awards.map(row => row.id));
    const ids = awards.filter(row => canSyncAchievement(row.id, remote.data?.badgeIds) && !existing.has(row.id)).map(row => row.id);
    const previous = remote.data.finishedCount;
    const syncCount = remote.data.visible && previous !== undefined && finishedCount !== undefined &&
      finishedCount > (previous ?? -1);
    if (!ids.length && !syncCount) return;
    void friendsCall('achievement-update', { accountId, ids, ...(syncCount ? { finishedCount } : {}) }).then(() =>
      client.invalidateQueries({ queryKey: achievementStateKey(accountId), exact:true }),
    ).catch(() => {});
  }, [accountId, awards, finishedCount, remote.data, remote.dataUpdatedAt, client]);

  return null;
}
