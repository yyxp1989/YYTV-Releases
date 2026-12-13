'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { achievements, achievementTabs, type AchievementTab } from '@/lib/achievements';
import { Icon } from './icon';
import { useAchievementProgress } from './achievement-manager';
import { achievementStateKey, useAchievementState } from './friends/achievement-queries';

import { friendsCall } from '@/lib/friends';
import { useFriendAction, Problem } from './friends/controls';
import { AchievementIcon } from './achievement-medal';

export function AchievementWall({ accountId, initiallyOpen }: { accountId?: string; initiallyOpen: boolean }) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const local = useLiveQuery(() => db.achievementAwards.toArray(), []);
  const remote = useAchievementState(accountId);
  const { busy, error, run } = useFriendAction();
  const client = useQueryClient();
  const feature = (featured: string[] | null) => {
    if (!accountId) return;
    void run(async () => {
      await friendsCall('achievement-update', { accountId, featured });
      await client.invalidateQueries({ queryKey: achievementStateKey(accountId), exact: true });
    });
  };
  const progress = useAchievementProgress(accountId);
  const [collection, setCollection] = useState<AchievementTab>('all');
  const [selected, setSelected] = useState<string>();
  const awards = new Map([...(remote.data?.awards || []), ...(local || [])].map(row => [row.id, row.at]));
  const earned = progress?.filter(row => awards.has(row.badge.id)).sort((a,b) =>
    (awards.get(b.badge.id) || 0) - (awards.get(a.badge.id) || 0)) ?? [];
  const locked = progress?.filter(row => !awards.has(row.badge.id) && (collection === 'all' || row.badge.kind === collection))
    .sort((a,b) => b.count / b.badge.target - a.count / a.badge.target || a.badge.target - b.badge.target) ?? [];
  const nearby = locked.slice(0,3);
  const shown = earned.filter(row => collection === 'all' || row.badge.kind === collection);
  const current = progress?.find(row => row.badge.id === selected);
  const unlocked = selected ? awards.has(selected) : false;
  const featured = remote.data?.featured;
  const selectable = selected && remote.data?.awards.some(row => row.id === selected);
  const displayed = selected && featured?.includes(selected);
  const open = (id: string) => setSelected(value => value === id ? undefined : id);
  return <section className="achievement-wall" aria-label="成就徽章">
    <header className="today-heading"><h3>成就徽章 <span>{expanded ? shown.length : earned.length} / {!expanded || collection === 'all' ? achievements.length : achievements.filter(badge => badge.kind === collection).length}</span></h3>
      <div className="following-tabs" role="group" aria-label="徽章范围">
        {expanded && achievementTabs.map(([value, label]) =>
          <button key={value} type="button" aria-pressed={collection === value}
            onClick={() => { setCollection(value); setSelected(undefined); }}>{label}</button>)}
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起徽章' : '查看徽章'}</button>
      </div>
    </header>
    {!expanded && !!earned.length && <div className="achievement-strip">
      {earned.slice(0, 5).map(({badge}) => <button type="button" key={badge.id} aria-label={badge.name}
        aria-describedby={`award-tip-${badge.id}`} onClick={() => { setCollection('all'); setSelected(badge.id); setExpanded(true); }}>
        <AchievementIcon badge={badge} />
        <span className="achievement-tip" role="tooltip" id={`award-tip-${badge.id}`}>
          <strong>{badge.name}</strong>{badge.detail}
        </span>
      </button>)}
    </div>}
    {expanded && (!progress ? <p className="text-sm text-muted">正在读取成就…</p> : <>
      {!!shown.length && <div className="achievement-grid">{shown.map(({badge}) =>
        <button type="button" className="achievement-tile" aria-expanded={selected === badge.id} key={badge.id} onClick={() => open(badge.id)}>
          <AchievementIcon badge={badge} /><span>{badge.name}</span>
        </button>)}</div>}
      {!!nearby.length && <section className="achievement-next"><h4>即将解锁</h4>
        <div className="achievement-next-list">{nearby.map(({badge,count}) => <button type="button" key={badge.id}
          aria-expanded={selected === badge.id} onClick={() => open(badge.id)}>
          <AchievementIcon badge={badge} /><span>{badge.name}</span><small>{count} / {badge.target}</small>
        </button>)}</div>
      </section>}
      {current && <div className="achievement-detail" aria-label={current.badge.name}>
        <div><strong>{current.badge.name}</strong><p>{current.badge.detail}</p></div>
        <button type="button" aria-label="收起徽章详情" onClick={() => setSelected(undefined)}><Icon name="close" className="h-4 w-4" /></button>
        {unlocked && <small>解锁于 {new Intl.DateTimeFormat('zh-CN',{ dateStyle:'medium' }).format(awards.get(current.badge.id))}</small>}
        {selectable && selected && <div className="achievement-feature">
          <button type="button" className="btn-ghost" disabled={busy || (!displayed && (featured?.length || 0) >= 3)}
            onClick={() => feature(displayed ? featured!.filter(id => id !== selected) : [...(featured ?? []), selected])}>
            {displayed ? '取消简介展示' : '展示在简介'}
          </button>
          {featured && <button type="button" className="btn-ghost" disabled={busy} onClick={() => feature(null)}>自动展示最近徽章</button>}
          {featured && <small>已选择 {featured.length} / 3</small>}
          <Problem text={error} />
        </div>}
        {!!current.works.length && <ul>{current.works.slice(0, 60).map((work, index) => <li key={index}>{work.title}{work.year ? ` · ${work.year}` : ''}</li>)}</ul>}
      </div>}
      {locked.length > 3 && <details className="achievement-remaining" key={collection} open={collection !== 'all'}>
        <summary>更多待解锁徽章 · {locked.length - 3}</summary>
        <div>{locked.slice(3).map(({badge,count}) => <article key={badge.id}>
          <AchievementIcon badge={badge} />
          <div><strong>{badge.name}</strong><p>{badge.detail}</p></div>
          <small>{count} / {badge.target}</small>
        </article>)}</div>
      </details>}
    </>)}
  </section>;
}
