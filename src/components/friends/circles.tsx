'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { friendsCall, friendsKey, type Circle, type CircleInvitation, type CirclePreference, type CircleRole, type Friend, type FriendPerson } from '@/lib/friends';
import { useToast } from '../toast';
import { AvatarInput, Block, Check, CopyText, inputClass, labelClass, PersonLabel, Problem, sectionClass, Stamp, useFriendAction } from './controls';

const roleName: Record<CircleRole, string> = { owner: '圈主', admin: '管理员', member: '成员' };
const preferences: { key: CirclePreference; label: string }[] = [
  { key: 'share', label: '新推荐提醒' },
  { key: 'reply', label: '回复我的留言' },
  { key: 'all', label: '全部留言提醒' },
  { key: 'muted', label: '消息免打扰' },
  { key: 'finished', label: '分享今后看完的作品' },
  { key: 'tracking', label: '推荐追更作品时在圈内标记追更' },
];

export function CircleForm({ circle, close, onSaved }: { circle?: Circle; close: () => void; onSaved: (id: string) => Promise<void> }) {
  const [name, setName] = useState(circle?.name || '');
  const [about, setAbout] = useState(circle?.about || '');
  const [approval, setApproval] = useState(circle?.approval ?? true);
  const [memberInvite, setMemberInvite] = useState(circle?.memberInvite ?? false);
  const [avatar, setAvatar] = useState<string | null>();
  const { busy, error, run } = useFriendAction();
  return <Block title={circle ? '编辑圈子资料' : '创建圈子'} close={close}>
    <form className="grid max-w-lg gap-3" onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        const settings = { name, about, approval, memberInvite, ...(avatar !== undefined && { avatar }) };
        if (circle) { await friendsCall('circle-update', { circleId: circle.id, ...settings }); await onSaved(circle.id); }
        else { const { id } = await friendsCall('circle-create', settings); await onSaved(id); }
      });
    }}>
      <AvatarInput circle person={{ publicId: circle?.publicId || 'CIRCLE', avatar: avatar === undefined ? circle?.avatar : avatar }} onChange={setAvatar} />
      <label className={labelClass}>圈子名称<input className={inputClass} required maxLength={40} value={name} onChange={event => setName(event.target.value)} /></label>
      <label className={labelClass}>简介（选填）<textarea className={inputClass} rows={2} maxLength={200} value={about} onChange={event => setAbout(event.target.value)} /></label>
      {(!circle || circle.role === 'owner') && <>
        <Check checked={approval} onChange={setApproval}>加入时需要审批</Check>
        {circle && <Check checked={memberInvite} onChange={setMemberInvite}>允许普通成员邀请好友</Check>}
      </>}
      <Problem text={error} />
      <button className="btn-primary justify-self-start" disabled={busy}>{circle ? '保存' : '创建'}</button>
    </form>
  </Block>;
}

