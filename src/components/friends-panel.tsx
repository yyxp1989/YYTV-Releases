'use client';

import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { requestShowFollowing } from '@/lib/following-events';
import { canUseFriends, friendsCall, friendsKey, friendsStatusKey, type FriendDraft, type FriendPerson, type FriendStatus,
  type FriendWork,
} from '@/lib/friends';
import { Icon } from './icon';
import { Avatar, Block, Problem, useFriendAction } from './friends/controls';
import { FriendAchievementFeed } from './friends/achievement-feed';
import { FriendLogin, FriendProfile, FriendSetup } from './friends/account';
import { CircleForm, CircleInvitations, CircleManager, JoinCircle } from './friends/circles';
import { AddFriend, FriendDirectory } from './friends/directory';
import { activityRows, useActivity } from './friends/activity';
import { CircleRank, FriendComposer, FriendFeed } from './friends/feed';
import { useToast } from './toast';

export function useFriendsStatus(confirming = false) {
  return useQuery({
    queryKey: friendsStatusKey, queryFn: () => friendsCall('status', {}), enabled: canUseFriends(),
    refetchInterval: query => query.state.data?.account ? (confirming ? 3000 : 12_000) : false,
    staleTime: 3000, retry: false,
  });
}

export function FriendShareButton({ draft, compact = false, className = 'btn-ghost', beforeOpen }: {
  draft?: FriendDraft; compact?: boolean; className?: string; beforeOpen?: () => void;
}) {
  if (!draft || !canUseFriends()) return null;
  return <button type="button" className={className} aria-label={`推荐《${draft.work.title}》`} aria-haspopup="dialog"
    title="推荐影片" onClick={() => { beforeOpen?.(); requestShowFollowing({ category: 'friends', draft }); }}>
    <Icon name="share" className="h-4 w-4 shrink-0" />{!compact && '推荐'}
  </button>;
}

type ActionPane = 'square' | 'fans' | 'directory' | 'groups' | 'profile' | 'login' | 'add' | 'create' | 'join' | 'manage' | 'edit';
type Panel =
  | { kind: ActionPane }
  | { kind: 'setup'; next?: ActionPane; email?: string | null; change?: boolean };

