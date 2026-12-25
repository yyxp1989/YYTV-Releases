import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { readAchievementWorks, shortAchievementWork } from '@/lib/achievement-storage';
import { desktopMediaEnabled } from '@/lib/desktop-media';
import { mergeFinishedWorks } from '@/lib/achievements';
import { useQuery } from '@tanstack/react-query';
import { friendsCall, friendsKey } from '@/lib/friends';

export const achievementStateKey = (accountId?: string) => [...friendsKey, accountId, 'achievement-state'] as const;
export const shortDramaWatchedKey = ['short-drama-watched'] as const;

export function useAchievementState(accountId?: string) {
  return useQuery({
    queryKey: achievementStateKey(accountId),
    queryFn: () => friendsCall('achievement-state', {}),
    enabled: !!accountId,
    staleTime: 20_000,
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useFinishedWorks() {
  const local = useLiveQuery(readAchievementWorks, []);
  const native = useQuery({
    queryKey: shortDramaWatchedKey,
    queryFn: () => window.libreTVDesktop?.shortDramaWatched?.() ?? [],
    retry: false,
    staleTime: 60_000,
    enabled: desktopMediaEnabled(),
  });
  const ready = !desktopMediaEnabled() || !native.isPending;
  const works = useMemo(() => ready && local
    ? [...local, ...(native.data ?? []).map(shortAchievementWork)] : undefined, [ready, local, native.data]);
  const finishedCount = useMemo(() => works && !native.isError
    ? mergeFinishedWorks(works).length : undefined, [works, native.isError]);
  return { works, finishedCount };
}