export function JoinCircle({ close, onJoined }: { close: () => void; onJoined: (id: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<{ name: string; publicId: string; approval: boolean }>();
  const [pending, setPending] = useState(false);
  const { busy, error, run } = useFriendAction();
  return <Block title="加入圈子" close={close}>
    <form className="grid max-w-lg gap-3" onSubmit={event => {
      event.preventDefault();
      void run(async () => {
        if (!preview) { setPreview(await friendsCall('circle-preview', { code })); return; }
        const joined = await friendsCall('circle-join', { code });
        if (joined.state === 'pending') setPending(true);
        else await onJoined(joined.id);
      });
    }}>
      <label className={labelClass}>圈子邀请码<input className={inputClass} required maxLength={32} value={code} onChange={event => { setCode(event.target.value); setPreview(undefined); setPending(false); }} /></label>
      {preview && <p className="text-sm">{preview.name} <span className="text-muted">· {preview.publicId}</span></p>}
      {pending && <p role="status" className="text-sm text-muted">已申请加入，等待圈内审批。</p>}
      <Problem text={error} />
      <button className="btn-primary justify-self-start" disabled={busy || pending}>{!preview ? '查看圈子' : preview.approval ? '申请加入' : '加入圈子'}</button>
    </form>
  </Block>;
}

export function CircleInvitations({ invitations, onJoined, refresh, setup, onSetup }: {
  invitations: CircleInvitation[]; onJoined: (id: string) => Promise<void>; refresh: () => Promise<unknown>; setup: boolean; onSetup: () => void;
}) {
  const { toast } = useToast();
  const { busy, error, run } = useFriendAction();
  if (!invitations.length) return null;
  return <section className={sectionClass} aria-label="圈子邀请">
    <h3 className="text-sm font-semibold">圈子邀请</h3>
    <ul className="divide-y divide-line">{invitations.map(invitation => <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="grid gap-1"><PersonLabel person={invitation} circle /><p className="text-xs text-muted">{invitation.inviter} 邀请你加入</p></div>
      <div className="flex gap-2">{[false, true].map(accept => <button key={String(accept)} type="button" className={accept ? 'btn-primary' : 'btn-ghost'} disabled={busy} onClick={() => {
        if (!setup) { onSetup(); return; }
        void run(async () => {
          const result = await friendsCall('circle-offer-respond', { circleId: invitation.id, accept });
          if (result.state === 'joined' && result.id) await onJoined(result.id);
          else { if (result.state === 'pending') toast('已申请加入', 'success'); await refresh(); }
        });
      }}>{accept ? '接受' : '忽略'}</button>)}</div>
    </li>)}</ul>
    <Problem text={error} />
  </section>;
}

export function CircleManager({ me, circle, friends, close, refresh, onLeft, onEdit, addMember }: {
  me: FriendPerson; circle: Circle; friends: Friend[]; close: () => void; refresh: () => Promise<unknown>;
  onLeft: () => void; onEdit: () => void; addMember: (publicId: string) => void;
}) {
  const [select, setSelect] = useState<'members' | 'settings'>('members');
  const [invitation, setInvitation] = useState<{ code: string; expires: number }>();
  const [friendId, setFriendId] = useState('');
  const [confirm, setConfirm] = useState<{ text: string; execute: () => Promise<unknown> }>();
  const { busy, error, run } = useFriendAction();
  const { toast } = useToast();
  const circleId = circle.id;
  const query = useQuery({ queryKey: [...friendsKey, me.id, 'circle', circleId], queryFn: () => friendsCall('circle-info', { circleId }), retry: false, refetchInterval: 8000 });
  const admin = circle.role !== 'member';
  const owner = circle.role === 'owner';
  const update = (operation: () => Promise<unknown>) => void run(async () => { await operation(); await refresh(); });
  const info = query.data;
  const availableFriends = friends.filter(friend => !info?.members.some(row => row.person.id === friend.person.id));
  return <Block title={circle.name} close={close}>
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
      <span>{circle.count} 位圈友</span><span>·</span><span>{roleName[circle.role]}</span><code>{circle.publicId}</code>
      {admin && <button type="button" className="btn-ghost ml-auto" onClick={onEdit}>编辑资料</button>}
    </div>
    {circle.about && <p className="whitespace-pre-wrap break-words text-sm">{circle.about}</p>}
    <div className="following-tabs" role="group" aria-label="圈子管理">
      <button type="button" aria-pressed={select === 'members'} onClick={() => setSelect('members')}>成员{circle.pending ? ` (${circle.pending})` : ''}</button>
      <button type="button" aria-pressed={select === 'settings'} onClick={() => setSelect('settings')}>偏好</button>
    </div>
    {query.isPending ? <p role="status" className="text-sm text-muted">正在读取圈子资料…</p> : query.isError ? <Problem text="暂时无法读取圈子资料" retry={() => void query.refetch()} /> : select === 'members' ? <>
      {(admin || circle.memberInvite) && <div className="grid gap-2 rounded-lg border border-line p-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(async () => setInvitation(await friendsCall('circle-invite', { circleId })))}>生成邀请码</button>
          {invitation && <>
            <code aria-label="圈子邀请码" className="select-all break-all">{invitation.code}</code>
            <CopyText value={invitation.code} label="复制邀请码" /><Stamp at={invitation.expires} />
          </>}
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(async () => {
            await friendsCall('circle-revoke-invite', { circleId }); setInvitation(undefined); toast('已撤销邀请码', 'success');
          })}>撤销邀请码</button>
        </div>
        {availableFriends.length > 0 && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          void run(async () => { await friendsCall('circle-invite-friend', { circleId, friendId }); setFriendId(''); toast('已发出邀请', 'success'); });
        }}>
          <label className={labelClass}>邀请好友<select className={inputClass} value={friendId} required onChange={event => setFriendId(event.target.value)}>
            <option value="">选择好友</option>{availableFriends.map(friend => <option key={friend.person.id} value={friend.person.id}>{friend.alias || friend.person.name}</option>)}
          </select></label>
          <button className="btn-primary" disabled={!friendId || busy}>邀请</button>
        </form>}
      </div>}
      {!!info?.pending.length && <section className="grid gap-2" aria-label="入圈申请">
        <h4 className="text-sm font-semibold">入圈申请</h4>
        <ul className="divide-y divide-line">{info.pending.map(({ person }) => <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <PersonLabel person={person} showId /><div className="flex gap-2">{[false, true].map(accept => <button key={String(accept)} type="button" className={accept ? 'btn-primary' : 'btn-ghost'} disabled={busy} onClick={() => update(() => friendsCall('circle-review', { circleId, accountId: person.id, accept }))}>{accept ? '同意' : '拒绝'}</button>)}</div>
        </li>)}</ul>
      </section>}
      <ul className="max-h-64 divide-y divide-line overflow-auto">{info?.members.map(({ person, role }) => <li key={person.id} className="flex flex-wrap items-center gap-2 py-2">
        <PersonLabel person={person} showId /><span className="mr-auto text-xs text-muted">{roleName[role]}</span>
        {person.id !== me.id && <>
          {!friends.some(friend => friend.person.id === person.id) && <button type="button" className="btn-ghost" onClick={() => addMember(person.publicId)}>关注好友</button>}
          {owner && <button type="button" className="btn-ghost" disabled={busy} onClick={() => update(() => friendsCall('circle-role', { circleId, accountId: person.id, admin: role !== 'admin' }))}>{role === 'admin' ? '撤销管理员' : '设为管理员'}</button>}
          {owner && <button type="button" className="btn-ghost" onClick={() => setConfirm({ text: `将圈主转让给 ${person.name}？`, execute: () => friendsCall('circle-transfer', { circleId, accountId: person.id }) })}>转让</button>}
          {(owner || admin && role === 'member') && <button type="button" className="btn-ghost text-danger" onClick={() => setConfirm({ text: `将 ${person.name} 移出圈子？`, execute: () => friendsCall('circle-remove', { circleId, accountId: person.id }) })}>移出</button>}
        </>}
      </li>)}</ul>
    </> : <>
      <div className="grid gap-2 sm:grid-cols-2">{info && preferences.map(option => <Check key={option.key} checked={info.preferences[option.key]} disabled={busy}
        onChange={enabled => update(() => friendsCall('circle-preference', { circleId, preference: option.key, enabled }))}>{option.label}</Check>)}</div>
      <button type="button" className="btn-ghost justify-self-start text-danger" onClick={() => setConfirm({
        text: owner ? '解散后，圈内作品推荐和留言会被删除。' : '退出后无法查看圈内内容，已经发表的推荐和留言会保留。',
        execute: async () => { await friendsCall(owner ? 'circle-delete' : 'circle-leave', { circleId }); onLeft(); },
      })}>{owner ? '解散圈子' : '退出圈子'}</button>
    </>}
    {confirm && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/50 p-3 text-sm">
      <span>{confirm.text}</span>
      <button type="button" className="btn-ghost text-danger" disabled={busy} onClick={() => update(async () => { await confirm.execute(); setConfirm(undefined); })}>确认</button>
      <button type="button" className="btn-ghost" onClick={() => setConfirm(undefined)}>取消</button>
    </div>}
    <Problem text={error} />
  </Block>;
}
