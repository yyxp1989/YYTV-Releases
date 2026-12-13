'use client';

import { useQuery } from '@tanstack/react-query';
import { achievementById } from '@/lib/achievements';
import { friendsCall, friendsKey, type Friend, type FriendPerson } from '@/lib/friends';
import { formatRelativeTime } from '@/lib/utils';
import { Avatar } from './controls';
import { useAchievementState } from './achievement-queries';
import { AchievementIcon } from '../achievement-medal';

export function FriendAchievementFeed({ me, friends, showEmpty }: { me: FriendPerson; friends: Friend[]; showEmpty?: boolean }) {
  const state = useAchievementState(me.id);
  const following = new Map(friends.filter(row => row.following).map(row => [row.person.id, row]));
  const cards = new Map<string, { friend: Friend; badges: string[]; at: number }>();
  for (const award of state.data?.friends || []) {
    const friend = following.get(award.accountId);
    if (!friend || !achievementById.has(award.id)) continue;
    const card = cards.get(award.accountId) || { friend, badges: [], at: award.at };
    if (card.badges.length < 3) card.badges.push(award.id);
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
          {badges.map(id => {
            const badge = achievementById.get(id)!;
            return <span title={badge.name} key={id}><AchievementIcon badge={badge} /><span>{badge.name}</span></span>;
          })}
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
  const badges = query.isSuccess && query.isFetchedAfterMount ? query.data.awards.flatMap(row => {
    const badge = achievementById.get(row.id);
    return badge ? [badge] : [];
  }) : [];
  if (!badges.length) return null;
  return <section aria-label="观影成就"><h4 className="mb-3 text-center text-sm text-muted">观影成就</h4><div className="profile-achievements">{badges.map(badge =>
    <div key={badge.id} title={badge.detail}><AchievementIcon badge={badge} /><span>{badge.name}</span></div>)}</div></section>;
}
