'use client';

import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { useQuery } from '@tanstack/react-query';
import { achievementById, type Achievement } from '@/lib/achievements';
import { friendsCall, friendsKey, type Friend, type FriendPerson } from '@/lib/friends';
import { useState } from 'react';
import { Avatar, PersonLabel, Problem, useFriendAction } from './controls';
import { useAchievementState, useFinishedWorks } from './achievement-queries';
import { AchievementIcon } from '../achievement-medal';

export function FriendAchievementFeed({ me, friends, showEmpty }: { me: FriendPerson; friends: Friend[]; showEmpty?: boolean }) {
  const state = useAchievementState(me.id);
  const following = new Map(friends.filter(row => row.following).map(row => [row.person.id, row]));
  const cards = new Map<string, { friend: Friend; badges: Achievement[] }>();
  for (const award of state.data?.friends || []) {
    const friend = following.get(award.accountId);
    const badge = achievementById.get(award.id);
    if (!friend || !badge) continue;
    const card = cards.get(award.accountId) || { friend, badges: [] };
    if (card.badges.length < 3) card.badges.push(badge);
    cards.set(award.accountId, card);
  }
  if (!cards.size) return showEmpty ? <p className="py-12 text-center text-muted">{state.isPending ? '正在读取成就…' : state.isError ? '暂时无法读取成就' : '还没有新的成就'}</p> : null;
  return <section aria-label="搭子成就" className="friend-achievements">
    <h3>搭子成就</h3>
    <div className="friend-achievements-list">
      {[...cards.values()].slice(0, 8).map(({ friend, badges }) => <article key={friend.person.id}>
        <Avatar person={friend.person} />
        <strong className="truncate">{friend.alias || friend.person.name}</strong>
        <div className="friend-achievement-medals">
          {badges.map(badge => <span key={badge.id} title={badge.detail}>
            <AchievementIcon badge={badge} /><span>{badge.name}</span>
          </span>)}
        </div>
      </article>)}
    </div>
  </section>;
}

function useProfileAchievements(viewer: string, person: FriendPerson, all = false) {
  return useQuery({
    queryKey: [...friendsKey, viewer, 'achievement-profile', person.id, all],
    queryFn: () => friendsCall('achievement-profile', { friendId: person.id, all }),
    refetchInterval: 30_000, staleTime: 0, retry: false,
  });
}

export function FriendSummary({ viewer, friend, onRemoved }: {
  viewer: string; friend: Friend; onRemoved: (id: string) => Promise<void>;
}) {
  const { person, alias, mutual } = friend;
  const query = useProfileAchievements(viewer, person, true);
  const [expanded, setExpanded] = useState(true);
  const totals = query.isSuccess && query.isFetchedAfterMount ? query.data : undefined;
  const badges = totals?.achievementCount ? knownBadges(totals.awards) : [];
  const [confirm, setConfirm] = useState(false);
  const { busy, error, run } = useFriendAction();
  const remove = () => void run(async () => {
    await friendsCall('friend-remove', { friendId: person.id });
    await onRemoved(person.id);
  });
  return <header className="friend-summary" aria-label="搭子资料">
    <PersonLabel person={person} alias={alias} showId />
    {totals?.achievementCount !== undefined &&
      <ProfileTotals finished={totals.finishedCount} earned={totals.achievementCount}
        disclosure={badges.length ? { expanded, toggle: () => setExpanded(!expanded) } : undefined} />}
    {query.isError && <Problem text="统计暂不可用" retry={() => void query.refetch()} />}
    {mutual && confirm ? <div className="flex w-full flex-wrap items-center gap-3 text-sm">
      <span className="text-muted">取消互关将删除双方的私人推荐与留言。</span>
      <button type="button" className="text-danger" disabled={busy} onClick={remove}>确认取消关注</button>
      <button type="button" disabled={busy} onClick={() => setConfirm(false)}>返回</button>
    </div> : <button type="button" className="ml-auto shrink-0 py-2 text-sm text-muted hover:text-danger"
      disabled={busy} onClick={mutual ? () => setConfirm(true) : remove}>取消关注</button>}
    <Problem text={error} />
    {expanded && badges.length > 0 && <ul aria-label="已获成就图标" className="friend-summary-badges">
      {badges.map(badge => <li key={badge.id} tabIndex={0} aria-label={badge.name} aria-describedby={`friend-tip-${badge.id}`}>
        <AchievementIcon badge={badge} />
        <span className="achievement-tip" role="tooltip" id={`friend-tip-${badge.id}`}>
          <strong>{badge.name}</strong>{badge.detail}
        </span>
      </li>)}
    </ul>}
  </header>;
}

function knownBadges(awards: { id: string }[]) {
  return awards.flatMap(award => {
    const badge = achievementById.get(award.id);
    return badge ? [badge] : [];
  });
}

export function ProfileAchievements({ viewer, person }: { viewer: string; person: FriendPerson }) {
  const query = useProfileAchievements(viewer, person);
  if (!query.isSuccess || !query.isFetchedAfterMount) return null;
  const { awards, finishedCount, achievementCount } = query.data;
  const badges = knownBadges(awards);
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

function ProfileTotals({ finished, earned, disclosure }: {
  finished?: number | null; earned: number; disclosure?: { expanded: boolean; toggle: () => void };
}) {
  const label = <>已获成就 <strong className="text-base text-content">{earned}</strong> 枚</>;
  return <div className="flex flex-wrap items-center justify-center gap-x-4 text-sm text-muted">
    {finished != null && <span>已看完 <strong className="text-base text-content">{finished}</strong> 部</span>}
    {disclosure ? <button type="button" className="friend-badge-toggle" aria-expanded={disclosure.expanded}
      onClick={disclosure.toggle}>{label}</button> : <span>{label}</span>}
  </div>;
}
