'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { ACHIEVEMENT_PROFILE_LIMIT, achievements, achievementTabs, type AchievementTab } from '@/lib/achievements';
import { Icon } from './icon';
import { useAchievementProgress } from './achievement-manager';
import { achievementStateKey, useAchievementState } from './friends/achievement-queries';

import { friendsCall } from '@/lib/friends';
import { useFriendAction, Problem } from './friends/controls';
import { AchievementIcon } from './achievement-medal';

function positionTip(button: HTMLButtonElement) {
  const room = button.closest('.achievement-strip')!.getBoundingClientRect().right - button.getBoundingClientRect().left;
  button.style.setProperty('--tip-room', room + 'px');
}

function reveal(node: HTMLButtonElement | null) { node?.scrollIntoView({block: 'nearest'}); }

function FeaturedCheck() {
  return <span className="achievement-featured-check" title="已设为简介展示" aria-hidden="true"><Icon name="check" /></span>;
}

export function AchievementWall({ accountId, initiallyOpen }: { accountId?: string; initiallyOpen: boolean }) {
  const [visible, setVisible] = useState(initiallyOpen);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (initiallyOpen) dialog.current?.showModal();
  }, [initiallyOpen]);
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
  const matches = (badge: typeof achievements[number]) => collection === 'all' || badge.kind === collection;
  const shown = earned.filter(row => matches(row.badge));
  const locked = progress?.filter(row => !awards.has(row.badge.id) && matches(row.badge))
    .sort((a,b) => b.count / b.badge.target - a.count / a.badge.target || a.badge.target - b.badge.target) ?? [];
  const rows = [...shown, ...locked];
  const current = rows.find(row => row.badge.id === selected) ?? rows[0];
  const id = current?.badge.id;
  const unlockedAt = id ? awards.get(id) : undefined;
  const featured = remote.data?.featured;
  const featuredIds = new Set(featured);
  const selectable = id && remote.data?.awards.some(row => row.id === id);
  const displayed = !!id && featuredIds.has(id);
  const badgeLabel = (badge: typeof achievements[number]) => featuredIds.has(badge.id)
    ? `${badge.name}，已设为简介展示` : badge.name;
  const open = (badgeId?: string) => {
    setCollection('all');
    setSelected(badgeId);
    setVisible(true);
    dialog.current?.showModal();
  };
  return <section className="achievement-wall" aria-label="成就徽章">
    <header className="today-heading">
      <h3>成就徽章 <span>{earned.length} / {achievements.length}</span></h3>
      <button type="button" className="achievement-more" aria-haspopup="dialog" onClick={() => open()}>
        更多 <Icon name="chevronRight" />
      </button>
    </header>
    {earned.length ? <div className="achievement-strip">
      {earned.map(({badge}) => <button type="button" key={badge.id} aria-label={badgeLabel(badge)}
        onMouseEnter={event => positionTip(event.currentTarget)} onFocus={event => positionTip(event.currentTarget)}
        aria-describedby={`award-tip-${badge.id}`} onClick={() => open(badge.id)}>
        <AchievementIcon badge={badge} />
        {featuredIds.has(badge.id) && <FeaturedCheck />}
        <span className="achievement-tip" role="tooltip" id={`award-tip-${badge.id}`}>
          <strong>{badge.name}</strong>{badge.detail}
        </span>
      </button>)}
    </div> : <p className="text-sm text-muted">{progress ? '看完第一部作品，点亮第一枚徽章。' : '正在读取成就…'}</p>}
    <dialog ref={dialog} className="badge-browser" aria-label="全部徽章"
      onKeyDown={event => event.stopPropagation()}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      onClose={() => { setVisible(false); setCollection('all'); setSelected(undefined); }}>
      <div className="badge-browser-body">
        <header>
          <h3>成就徽章 <span>{shown.length} / {achievements.filter(matches).length}</span></h3>
          <button type="button" aria-label="关闭全部徽章" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </header>
        <div className="following-tabs" role="group" aria-label="徽章分类">
          {achievementTabs.map(([value, label]) =>
            <button key={value} type="button" aria-pressed={collection === value}
              onClick={() => { setCollection(value); setSelected(undefined); }}>{value === 'all' ? '全部徽章' : label}</button>)}
        </div>
        {visible ? <div className="badge-layout">
          <div className="achievement-grid" key={collection}>
            {rows.map(({badge,count}) => <button type="button" key={badge.id}
              ref={badge.id === selected ? reveal : undefined}
              className="achievement-tile" aria-pressed={id === badge.id}
              data-locked={!awards.has(badge.id)} onClick={() => setSelected(badge.id)}>
              <AchievementIcon badge={badge} />
              {featuredIds.has(badge.id) && <FeaturedCheck />}
              <span>{badge.name}</span>
              {featuredIds.has(badge.id) && <span className="sr-only">已设为简介展示</span>}
              {!awards.has(badge.id) && <small>{count} / {badge.target}</small>}
            </button>)}
          </div>
          {current && <aside className="achievement-detail" key={id} aria-label="徽章详情">
            <AchievementIcon badge={current.badge} />
            <strong>{current.badge.name}</strong>
            <p>{current.badge.detail}</p>
            <small>{unlockedAt != null ? '解锁于 ' + new Intl.DateTimeFormat('zh-CN',{ dateStyle:'medium' }).format(unlockedAt) :
              `已完成 ${current.count} / ${current.badge.target}`}</small>
            {selectable && id && <div className="achievement-feature">
              <button type="button" className="btn-ghost" disabled={busy || (!displayed && featuredIds.size >= ACHIEVEMENT_PROFILE_LIMIT)}
                onClick={() => {
                  const ids = featured ?? [];
                  feature(displayed ? ids.filter(other => other !== id) : [...ids, id]);
                }}>
                {displayed ? '取消简介展示' : '展示在简介'}
              </button>
              {featured && <button type="button" className="btn-ghost" disabled={busy} onClick={() => feature(null)}>自动展示最近徽章</button>}
              {featured && <small>已选择 {featured.length} / {ACHIEVEMENT_PROFILE_LIMIT}</small>}
              <Problem text={error} />
            </div>}
            {!!current.works.length && <section><h4>相关作品 · {current.works.length}</h4>
              <ul>{current.works.map((work, index) => <li key={index}>{work.title}{work.year ? ` · ${work.year}` : ''}</li>)}</ul>
            </section>}
          </aside>}
        </div> : null}
      </div>
    </dialog>
  </section>;
}
