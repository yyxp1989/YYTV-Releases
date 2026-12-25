'use client';

import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { friendsCall, friendsKey, type Friend, type FriendHome, type FriendPerson, type SocialCard } from '@/lib/friends';
import { Avatar, Block, Check, CopyText, inputClass, labelClass, PersonLabel, Problem, useFriendAction } from './controls';
import { ProfileAchievements } from './achievement-feed';
import { useFriendProfile } from './account';
import { Icon } from '../icon';

type Refresh = () => Promise<unknown>;

export function AddFriend({ me, close, refresh, initialTarget }: {
  me: FriendPerson; close: () => void; refresh: Refresh; initialTarget?: string;
}) {
  const [target, setTarget] = useState(initialTarget || '');
  const [match, setMatch] = useState<{ person: FriendPerson; alreadyFriends: boolean }>();
  const [sent, setSent] = useState('');
  const viaEmail = target.includes('@');
  const { busy, error, run } = useFriendAction();
  return <Block title="关注好友" close={close}>
    <div className="flex items-center gap-2 text-sm text-muted">
      我的 ID <code className="select-all text-content">{me.publicId}</code><CopyText value={me.publicId} label="复制 ID" />
    </div>
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        if (!viaEmail && !match) { setMatch(await friendsCall('friend-lookup', { target })); return; }
        const result = await friendsCall('friend-request', { target });
        await refresh();
        setSent(viaEmail ? '若该邮箱已绑定账号，关注关系会显示在列表中。' : result.state === 'mutual' ? '已互关' : '已关注');
      });
    }}>
      <label className={labelClass}>好友 ID 或邮箱<input className={inputClass} placeholder="输入好友 ID 或邮箱" value={target} required maxLength={254}
        disabled={busy} onChange={event => { setTarget(event.target.value); setMatch(undefined); setSent(''); }} /></label>
      <button className="btn-primary" disabled={busy || !!sent || !!match?.alreadyFriends}>{match?.alreadyFriends ? '已关注' : viaEmail || match ? '关注' : '查找好友'}</button>
    </form>
    {match && <PersonLabel person={match.person} showId />}
    {sent && <p role="status" className="text-sm text-muted">{sent}</p>}
    <Problem text={error} />
  </Block>;
}

function ProfileCard({ card, viewer, self, relation, refresh, close, onFeed }: {
  card: SocialCard; viewer: string; self: boolean; relation?: Friend; refresh: Refresh; close: () => void; onFeed: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [alias, setAlias] = useState(relation?.alias || '');
  const [confirm, setConfirm] = useState<'friend-block' | 'friend-remove'>();
  const { busy, error, run } = useFriendAction();
  const { person, bio, watching } = self ? card : relation || card;
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} aria-label="用户简介" className="social-dialog" onKeyDown={e => e.stopPropagation()}
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="grid justify-items-center gap-3 p-6">
      <button type="button" className="absolute right-4 top-4" aria-label="关闭简介" onClick={close}><Icon name="close" className="h-5 w-5" /></button>
      <Avatar person={person} size="h-16 w-16" />
      <div className="max-w-full text-center"><h3 className="break-all text-lg font-semibold">{person.name}</h3><small className="select-all text-muted">{person.publicId}</small></div>
      {bio && <p className="break-all text-sm">{bio}</p>}
      {watching && <p className="break-all text-sm text-muted">正在观看 · {watching}</p>}
      <ProfileAchievements viewer={viewer} person={person} />
      {!self && <>
        <div className="flex flex-wrap justify-center gap-2">
          {relation?.following ? <>
            <button className="btn-primary" onClick={() => onFeed(person.id)}>查看动态</button>
            <button className="btn-ghost" onClick={() => setConfirm('friend-remove')}>取消关注</button>
          </> : <button className="btn-primary" disabled={busy} onClick={() => void run(async () => {
            await friendsCall('friend-request',{target:person.publicId}); await refresh();
          })}>{relation?.fan ? '回关' : '关注'}</button>}
          <button className="btn-ghost" onClick={() => setConfirm('friend-block')}>屏蔽</button>
        </div>
        {confirm && <div className="text-center text-sm">
          {relation?.mutual && <p>此操作会删除双方的私人推荐与留言。</p>}
          <button type="button" className="btn-ghost text-danger" disabled={busy} onClick={() => void run(async () => {
            await friendsCall(confirm, {friendId:person.id}); close(); await refresh();
          })}>{confirm === 'friend-block' ? '确认屏蔽' : '确认取消关注'}</button>
          <button className="btn-ghost" onClick={() => setConfirm(undefined)}>返回</button>
        </div>}
        {relation?.mutual && <div className="grid w-full gap-3 border-t border-line pt-4">
          <form className="flex gap-2" onSubmit={event => {
            event.preventDefault();
            void run(async () => { await friendsCall('friend-alias', {friendId:person.id,alias}); await refresh(); });
          }}>
            <input className="input min-w-0 flex-1" aria-label="备注名" placeholder="备注名，仅自己可见" value={alias} maxLength={32} onChange={e => setAlias(e.target.value)} />
            <button className="btn-ghost" disabled={busy}>保存备注</button>
          </form>
          <Check checked={relation.auto} disabled={busy} onChange={enabled => void run(async () => {
            await friendsCall('friend-auto',{friendId:person.id,enabled}); await refresh();
          })}>向对方分享今后看完的作品</Check>
        </div>}
        <Problem text={error} />
      </>}
    </div>
  </dialog>;
}