function Workspace({ me, status, initialDraft, onOpen, onLogin, onLogout, onCheck }: {
  me: FriendPerson; status: FriendStatus; initialDraft?: FriendDraft; onOpen: (work: FriendWork) => void;
  onLogin: (account: FriendPerson) => Promise<void>; onLogout: () => Promise<void>; onCheck: () => Promise<FriendStatus | undefined>;
}) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState(initialDraft);
  const [friendId, setFriendId] = useState<string>();
  const [panel, setPanel] = useState<Panel>();
  useFriendsStatus(panel?.kind === 'setup' && (!status.setup || panel.change));
  const [circleId, setCircleId] = useState<string>();
  const [ranking, setRanking] = useState(false);
  const [suggestedFriend, setSuggestedFriend] = useState('');
  const home = useQuery({ queryKey: [...friendsKey, me.id, 'home'], queryFn: () => friendsCall('home', {}), refetchInterval: 12_000, retry: false });
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: friendsKey }), [client]);
  const setup = status.setup === true;
  const circle = home.data?.circles.find(row => row.id === circleId);
  const friend = home.data?.friends.find(row => row.person.id === friendId);
  const [filter, setFilter] = useState<'all' | 'received' | 'sent' | 'finished'>('all');
  const [mine, setMine] = useState(false);
  const streams = useActivity(me.id, setup && !draft, circle?.id, mine);
  const model = home.data && activityRows(streams, home.data, me.id);
  const requested = panel?.kind === 'setup' && !panel.change && setup ? panel.next : panel?.kind;
  const activePanel = !circle && (requested === 'manage' || requested === 'edit') ? undefined : requested;
  const close = () => setPanel(undefined);
  const show = (kind: ActionPane, target = '') => {
    if (kind === 'add') setSuggestedFriend(target);
    if (['add','square','directory','fans','create','join'].includes(kind) && !setup) setPanel({ kind: 'setup', next: kind });
    else setPanel({ kind });
  };
  const select = (person?: string, group?: string) => {
    setMine(false); setRanking(false); setFriendId(person); setCircleId(group); setFilter('all'); close();
  };
  const joined = async (id: string) => {
    await refresh();
    select(undefined, id);
  };
  const contacts = home.data?.friends ?? [];
  const invitations = home.data?.circleInvitations || [];
  const canvas = !draft && !activePanel;
  return <div className="friends-workspace" data-composing={!!draft}>
    {!draft && <aside className="friend-rail" aria-label="好友和观影圈">
      <div className="friend-contacts">
        <button className="friend-row" type="button" aria-pressed={canvas && !circle && !friend} onClick={() => select()}>
          <Icon name="grid" className="mx-1.5 h-5 w-5" />全部动态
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
        <div className="friend-section">
          <button type="button" aria-label="观影圈" title="圈子邀请与管理" onClick={() => show('groups')}>观影圈
            {!!invitations.length && <em>{invitations.length}</em>}<Icon name="chevronRight" className="h-3 w-3" /></button>
          <button type="button" title="创建或加入观影圈" aria-label="创建或加入观影圈" onClick={() => show('groups')}><Icon name="plus" className="h-4 w-4" /></button>
        </div>
        {home.data?.circles.map(group => <button type="button" className="friend-row" key={group.id}
          aria-pressed={canvas && group.id === circle?.id} onClick={() => select(undefined, group.id)}>
          <Avatar person={group} circle /><span className="truncate">{group.name}</span>{model?.unread.has(group.id) && <i aria-label="有未读留言" />}{group.pending > 0 && <em title="待审批">{group.pending}</em>}
        </button>)}
      </div>
      <button className="friend-row friend-self" type="button" aria-label="个人资料" title="个人资料" aria-pressed={activePanel === 'profile'}
        onClick={() => activePanel === 'profile' ? close() : show('profile')}>
        <Avatar person={me} size="w-9 h-9" /><span className="min-w-0"><strong className="block truncate">{me.name}</strong><small>{me.publicId}</small></span>
        <Icon name="more" className="ml-auto h-5 w-5" />
      </button>
    </aside>}
    <div className="friend-main">
    {activePanel && <div className="friend-pane" key={activePanel}>
    {(activePanel==='directory' || activePanel==='fans' || activePanel==='square') && (home.data
      ? <FriendDirectory view={activePanel} me={me} home={home.data} refresh={refresh} close={close} onFeed={select} />
      : <Problem text={home.isError?'暂时无法读取列表':'正在加载…'} retry={()=>void home.refetch()} />)}
    {activePanel === 'groups' && <Block title="观影圈" close={close}>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" onClick={() => show('create')}>创建圈子</button>
        <button type="button" className="btn-ghost" onClick={() => show('join')}>加入圈子</button>
      </div>
      <CircleInvitations invitations={invitations} onJoined={joined} refresh={refresh} setup={setup} onSetup={() => setPanel({kind:'setup'})} />
      {home.data?.circles.map(group => <button type="button" className="friend-row" key={group.id} onClick={() => select(undefined, group.id)}>
        <Avatar person={group} circle />{group.name}<small>{group.count} 人</small>
      </button>)}
    </Block>}
    {activePanel === 'profile' && <FriendProfile me={me} setup={setup} close={close} refresh={refresh} onSetup={email => setPanel({ kind: 'setup', change: setup, email, next: 'profile' })}
      onLogin={() => show('login')} onLogout={onLogout} />}
    {activePanel === 'login' && <FriendLogin close={close} onLogin={async account => { close(); await onLogin(account); }} />}
    {activePanel === 'setup' && <FriendSetup close={close} onLogin={() => show('login')} onCheck={onCheck}
      changing={panel?.kind === 'setup' && panel.change} existingEmail={panel?.kind === 'setup' ? panel.email : undefined} />}
    {activePanel === 'add' && <AddFriend me={me} close={close} refresh={refresh} initialTarget={suggestedFriend} />}
    {activePanel === 'create' && <CircleForm close={close} onSaved={joined} />}
    {activePanel === 'join' && <JoinCircle close={close} onJoined={joined} />}
    {activePanel === 'manage' && circle && <CircleManager key={circle.id} me={me} circle={circle} friends={contacts.filter(item=>item.mutual)}
      close={close} refresh={refresh} onLeft={() => { setCircleId(undefined); setRanking(false); close(); }}
      onEdit={() => show('edit')} addMember={publicId => show('add', publicId)} />}
    {activePanel === 'edit' && circle && <CircleForm circle={circle} close={() => show('manage')} onSaved={async () => { await refresh(); show('manage'); }} />}
    </div>}
    {draft && <div className="friend-pane" hidden={!!activePanel}>
      {home.isPending && <p role="status" className="mb-3 text-sm text-muted">正在读取好友和观影圈…</p>}
      {home.isError && <Problem text="暂时无法读取好友信息" retry={() => void home.refetch()} />}
      <FriendComposer me={me} draft={draft} home={home.data} ready={setup} onSetup={() => setPanel({ kind: 'setup' })}
      onAdd={() => show('add')} onCreate={() => show('create')} close={() => setDraft(undefined)} onSent={finished => {
        toast(finished ? '已共享看完状态' : '已发送推荐', 'success'); setDraft(undefined); select(); setMine(finished); setFilter(finished ? 'finished' : 'sent'); void refresh();
      }} /></div>}

    {!draft && <div className="friend-stage" hidden={!!activePanel}>
      {home.isPending ? <p role="status">正在读取好友信息…</p>
        : home.isError ? <Problem text="暂时无法读取好友信息" retry={() => void home.refetch()} />
        : !setup ? <div className="friend-welcome">
          <h3>与好友分享你喜欢的作品</h3>
          <p>关注好友或加入观影圈，推荐和留言会显示在这里。</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button type="button" className="btn-primary" onClick={() => setPanel({kind:'setup'})}>设置账号</button>
            <button type="button" className="btn-ghost" onClick={() => show('login')}>登录已有账号</button>
          </div>
        </div> : home.data && model && <>
          {canvas && !circle && !friend && filter === 'all' && <FriendAchievementFeed me={me} friends={home.data.friends} />}
          {circle && <div className="friend-context">
            <b className="truncate">{circle.name}</b><small>{circle.count} 人</small>
            <button type="button" aria-pressed={ranking} onClick={() => setRanking(!ranking)}>{ranking ? '返回圈内推荐' : '圈内榜单'}</button>
            <button type="button" onClick={() => show('manage')}>成员和设置</button>
          </div>}
          {circle && ranking ? <div className="friend-pane"><CircleRank key={circle.id} circle={circle} me={me} refresh={refresh} onOpen={onOpen} /></div>
            : <FriendFeed key={friend?.person.id || circle?.id || 'all'} me={me} scope={friend?.person.id || circle?.id} model={model} streams={streams} mine={mine} setMine={setMine} circle={circle}
                view={filter} change={setFilter} status={status} visible={canvas} refresh={refresh} onOpen={onOpen} />}
        </>}
    </div>}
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
  const onLogin = async (account: FriendPerson) => {
    await client.cancelQueries({ queryKey: friendsKey });
    if (previousId && previousId !== account.id) client.removeQueries({ queryKey: [...friendsKey, previousId] });
    client.setQueryData<FriendStatus>(friendsStatusKey, { configured: true, account, unread: 0 });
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
  if (status.isError && !data) return <Problem text="无法连接好友服务" retry={() => void status.refetch()} />;
  if (!data?.configured) return <p className="py-6 text-sm text-muted">好友服务尚未配置。</p>;
  if (!data.account) {
    return <div className="grid gap-3 py-4">{login ? <FriendLogin close={() => setLogin(false)} onLogin={onLogin} /> : <>
      {!data.signedOut && init.isFetching ? <p role="status" className="text-sm text-muted">正在创建本机身份…</p> :
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void run(async () => onLogin((await friendsCall('identity', {})).account))}>开始使用</button>
          <button type="button" className="btn-ghost" onClick={() => setLogin(true)}>登录已有账号</button>
        </div>}
      <Problem text={error || init.error?.message} />
    </>}</div>;
  }
  return <Workspace key={data.account.id} me={data.account} status={data} initialDraft={initialDraft} onOpen={onOpen}
    onLogin={onLogin} onCheck={async () => (await status.refetch()).data} onLogout={async () => {
      await friendsCall('logout', {});
      await client.cancelQueries({ queryKey: friendsKey });
      client.removeQueries({ queryKey: [...friendsKey, data.account?.id] });
      client.setQueryData<FriendStatus>(friendsStatusKey, { configured: true, account: null, unread: 0, signedOut: true });
    }} />;
}
