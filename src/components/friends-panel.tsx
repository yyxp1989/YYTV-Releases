'use client';

import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { canUseFriends, friendsCall, friendsKey, friendsStatusKey, type FriendDraft, type FriendPerson, type FriendStatus,
  type FriendWork,
} from '@/lib/friends';
import { Icon } from './icon';
import { Avatar, Problem, useFriendAction } from './friends/controls';
import { FriendLogin, FriendProfile, FriendSetup } from './friends/account';
import { AddFriend, FriendDirectory } from './friends/directory';
import { activityRows, useActivity } from './friends/activity';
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

type ActionPane = 'square' | 'fans' | 'directory' | 'profile' | 'login' | 'add';
type Panel =
  | { kind: ActionPane }
  | { kind: 'setup'; next?: ActionPane; email?: string | null; change?: boolean };

function Workspace({ me, status, initialDraft, onOpen, onLogin, onLogout, onCheck }: {
  me: FriendPerson; status: FriendStatus; initialDraft?: FriendDraft; onOpen: (work: FriendWork) => void;
  onLogin: (account: FriendPerson) => Promise<void>; onLogout: () => Promise<void>; onCheck: () => Promise<FriendStatus | undefined>;
}) {
  const client = useQueryClient();
  const [friendId, setFriendId] = useState<string>();
  const [panel, setPanel] = useState<Panel>();
  const connection = useFriendsStatus(panel?.kind === 'setup' && (!status.setup || panel.change));
  const [suggestedFriend, setSuggestedFriend] = useState('');
  const home = useQuery({ queryKey: [...friendsKey, me.id, 'home'], queryFn: () => friendsCall('home', {}), refetchInterval: 12_000, retry: false });
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: friendsKey }), [client]);
  const setup = status.setup === true;
  const friend = home.data?.friends.find(row => row.person.id === friendId);
  const [filter, setFilter] = useState<import('./friends/activity').ActivityFilter>(initialDraft ? 'sent' : 'all');
  const [mine, setMine] = useState(false);
  const streams = useActivity(me.id, setup, mine);
  const model = home.data && activityRows(streams, home.data, me.id);
  const activePanel = panel?.kind === 'setup' && !panel.change && setup ? panel.next : panel?.kind;
  const close = () => setPanel(undefined);
  const show = (kind: ActionPane, target = '') => {
    if (kind === 'add') setSuggestedFriend(target);
    if (['add','square','directory','fans'].includes(kind) && !setup) setPanel({ kind: 'setup', next: kind });
    else setPanel({ kind });
  };
  const select = (person?: string) => {
    setMine(false); setFriendId(person); setFilter('all'); close();
  };
  const contacts = home.data?.friends ?? [];
  const canvas = !activePanel;
  return <div className="friends-workspace">
    <aside className="friend-rail" aria-label="观影搭子">
      <div className="friend-contacts">
        <button className="friend-row" type="button" aria-pressed={canvas && !friend && filter !== 'sent'} onClick={() => select()}>
          <Icon name="grid" className="mx-1.5 h-5 w-5" />搭子动态
        </button>
        <button className="friend-row" type="button" aria-pressed={canvas && filter === 'sent'}
          onClick={() => { select(); setFilter('sent'); }}>
          <Icon name="share" className="mx-1.5 h-5 w-5" />我的分享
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
              <Avatar person={person} /><span className="min-w-0"><span className="block truncate">{alias || person.name}</span>
                {!alias && person.name==='momo' && <small className="block text-xs text-muted">{person.publicId}</small>}</span>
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
      ? <FriendDirectory view={activePanel} me={me} home={home.data} refresh={refresh} close={close} onFeed={select} />
      : <Problem text={home.isError?'暂时无法读取列表':'正在加载…'} retry={()=>void home.refetch()} />)}
    {activePanel === 'profile' && <FriendProfile me={me} setup={setup} close={close} refresh={refresh} onSetup={email => setPanel({ kind: 'setup', change: setup, email, next: 'profile' })}
      onLogin={() => show('login')} onLogout={onLogout} />}
    {activePanel === 'login' && <FriendLogin close={close} onLogin={async account => { close(); await onLogin(account); }} />}
    {activePanel === 'setup' && <FriendSetup close={close} onLogin={() => show('login')} onCheck={onCheck}
      changing={panel?.kind === 'setup' && panel.change} existingEmail={panel?.kind === 'setup' ? panel.email : undefined} />}
    {activePanel === 'add' && <AddFriend me={me} close={close} refresh={refresh} initialTarget={suggestedFriend} />}
    </div>}
    <div className="friend-stage" hidden={!!activePanel}>
        {home.isPending ? <p role="status">正在读取好友信息…</p>
        : home.isError ? <Problem text="暂时无法读取好友信息" retry={() => void home.refetch()} />
        : !setup ? <div className="friend-welcome">
          <h3>与好友分享你喜欢的作品</h3>
          <p>关注感兴趣的人，看看他们的分享和观影成就。</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button type="button" className="btn-primary" onClick={() => setPanel({kind:'setup'})}>设置账号</button>
            <button type="button" className="btn-ghost" onClick={() => show('login')}>登录已有账号</button>
          </div>
        </div> : home.data && model && <>
          <FriendFeed key={filter === 'sent' ? 'posts' : friend?.person.id || 'all'} me={me} scope={friend?.person.id} model={model} streams={streams} mine={mine} setMine={setMine}
                initialDraft={initialDraft} contacts={friend ? [friend] : contacts}
                view={filter} change={setFilter} status={status} visible={canvas} refresh={refresh} onOpen={onOpen} />
        </>}
    </div>
    </div>
  </div>;
}