export type DirectoryView = 'directory' | 'fans' | 'square';
export function FriendDirectory({ me, home, view, refresh, close, onFeed }: {
  me: FriendPerson; home: FriendHome; view: DirectoryView; refresh: Refresh; close: () => void; onFeed: (id: string) => void;
}) {
  const profile = useFriendProfile(me.id, view === 'square');
  const square = useInfiniteQuery({
    queryKey:[...friendsKey,me.id,'square'], enabled:view==='square', initialPageParam:undefined as string | undefined,
    queryFn:({pageParam}) => friendsCall('friend-square',{after:pageParam}), getNextPageParam:page=>page.next ?? undefined,
    retry:false,refetchInterval:30000,
  });
  const [selected,setSelected] = useState<string>();
  const { busy, error, run } = useFriendAction();
  const relations = new Map(home.friends.map(row => [row.person.id,row]));
  const rows: SocialCard[] = view==='square' ? square.isError ? [] : square.data?.pages.flatMap(page=>page.items).filter(row => row.person.id !== me.id) || []
    : home.friends.filter(row => row.fan === (view==='fans'));
  if (view === 'square' && square.isSuccess && profile.data?.account.id === me.id && profile.data.discover) {
    rows.unshift({ person: profile.data.account, bio: profile.data.bio });
  }
  const card = rows.find(row => row.person.id===selected);
  const content = <>
    {view==='square' && square.isError ? <Problem text="广场加载失败" retry={() => void square.refetch()} />
      : !rows.length && <p className="py-6 text-center text-sm text-muted">{view==='square' ? square.isPending || profile.isPending ? '正在加载…' : '暂时没有其他用户' : view==='fans' ? '还没有粉丝' : '去广场看看，关注感兴趣的影友'}</p>}
    <div className="social-grid">{rows.map(({person,bio,watching})=>{
      if (person.id === me.id) return <button type="button" className="social-tile text-left" key={person.id}
        aria-label="查看我的公开简介" aria-haspopup="dialog" onClick={() => setSelected(person.id)}>
        <PersonLabel person={person} showId />
        <span className="social-link">我</span>
        {bio && <span className="col-span-2 truncate text-sm text-muted">{bio}</span>}
      </button>;
      const relation=relations.get(person.id);
      return <div className="social-tile" key={person.id}>
        <button className="min-w-0 text-left" onClick={()=>setSelected(person.id)} aria-label={'查看简介 '+person.publicId}>
          <PersonLabel person={person} alias={relation?.alias} showId />
        </button>
        {relation?.following ? <button className="social-link" onClick={()=>onFeed(person.id)} title="查看动态">{relation.mutual?'互关':'已关注'}</button>
          : <button className="social-link is-new" disabled={busy} onClick={()=> void run(async()=>{
            await friendsCall('friend-request',{target:person.publicId}); await refresh();
          })}>{relation?.fan?'回关':'关注'}</button>}
        {(bio || watching) && <p className="col-span-2 truncate text-sm text-muted">{watching?'正在观看 · '+watching:bio}</p>}
      </div>;
    })}</div>
    {view==='square' && square.hasNextPage && <button type="button" className="btn-ghost" disabled={square.isFetching} onClick={()=>void square.fetchNextPage()}>查看更多</button>}
    {view==='directory' && !!home.blocks.length && <details><summary className="cursor-pointer text-sm text-muted">已屏蔽</summary>
      {home.blocks.map(person => <div key={person.id} className="flex items-center justify-between gap-2 py-2">
        <PersonLabel person={person} /><button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(async () => {
          await friendsCall('friend-unblock', { friendId: person.id }); await refresh();
        })}>解除屏蔽</button>
      </div>)}
    </details>}
    {card && <ProfileCard card={card} viewer={me.id} self={card.person.id === me.id} relation={relations.get(card.person.id)} close={()=>setSelected(undefined)} refresh={refresh} onFeed={onFeed} />}
    <Problem text={error} />
  </>;
  if (view === 'square') return <section aria-label="广场" className="friend-square grid gap-3">
    <h3 className="text-base font-semibold text-content">广场</h3>
    {profile.isError && <Problem text="个人资料暂时无法刷新，正在重试…" retry={() => void profile.refetch()} />}
    {content}
  </section>;
  return <Block title={view === 'fans' ? '粉丝列表' : '关注列表'} close={close}>{content}</Block>;
}
