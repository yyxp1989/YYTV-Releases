'use client';

import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { useQuery } from '@tanstack/react-query';
import { achievementById, type Achievement } from '@/lib/achievements';
import { friendsCall, friendsKey, type Friend, type FriendPerson } from '@/lib/friends';
import { formatRelativeTime } from '@/lib/utils';
import { Avatar } from './controls';
import { useAchievementState, useFinishedWorks } from './achievement-queries';
import { AchievementIcon } from '../achievement-medal';

export function FriendAchievementFeed({ me, friends, showEmpty }: { me: FriendPerson; friends: Friend[]; showEmpty?: boolean }) {
  const state = useAchievementState(me.id);
  const following = new Map(friends.filter(row => row.following).map(row => [row.person.id, row]));
  const cards = new Map<string, { friend: Friend; badges: Achievement[]; at: number }>();
  for (const award of state.data?.friends || []) {
    const friend = following.get(award.accountId);
    const badge = achievementById.get(award.id);
    if (!friend || !badge) continue;
    const card = cards.get(award.accountId) || { friend, badges: [], at: award.at };
    if (card.badges.length < 3) card.badges.push(badge);
    cards.set(award.accountId, card);
  }
  if (!cards.size) return showEmpty ? <p className="py-12 text-center text-muted">{state.isPending ? '正在读取成就…' : state.isError ? '暂时无法读取成就' : '还没有新的成就'}</p> : null;
  return <section aria-label="搭子成就" className="friend-achievements">
    <h3>搭子成就</h3>
    <div className="friend-achievements-list">
      {[...cards.values()].slice(0, 8).map(({ friend, badges, at }) => <article key={friend.person.id}>
        <Avatar person={friend.person} />
        <div><strong>{friend.alias || friend.person.name}</strong><small>{formatRelativeTime(at)}</small></div>
        <div className="friend-achievement-medals">
          {badges.map(badge => <span key={badge.id} title={badge.detail}>
            <AchievementIcon badge={badge} /><span>{badge.name}</span>
          </span>)}
        </div>
      </article>)}
    </div>
  </section>;
}

export function ProfileAchievements({ viewer, person }: { viewer: string; person: FriendPerson }) {
  const query = useQuery({
    queryKey: [...friendsKey, viewer, 'achievement-profile', person.id],
    queryFn: () => friendsCall('achievement-profile', { friendId: person.id }),
    refetchInterval: 30_000, staleTime: 0, retry: false,
  });
  if (!query.isSuccess || !query.isFetchedAfterMount) return null;
  const { awards, finishedCount, achievementCount } = query.data;
  const badges = awards.flatMap(award => {
    const badge = achievementById.get(award.id);
    return badge ? [badge] : [];
  });
  const self = viewer === person.id;
  if (!self && !badges.length && achievementCount === undefined) return null;
  return <section aria-label="观影成就" className="grid justify-items-center gap-3">
    {self ? <MyProfileTotals viewer={viewer} /> : achievementCount !== undefined &&
      <ProfileTotals finished={finishedCount} earned={achievementCount} />}
    {badges.length > 0 && <div className="profile-achievements" aria-label="展示徽章">{badges.map(badge =>
      <div key={badge.id} title={badge.detail}><AchievementIcon badge={badge} /><span>{badge.name}</span></div>)}</div>}
  </section>;
}

function MyProfileTotals({ viewer }: { viewer: string }) {
  const state = useAchievementState(viewer);
  const local = useLiveQuery(() => db.achievementAwards.toArray(), []);
  const { finishedCount } = useFinishedWorks();
  if (!state.data?.visible || !local) return null;
  const earned = new Set([...state.data.awards, ...local].map(row => row.id)).size;
  const synced = state.data.finishedCount;
  return <ProfileTotals finished={synced == null ? finishedCount : Math.max(synced, finishedCount ?? 0)} earned={earned} />;
}

function ProfileTotals({ finished, earned }: { finished?: number | null; earned: number }) {
  return <div className="flex flex-wrap items-center justify-center gap-x-4 text-sm text-muted">
    {finished != null && <span>已看完 <strong className="text-base text-content">{finished}</strong> 部</span>}
    <span>已获成就 <strong className="text-base text-content">{earned}</strong> 枚</span>
  </div>;
}
