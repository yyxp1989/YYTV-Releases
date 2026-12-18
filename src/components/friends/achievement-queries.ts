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
