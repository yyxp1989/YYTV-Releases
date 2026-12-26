'use client';

import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { canUseFriends, friendsCall, friendsKey, friendsStatusKey, type FriendDraft, type FriendHome, type FriendPerson, type FriendStatus,
  type FriendWork,
} from '@/lib/friends';
import { Icon } from './icon';
import { Avatar, PersonLabel, Problem } from './friends/controls';
import { FriendWelcome, FriendProfile, FriendSetup } from './friends/account';
import { AddFriend, FriendDirectory } from './friends/directory';
import { activityRows, useActivity } from './friends/activity';
import { FriendSummary } from './friends/achievement-feed';
import { FriendFeed } from './friends/feed';


export function useFriendsStatus(confirming = false) {
  return useQuery({
    queryKey: friendsStatusKey, queryFn: () => friendsCall('status', {}), enabled: canUseFriends(),
    networkMode: 'always',
    refetchInterval: query => query.state.status === 'error' ? 5000 :
      query.state.data?.account ? (confirming ? 3000 : 12_000) : false,
    staleTime: 3000, retry: false,
  });
}

export { FriendShareButton } from './friends/share-button';

type ActionPane = 'square' | 'fans' | 'directory' | 'profile' | 'add';
type Panel =
  | { kind: ActionPane }
  | { kind: 'setup'; email?: string | null };

function Workspace({ me, status, initialDraft, onOpen, onLogout, onCheck }: {
  me: FriendPerson; status: FriendStatus; initialDraft?: FriendDraft; onOpen: (work: FriendWork) => void;
  onLogout: () => Promise<void>; onCheck: () => Promise<FriendStatus | undefined>;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState(initialDraft);
  const [friendId, setFriendId] = useState<string>();
  const [panel, setPanel] = useState<Panel>();
  const connection = useFriendsStatus(panel?.kind === 'setup');
  const [suggestedFriend, setSuggestedFriend] = useState('');
  const home = useQuery({ queryKey: [...friendsKey, me.id, 'home'], queryFn: () => friendsCall('home', {}), refetchInterval: 12_000, retry: false });
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: friendsKey }), [client]);
  const friend = home.data?.friends.find(row => row.following && row.person.id === friendId);
  const [filter, setFilter] = useState<import('./friends/activity').ActivityFilter>(initialDraft ? 'sent' : 'all');
  const [mine, setMine] = useState(false);
  const showFinished = !friend || (friend.mutual && friend.sharesFinished === true);
  if (friendId && !friend && home.isSuccess) setFriendId(undefined);
  if (filter === 'finished' && friendId && (!friend || !showFinished) && home.isSuccess) {
    setFilter('all');
    setMine(false);
  }
  const unreadComments = status.unreadBy?.sent ?? 0;
  const streams = useActivity(me.id, true, mine);
  const model = home.data && activityRows(streams, home.data, me.id);
  const activePanel = panel?.kind;
  const close = () => setPanel(undefined);
  const show = (kind: ActionPane, target = '') => {
    if (kind === 'add') setSuggestedFriend(target);
    setPanel({ kind });
  };
  const select = (person?: string) => {
    setDraft(undefined); setMine(false); setFriendId(person); setFilter('all'); close();
  };
  const onRemoved = async (id: string) => {
    const key = [...friendsKey, me.id, 'home'];
    await client.cancelQueries({ queryKey: key, exact: true });
    client.setQueryData<FriendHome>(key, old => old && ({ ...old, friends: old.friends.flatMap(row => {
      if (row.person.id !== id) return [row];
      return row.mutual ? [{ ...row, following: false, mutual: false, fan: true, directScope: null, auto: false, sharesFinished: false, watching: null }] : [];
    }) }));
    setFriendId(current => current === id ? undefined : current);
    await refresh();
  };
  const contacts = home.data?.friends ?? [];
  const canvas = !activePanel;
  return <div className="friends-workspace">
    <aside className="friend-rail" aria-label="观影搭子">
      <div className="friend-contacts">
        <button className="friend-row" type="button" aria-pressed={canvas && !friend && filter !== 'sent'} onClick={() => select()}>
          <Icon name="grid" className="mx-1.5 h-5 w-5" />动态
        </button>
        <button className="friend-row" type="button" aria-pressed={canvas && filter === 'sent'}
          onClick={() => { select(); setFilter('sent'); }}>
          <Icon name="share" className="mx-1.5 h-5 w-5" />我的分享
          {unreadComments > 0 && <span className="friend-unread-count" aria-label={`${unreadComments} 条未读留言`}>{unreadComments}</span>}
        </button>
        <button className="friend-row" type="button" aria-pressed={activePanel==='square'} onClick={()=>show('square')}>
          <svg className="mx-1.5 h-5 w-5" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6" fill="none" aria-hidden><circle cx="12" cy="12" r="9"/><path d="M16 8l-2.6 5.4L8 16l2.6-5.4Z"/></svg>广场
        </button>
        {(['directory','fans'] as const).map(section => {
          const fans = section === 'fans';
          const people = contacts.filter(item => item.fan === fans);
          const title = fans ? '粉丝列表' : '关注列表';
          return <div key={section}>
            <div className="friend-section">
              <button type="button" aria-label={title} aria-pressed={activePanel===section} onClick={()=>show(section)}>{title} {people.length || ''}<Icon name="chevronRight" className="h-3 w-3" /></button>
              {!fans && <button type="button" title="关注好友" aria-label="关注好友" onClick={() => show('add')}><Icon name="plus" className="h-4 w-4" /></button>}
            </div>
            {people.slice(0,8).map(({person,alias,mutual,following}) => <button type="button" className="friend-row" key={person.id}
              aria-pressed={canvas && friend?.person.id === person.id} onClick={()=>following ? select(person.id) : show('fans')}>
              <PersonLabel person={person} alias={alias} showId />
              {mutual && <span className="social-mutual">互关</span>}{model?.unread.has(person.id) && <i aria-label="有未读留言" />}
            </button>)}
            {people.length>8 && <button type="button" className="friend-row" onClick={()=>show(section)}>查看全部</button>}
          </div>;
        })}
      </div>
      <button className="friend-row friend-self" type="button" aria-label="个人资料" title="个人资料" aria-pressed={activePanel === 'profile'}
        onClick={() => activePanel === 'profile' ? close() : show('profile')}>
        <Avatar person={me} size="w-9 h-9" /><span className="min-w-0"><strong className="block truncate">{me.name}</strong><small>{me.publicId}</small></span>
        <Icon name="more" className="ml-auto h-5 w-5" />
      </button>
    </aside>
    <div className="friend-main">
    {connection.isError && <div className="px-4 py-2">
      <Problem text="好友服务连接中断，正在自动重连…" retry={() => void connection.refetch()} />
    </div>}
    {activePanel && <div className="friend-pane" key={activePanel}>
    {(activePanel==='directory' || activePanel==='fans' || activePanel==='square') && (home.data
      ? <FriendDirectory view={activePanel} me={me} home={home.data} refresh={refresh} onFeed={select} />
      : <Problem text={home.isError?'暂时无法读取列表':'正在加载…'} retry={()=>void home.refetch()} />)}
    {activePanel === 'profile' && <FriendProfile me={me} refresh={refresh} onSetup={email => setPanel({ kind: 'setup', email })} onLogout={onLogout} />}
    {panel?.kind === 'setup' && <FriendSetup close={() => show('profile')} onCheck={onCheck} existingEmail={panel.email} />}
    {activePanel === 'add' && <AddFriend me={me} refresh={refresh} initialTarget={suggestedFriend} />}
    </div>}
    <div className="friend-stage" hidden={!!activePanel}>
        {home.isPending ? <p role="status">正在读取好友信息…</p>
        : home.isError ? <Problem text="暂时无法读取好友信息" retry={() => void home.refetch()} />
        : home.data && model && <>
          {friend && canvas && <FriendSummary key={`summary-${friend.person.id}`} viewer={me.id} friend={friend} onRemoved={onRemoved} />}
          <FriendFeed key={filter === 'sent' ? 'posts' : friend?.person.id || 'all'} me={me} scope={friend?.person.id} model={model} streams={streams} mine={mine} setMine={setMine}
                initialDraft={draft} contacts={friend ? [friend] : contacts}
                view={filter} showFinished={showFinished} change={setFilter} status={status} visible={canvas} refresh={refresh} onOpen={onOpen} />
        </>}
    </div>
    </div>
  </div>;
}