export function FriendsPanel({ initialDraft, onOpen }: { initialDraft?: FriendDraft; onOpen: (work: FriendWork) => void }) {
  const status = useFriendsStatus();
  const client = useQueryClient();
  const [login, setLogin] = useState(false);
  const { busy, error, run } = useFriendAction();
  const data = status.data;
  const previousId = data?.account?.id;
  const onLogin = async (account: FriendPerson, verified = true) => {
    await client.cancelQueries({ queryKey: friendsKey });
    if (previousId && previousId !== account.id) client.removeQueries({ queryKey: [...friendsKey, previousId] });
    client.setQueryData<FriendStatus>(friendsStatusKey, { configured: true, account, setup: verified, unread: 0 });
    setLogin(false);
    await status.refetch();
  };
  const init = useQuery({
    queryKey: [...friendsKey, 'initialize'],
    queryFn: async () => {
      const result = await friendsCall('identity', {});
      await client.invalidateQueries({ queryKey: friendsStatusKey, exact: true });
      return result.account.id;
    },
    enabled: Boolean(data?.configured && !data.signedOut && !data.account && !login),
    retry: false,
  });
  if (status.isPending) return <p role="status" className="py-6 text-sm text-muted">正在连接好友服务…</p>;
  if (status.isError && !data?.account) return <Problem text="无法连接好友服务，正在自动重连…" retry={() => void status.refetch()} />;
  if (!data?.configured) return <p className="py-6 text-sm text-muted">好友服务尚未配置。</p>;
  if (!data.account) {
    return <div className="grid gap-3 py-4">{login ? <FriendLogin close={() => setLogin(false)} onLogin={onLogin} /> : <>
      {!data.signedOut && init.isFetching ? <p role="status" className="text-sm text-muted">正在创建临时身份…</p> :
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void run(async () => onLogin((await friendsCall('identity', {})).account, false))}>开始使用</button>
          <button type="button" className="btn-ghost" onClick={() => setLogin(true)}>登录已有账号</button>
        </div>}
      <Problem text={error || init.error?.message} />
    </>}</div>;
  }
  return <Workspace key={data.account.id} me={data.account} status={data} initialDraft={initialDraft} onOpen={onOpen}
    onLogin={onLogin} onCheck={async () => {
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
