'use client';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/lib/db';
import { followCategory, followUpdateText, followWatchText } from '@/lib/following';
import { requestShowFollowing, type FollowingCategory, type FollowingRequest } from '@/lib/following-events';
import { useShortDramaFollows, useShortDramaSerials } from '@/lib/short-drama-follows';
import { Icon } from './icon';
import { useFriendsStatus } from './friends-panel';

export function FollowNav({ defaultCategory }: { defaultCategory?: FollowingCategory }) {
  const entries = useLiveQuery(() => db.follows.filter(entry => entry.newUpdate).toArray(), [], []);
  const updated = [...entries].sort((a,b) => (b.checkedAt || b.addedAt) - (a.checkedAt || a.addedAt));
  const reservations = useShortDramaFollows();
  const newReservations = (reservations?.online || []).filter(row => reservations?.newIds?.includes(row.id));
  const newSerials = useShortDramaSerials().data?.filter(row => row.unread) || [];
  const updates = updated.length + newReservations.length + newSerials.length;
  const friends = useFriendsStatus();
  const unread = friends.data?.unread ?? 0;
  const showLogin = friends.isSuccess && friends.data.configured && (!friends.data.account || !friends.data.setup);
  const badge = updates + unread;
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), ignoreFocus = useRef(false);
  const id = useId();
  const cancelClose = () => { clearTimeout(timer.current); };
  const close = () => { cancelClose(); setPosition(null); };
  const deferClose = () => { cancelClose(); timer.current = setTimeout(() => setPosition(null), 160); };
  const show = () => {
    if (document.querySelector('[aria-modal="true"]')) return;
    cancelClose(); const rect = trigger.current?.getBoundingClientRect(); if (!rect) return;
    const width = Math.min(360, innerWidth - 24);
    setPosition({ left: Math.max(12, Math.min(rect.right - width, innerWidth - width - 12)), top: rect.bottom + 8 });
  };
  const openList = (request?: FollowingRequest) => {
    ignoreFocus.current = true; close();
    trigger.current?.focus();
    requestShowFollowing(request ?? { category: defaultCategory });
  };
  const open = position !== null;
  useLayoutEffect(() => {
    if (open) panel.current?.showPopover?.();
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const closeOnMove = () => setPosition(null);
    const outside = (event: PointerEvent) => { if (!trigger.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setPosition(null); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setPosition(null); if (panel.current?.contains(document.activeElement)) { ignoreFocus.current = true; trigger.current?.focus(); } } };
    window.addEventListener('resize', closeOnMove); window.addEventListener('scroll', closeOnMove); document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { window.removeEventListener('resize', closeOnMove); window.removeEventListener('scroll', closeOnMove); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const blur = (event: FocusEvent) => { const next = event.relatedTarget as Node | null; if (!trigger.current?.contains(next) && !panel.current?.contains(next)) deferClose(); };
  return <>
    <button ref={trigger} type="button" onClick={() => openList()} onMouseEnter={show} onMouseLeave={deferClose} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); show(); requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('button')?.focus()); } }} onFocus={() => { if (ignoreFocus.current) ignoreFocus.current = false; else show(); }} onBlur={blur} className="follow-nav" aria-haspopup="dialog" aria-label={`我的${updates ? `，${updates} 部有更新` : ''}${unread ? `，${unread} 条好友未读消息` : ''}`} aria-describedby={open ? id : undefined}><Icon name="cinema" /><span className="follow-nav-label">我的</span>{badge > 0 && <span className="follow-badge" aria-hidden>{badge > 99 ? '99+' : badge}</span>}</button>
    {position && createPortal(<div ref={panel} id={id} popover="manual" role="region" aria-label="通知" className="follow-preview" style={{ ...position, maxHeight: `min(420px, calc(100dvh - ${position.top + 12}px))` }} onMouseEnter={cancelClose} onMouseLeave={deferClose} onFocus={cancelClose} onBlur={blur}>
      <div className="follow-preview-heading"><strong>通知</strong><span>{updates} 部有更新</span></div>
      {unread > 0 && <ul><li><button type="button" onClick={() => openList({ category: 'friends' })}>
        <strong>好友动态</strong><span>{unread} 条未读</span>
      </button></li></ul>}
      {updates ? <ul>{newReservations.map(row => <li key={`short-drama:${row.id}`}><button type="button" onClick={() => openList({ id: row.id, category: 'shortDrama' })}><strong>{row.title}</strong><span>短剧已上线</span></button></li>)}
        {newSerials.map(row => <li key={`serial:${row.id}`}><button type="button" onClick={() => openList({ id: `serial:${row.id}`, category: 'shortDrama' })}>
          <strong>{row.title}</strong><span>更新至第 {row.total} 集</span>
        </button></li>)}
        {updated.map(entry => <li key={entry.id}><button type="button" onClick={() => openList({ id: entry.id, category: followCategory(entry) })}><strong>{entry.title}</strong><span>{followWatchText(entry)} / {followUpdateText(entry)}</span></button></li>)}</ul> : <p className="follow-preview-empty">暂无新的资源更新</p>}
      {showLogin && <button type="button" className="follow-preview-login" onClick={() => openList({ category: 'friends' })}>
        <span>{friends.data.expired ? '观影搭子登录已过期' : '加入观影搭子'}</span>
        <strong>{friends.data.expired ? '重新登录' : '注册｜登录'}</strong>
      </button>}
    </div>, document.body)}
  </>;
}