export function FriendsPanel({ initialDraft, onOpen, onLater }: { onLater: () => void; initialDraft?: FriendDraft; onOpen: (work: FriendWork) => void }) {
  const status = useFriendsStatus();
  const client = useQueryClient();
  const data = status.data;
  const previousId = data?.account?.id;
  const onLogin = async (account: FriendPerson) => {
    await client.cancelQueries({ queryKey: friendsKey });
    if (previousId && previousId !== account.id) client.removeQueries({ queryKey: [...friendsKey, previousId] });
    client.setQueryData<FriendStatus>(friendsStatusKey, { configured: true, account, setup: true, unread: 0 });
    await status.refetch();
  };
  if (status.isPending) return <p role="status" className="py-6 text-sm text-muted">正在连接好友服务…</p>;
  if (status.isError && !data?.account) return <Problem text="无法连接好友服务，正在自动重连…" retry={() => void status.refetch()} />;
  if (!data?.configured) return <p className="py-6 text-sm text-muted">好友服务尚未配置。</p>;
  if (!data.account || !data.setup) return <FriendWelcome expired={data.expired} onLogin={onLogin} onLater={onLater} />;
  return <Workspace key={data.account.id} me={data.account} status={data} initialDraft={initialDraft} onOpen={onOpen}
    onCheck={async () => {
      const checked = await status.refetch({ throwOnError: true });
      if (checked.data?.account?.id !== previousId) throw new Error('登录账号已变化，请重新确认');
      return checked.data;
    }} onLogout={async () => {
      await friendsCall('logout', {});
      await client.cancelQueries({ queryKey: friendsKey });
      client.removeQueries({ queryKey: [...friendsKey, data.account?.id] });
      client.setQueryData<FriendStatus>(friendsStatusKey, { configured: true, account: null, unread: 0, signedOut: true });
    }} />;
}
