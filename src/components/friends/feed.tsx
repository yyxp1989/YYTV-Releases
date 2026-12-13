'use client';

import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { friendKindLabels, friendRequestId, friendsCall, friendsKey, friendsStateLabels,
  type Circle, type FeedMode, type FriendDraft, type FriendFinished, type FriendHome, type FriendStatus,
  type FriendPerson, type FriendTarget, type FriendThread, type FriendWork, type ReactionKind, type Reactions,
} from '@/lib/friends';
import { actor, threadId, type Activity, type ActivityFilter, type activityRows } from './activity';
import { Icon } from '../icon';
import { SmartImage } from '../smart-image';
import { FollowButton } from '../follow-button';
import { Avatar, Block, cardClass, Check, inputClass, labelClass, Problem, Stamp, useFriendAction } from './controls';

type Refresh = () => Promise<unknown>;
type OpenWork = (work: FriendWork) => void;

export function Poster({ work, onOpen }: { work: FriendWork; onOpen?: OpenWork }) {
  const image = <><Icon name="play" className="h-5 w-5 text-faint" />{work.cover &&
    <SmartImage url={work.cover} mode="direct" alt="" className="absolute inset-0 h-full w-full object-cover" />}</>;
  const className = 'relative grid h-[5.25rem] w-14 shrink-0 place-items-center overflow-hidden rounded-md bg-chip';
  return onOpen ? <button type="button" className={className} aria-label={`查看《${work.title}》详情`} onClick={() => onOpen(work)}>{image}</button>
    : <div className={className}>{image}</div>;
}

export function FriendComposer({ me, draft, home, close, onSent, onAdd, onCreate, ready, onSetup }: {
  me: FriendPerson; draft: FriendDraft; home?: FriendHome; close: () => void; onSent: (finished: boolean) => void;
  onAdd: () => void; onCreate: () => void; ready: boolean; onSetup: () => void;
}) {
  const [selected, setSelected] = useState<FriendTarget[]>([]);
  const [message, setMessage] = useState('');
  const [spoiler, setSpoiler] = useState(false);
  const [includeFinished, setIncludeFinished] = useState(false);
  const [sentCount, setSentCount] = useState(0);
  const [finishedMode, setFinishedMode] = useState<boolean>();
  const request = useRef<string | undefined>(undefined);
  const { busy, error, run } = useFriendAction();
  const groups = [
    { kind: 'circle' as const, name: '我的圈子', people: home?.circles.map(person => ({ person })) || [] },
    { kind: 'friend' as const, name: '互关好友', people: home?.friends.filter(row=>row.mutual) || [] },
  ];
  const delivered = (finish: boolean) => {
    if (!ready) { onSetup(); return; }
    void run(async () => {
      setFinishedMode(finish);
      const payload = { ...draft, targets: selected, requestId: request.current ??= friendRequestId() };
      const { results } = finish ? await friendsCall('finished', payload)
        : await friendsCall('share', { ...payload, text: message, includeFinished, spoiler });
      const failed = results.filter(row => row.error);
      if (!failed.length) { onSent(finish); return; }
      const total = sentCount + results.length - failed.length;
      setSentCount(total);
      setSelected(failed.map(({ id, kind }) => ({ id, kind })));
      throw new Error(total ? `已发送给 ${total} 个对象，余下 ${failed.length} 个未送达。可取消勾选不可用的对象后重试。`
        : failed[0]?.error || '暂时无法送达');
    });
  };
  const fans = selected.some(target => target.kind === 'fans');
  const circleCount = selected.filter(target => target.kind === 'circle').length;
  const directCount = selected.length - circleCount - Number(fans);
  const targetCount = [fans ? '粉丝' : '', circleCount ? `${circleCount} 个圈子` : '', directCount ? `${directCount} 位好友` : ''].filter(Boolean).join('、');
  const unavailable = selected.filter(target => {
    if (target.kind === 'fans') return false;
    const group = groups.find(entry => entry.kind === target.kind);
    return home && !group?.people.some(entry => entry.person.id === target.id);
  });
  return <Block title="推荐影片" close={close}>
    <form aria-label="推荐影片" className="grid gap-4" onSubmit={event => { event.preventDefault(); if (selected.length) delivered(finishedMode ?? false); }}>
      <div className="flex items-center gap-3">
        <Poster work={draft.work} /><div><h3 className="text-base font-semibold">{draft.work.title}</h3>
          <p className="text-sm text-muted">{[draft.work.year, friendKindLabels[draft.work.kind], friendsStateLabels[draft.status]].filter(Boolean).join(' · ')}</p></div>
      </div>
      <div className="grid gap-1">
        <Check checked={fans} disabled={busy || (!fans && selected.length >= 20)}
          onChange={checked => setSelected(old => checked ? [...old,{kind:'fans',id:me.id}] : old.filter(item => item.kind !== 'fans'))}>分享给粉丝</Check>
        {fans && <small className="text-muted">之后关注你的人也能看到这条分享和下方留言。</small>}
      </div>
      {groups.map(group => <fieldset key={group.kind}>
        <legend className="mb-2 text-sm font-medium">{group.name}</legend>
        {group.people.length ? <div className="flex max-h-44 flex-wrap gap-2 overflow-auto">
          {group.people.map(entry => {
            const id = entry.person.id;
            const active = selected.some(target => target.kind === group.kind && target.id === id);
            const accessible = 'alias' in entry ? String(entry.alias || entry.person.name) : entry.person.name;
            return <label key={id} className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm ${active ? 'border-accent bg-accent/10' : 'border-line'}`}>
              <input type="checkbox" className="accent-accent" checked={active} aria-label={accessible} disabled={busy || selected.length >= 20 && !active}
                onChange={event => { const checked = event.target.checked; setSelected(old => checked ? [...old, { kind: group.kind, id }] : old.filter(item => item.kind !== group.kind || item.id !== id)); }} />
              <Avatar size="h-6 w-6" person={entry.person} circle={group.kind === 'circle'} /><span className="truncate">{accessible}</span>
            </label>;
          })}
        </div> : home && <button type="button" className="btn-ghost" onClick={group.kind === 'circle' ? onCreate : onAdd}>{group.kind === 'circle' ? '创建圈子' : '关注好友'}</button>}
      </fieldset>)}
      <label className={labelClass}>推荐理由<textarea className={inputClass} rows={3} placeholder="写下你推荐这部作品的理由…" maxLength={300}
        value={message} disabled={busy || finishedMode !== undefined} onChange={event => setMessage(event.target.value)} /></label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Check checked={spoiler} onChange={setSpoiler} disabled={busy || finishedMode !== undefined}>包含剧透</Check>
        {draft.status === 'watched' && <Check checked={includeFinished} onChange={setIncludeFinished} disabled={busy || finishedMode !== undefined}>同时分享已看完状态</Check>}
      </div>
      <Problem text={error} />
      {!!unavailable.length && <button type="button" className="btn-ghost justify-self-start" disabled={busy}
        onClick={() => setSelected(old => old.filter(target => !unavailable.includes(target)))}>移除已失效的分享对象</button>}
      <div className="flex flex-wrap items-center gap-2">
        {targetCount && <p className="mr-auto text-sm text-muted" aria-live="polite">已选择 {targetCount}</p>}
        {!ready && !selected.length && <button type="button" className="btn-ghost" onClick={onSetup}>设置账号</button>}
        {draft.status === 'watched' && finishedMode === undefined && <button type="button" className="btn-ghost" disabled={!selected.length || busy} onClick={() => delivered(true)}>仅共享已看完</button>}
        <button className="btn-primary" disabled={busy || !selected.length}>{finishedMode !== undefined ? '重试未送达项' : '发送推荐'}</button>
      </div>
    </form>
  </Block>;
}

function queryFans(row: FriendThread | FriendFinished, me: FriendPerson) {
  return 'viewer' in row ? row.fans : row.scopeId === row.author.id || row.scopeId === me.id;
}

export type Discussion = { threadId: string; title: string };
function Conversation({ me, discussion, refresh }: { me: FriendPerson; discussion: Discussion; refresh: Refresh }) {
  const [message, setMessage] = useState('');
  const [spoiler, setSpoiler] = useState(false);
  const [reply, setReply] = useState<{ id: number; name: string }>();
  const request = useRef<{ payload: string; id: string } | undefined>(undefined);
  const marked = useRef(0);
  const latestNote = useRef<HTMLLIElement>(null);
  const end = useRef<HTMLUListElement>(null);
  const newest = useRef<number>(0);
  const { busy, error, run } = useFriendAction();
  const { threadId } = discussion;
  const query = useInfiniteQuery({
    queryKey: [...friendsKey, me.id, 'thread', threadId],
    queryFn: ({ pageParam }) => friendsCall('thread', { threadId, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: page => page.next ?? undefined,
    refetchInterval: 6000,
    retry: false,
  });
  const notes = query.isError ? [] : query.data?.pages.slice().reverse().flatMap(page => page.notes) || [];
  const last = notes.at(-1);
  useEffect(() => {
    const list = end.current;
    if (!list || !last || newest.current === last.id) return;
    if (!newest.current || last.author.id === me.id || list.scrollHeight - list.scrollTop - list.clientHeight < 160) list.scrollTop = list.scrollHeight;
    newest.current = last.id;
  }, [last, me.id]);
  const lastIncoming = notes.findLast(note => note.author.id !== me.id)?.id;
  useEffect(() => {
    if (!lastIncoming || lastIncoming <= marked.current) return;
    const element = latestNote.current;
    if (!element) return;
    let visible = false;
    let pending = false;
    let active = true;
    const readVisible = () => {
      if (!visible || pending || document.visibilityState !== 'visible' || lastIncoming <= marked.current) return;
      pending = true;
      void friendsCall('read', { threadId, through: lastIncoming }).then(() => {
        if (active) { marked.current = lastIncoming; void refresh(); }
      }).catch(() => {}).finally(() => { pending = false; });
    };
    const observer = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      readVisible();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange', readVisible);
    return () => { active = false; observer.disconnect(); document.removeEventListener('visibilitychange', readVisible); };
  }, [lastIncoming, refresh, threadId]);
  return <section aria-label={discussion.title} className="mt-2 grid gap-3 border-t border-line pt-3">
    {query.isPending ? <p role="status" className="text-sm text-muted">正在读取留言…</p> : query.isError
      ? <Problem text="暂时无法读取留言" retry={() => void query.refetch()} /> : <>
        {query.hasNextPage && <button type="button" className="btn-ghost justify-self-start" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>加载更早的留言</button>}
        {!notes.length && <p className="text-sm text-muted">聊聊这部作品吧。</p>}
        <ul ref={end} className="grid gap-2">{notes.map(note => <li data-self={note.author.id === me.id} className="flex min-w-0 gap-2 rounded-lg bg-surface-raised p-2.5" key={note.id} ref={note.id === lastIncoming ? latestNote : undefined}>
          <Avatar person={note.author} />
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex flex-wrap items-baseline gap-2 text-sm">
              <strong>{note.author.id === me.id ? '我' : note.author.name}</strong>
              {note.replyName && <span className="text-xs text-muted">回复 {note.replyName}</span>}
              {note.status && <span className="text-xs text-muted">{friendsStateLabels[note.status]}</span>}
              <span className="ml-auto"><Stamp at={note.at} /></span>
            </div>
            {note.text && (note.spoiler ? <details className="text-sm"><summary className="cursor-pointer text-accent">含剧透，点击查看</summary>
              <p className="mt-1 whitespace-pre-wrap break-words">{note.text}</p></details> : <p className="whitespace-pre-wrap break-words text-sm">{note.text}</p>)}
            <div className="flex flex-wrap gap-2 text-xs">
              {note.author.id !== me.id && <button className="text-muted hover:text-accent" type="button" onClick={() => setReply({ id: note.id, name: note.author.name })}>回复</button>}
              {(note.author.id === me.id || query.data?.pages[0]?.moderator) && <button className="text-muted hover:text-danger" type="button" disabled={busy}
                onClick={() => void run(async () => { await friendsCall('note-delete', { threadId, noteId: note.id }); await refresh(); })}>删除留言</button>}
            </div>
          </div>
        </li>)}</ul>
      </>}
    {!query.isPending && !query.isError && <form className="grid gap-2" onSubmit={event => {
      event.preventDefault();
      if (!message.trim()) return;
      void run(async () => {
        const payload = { threadId, text: message, spoiler, replyTo: reply?.id };
        const signature = JSON.stringify(payload);
        if (request.current?.payload !== signature) request.current = { payload: signature, id: friendRequestId() };
        await friendsCall('note', { ...payload, requestId: request.current.id });
        request.current = undefined;
        setMessage(''); setReply(undefined); setSpoiler(false);
        await refresh();
      });
    }}>
      {reply && <div className="flex items-center gap-2 text-xs text-muted">回复 {reply.name}<button type="button" className="text-accent" onClick={() => setReply(undefined)}>取消回复</button></div>}
      <label className={labelClass}>留言<textarea className={inputClass} rows={2} maxLength={300} value={message} onChange={event => setMessage(event.target.value)} /></label>
      <div className="flex flex-wrap items-center justify-between gap-2"><Check checked={spoiler} onChange={setSpoiler}>包含剧透</Check>
        <button className="btn-primary" disabled={busy || !message.trim()}>发送留言</button>
      </div>
    </form>}
    <Problem text={error} />
  </section>;
}

function ReactionButtons({ threadId, reactions, refresh }: { threadId: string; reactions: Reactions; refresh: Refresh }) {
  const { busy, error, run } = useFriendAction();
  const choices: [ReactionKind, string][] = [['want', '想看'], ['seen', '看过'], ['tracking', '追更']];
  return <div className="grid gap-2">
    <div className="following-tabs" role="group" aria-label="圈内互动">{choices.map(([kind, label]) => <button key={kind} type="button"
      disabled={busy} aria-pressed={reactions[kind].mine} onClick={() => void run(async () => {
        await friendsCall('react', { threadId, kind, enabled: !reactions[kind].mine });
        await refresh();
      })}>{label} {reactions[kind].count || ''}</button>)}
      {reactions.completed > 0 && <span className="ml-2 self-center text-xs text-muted">{reactions.completed} 人已看完</span>}
    </div>
    <Problem text={error} />
  </div>;
}

function WorkTitle({ work, open }: { work: FriendWork; open: OpenWork }) {
  return <div className="grid min-w-0 gap-1">
    <button type="button" className="w-fit break-words text-left font-semibold hover:text-accent" onClick={() => open(work)}>{work.title}</button>
    <p className="text-xs text-muted">{[friendKindLabels[work.kind], work.year, work.season && `第 ${work.season} 季`].filter(Boolean).join(' · ')}</p>
  </div>;
}

function DiscussionToggle({ open, toggle, unread }: { open: boolean; toggle: () => void; unread?: number }) {
  return <button type="button" className="btn-ghost" aria-expanded={open} onClick={toggle}>
    {open ? '收起留言' : '查看留言'}{!!unread && <span className="text-accent">{unread} 条未读</span>}
  </button>;
}

function WorkActions({ work, onOpen }: { work: FriendWork; onOpen: OpenWork }) {
  return <>
    <button type="button" className="btn-ghost" onClick={() => onOpen(work)}>查看详情</button>
    {work.kind !== 'short' && <FollowButton item={{ ...work, kind: work.kind, year: work.year?.toString() }} />}
  </>;
}

const filters = { all: '全部', received: '好友推荐', finished: '好友看完', sent: '我的推荐' } as const;
type Entry = FriendFinished | FriendThread;
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function ActivityDialog({ row, thread, me, refresh, onOpen, close }: {
  row: Entry; thread?: FriendThread; me: FriendPerson; refresh: Refresh; onOpen: OpenWork; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { busy, error, run } = useFriendAction();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const work = row.work;
  const open = () => { close(); onOpen(work); };
  return <dialog ref={ref} aria-label={work.title + '的讨论'} className="friend-chat"
    onKeyDown={event => event.stopPropagation()} onClick={event => { if (event.target === event.currentTarget) close(); }}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="friend-chat-body">
      <div className="friend-chat-poster">
        <Poster work={work} onOpen={open} />
        <div className="flex flex-wrap justify-center gap-2"><WorkActions work={work} onOpen={open} /></div>
      </div>
      <div className="friend-chat-right">
        <div className="flex items-center gap-3"><h3 className="flex-1 truncate text-xl font-semibold" title={work.title}>{work.title}</h3>
          <button type="button" aria-label="关闭留言" onClick={close}><Icon name="close" /></button></div>
        <p className="truncate text-sm text-muted">{[row.circle || (queryFans(row, me) ? '粉丝可见的留言' : '与' + row.scopeName + '的留言'), friendKindLabels[work.kind], work.year].filter(Boolean).join(' · ')}</p>
        {thread?.reactions && <ReactionButtons threadId={thread.id} reactions={thread.reactions} refresh={refresh} />}
        {'viewer' in row && row.viewer.id === me.id && <button type="button" className="self-start text-sm text-muted" disabled={busy}
          onClick={() => void run(async () => { await friendsCall('finished-remove', { threadId: row.threadId }); close(); await refresh(); })}>撤回共享</button>}
        <Problem text={error} />
        <Conversation discussion={{ threadId: threadId(row), title: work.title + '留言' }} me={me} refresh={refresh} />
      </div>
    </div>
  </dialog>;
}

export function FriendFeed({ view, change, visible, me, scope, circle, status, streams, model, mine, setMine, refresh, onOpen }: {
  view: ActivityFilter; change: (value: ActivityFilter) => void; visible: boolean; me: FriendPerson; scope?: string; circle?: Circle;
  status: FriendStatus; streams: Activity; model: ReturnType<typeof activityRows>; mine: boolean; setMine: (value: boolean) => void;
  refresh: Refresh; onOpen: OpenWork;
}) {
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const marked = useRef(0);
  const recent = view === 'finished';
  const { entries, rows, destination } = model;
  const { received, sent, finished, own, circles, group } = streams;
  const sources = recent ? [mine ? own : finished] : view === 'sent' ? [sent]
    : view === 'received' ? (circle ? [group] : scope ? [received] : [received, circles])
    : circle ? [group, sent, finished] : scope ? [received, sent, finished] : [received, sent, circles, finished];
  const latest = visible && recent && !scope && !kind && !search && !mine && status.recent ? Number(entries(finished)[0]?.id || 0) : 0;
  useEffect(() => {
    if (!latest || latest <= marked.current) return;
    let active = true;
    const readVisible = () => {
      if (document.visibilityState !== 'visible' || latest <= marked.current) return;
      void friendsCall('recent-read', { through: latest }).then(() => {
        if (active) { marked.current = latest; void refresh(); }
      }).catch(() => {});
    };
    readVisible();
    document.addEventListener('visibilitychange', readVisible);
    return () => { active = false; document.removeEventListener('visibilitychange', readVisible); };
  }, [latest, refresh]);
  const cards = new Map<string, Entry>();
  for (const row of sources.flatMap(entries).sort((a,b) => b.at - a.at)) {
    if (scope && destination(row) !== scope) continue;
    if (view === 'received' && actor(row).id === me.id) continue;
    if (recent && kind && row.work.kind !== kind) continue;
    if (search && !row.work.title.toLowerCase().includes(search.trim().toLowerCase())) continue;
    const key = threadId(row);
    if (!cards.has(key)) cards.set(key, row);
  }
  const current = expanded && cards.get(expanded);
  const more = sources.filter(stream => stream.hasNextPage);
  const pending = sources.some(stream => stream.isPending);
  const failed = sources.filter(stream => stream.isError);
  return <>
    <div className="friend-filters" role="group" aria-label="好友栏目">
      {(Object.keys(filters) as ActivityFilter[]).map(value => <button type="button" key={value} aria-label={filters[value]} aria-pressed={value === view}
        onClick={() => { change(value); setKind(''); setMine(false); setExpanded(undefined); }}>
        {filters[value]}{value === 'finished' && status.recent && <i aria-label="有新动态" />}
      </button>)}
      {search !== undefined && <input autoFocus type="search" aria-label="搜索片名" placeholder="搜索片名" value={search}
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setSearch(undefined); } }}
        onChange={event => setSearch(event.target.value)} />}
      <button type="button" title="搜索片名" aria-label="搜索片名" onClick={() => setSearch(search === undefined ? '' : undefined)}>
        <Icon name={search === undefined ? 'search' : 'close'} className="h-5 w-5" />
      </button>
    </div>
    {recent && <div className="friend-context">
      <select aria-label="作品类型" value={kind} onChange={event => setKind(event.target.value)}><option value="">全部类型</option>
        {Object.entries(friendKindLabels).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <Check checked={mine} onChange={setMine}>我分享的</Check>
    </div>}
    <div className="friend-scroll" key={JSON.stringify([view, mine, search, kind])}>
      {!!failed.length && <Problem text="部分动态未能读取" retry={() => failed.forEach(stream => void stream.refetch())} />}
      {!cards.size && !failed.length && <p className="py-12 text-center text-sm text-muted" role="status">{pending ? '正在读取动态…'
        : more.length ? '当前已加载的动态中没有匹配作品' : search ? '没有匹配的作品' : '这里还没有动态'}</p>}
      <div className="friend-wall">{Array.from(cards, ([id,row]) => {
        const person = actor(row);
        const self = person.id === me.id;
        const thread = 'viewer' in row ? rows.get(id) : row;
        const preview = thread?.author.id === person.id ? thread : undefined;
        const name = self ? '我' : row.circle ? person.name : row.scopeName;
        const action = 'viewer' in row ? (self ? '分享给 ' + row.scopeName : '看完了') : !row.status ? '留言' : self ? '推荐给 ' + row.scopeName : '推荐';
        const message = preview?.spoiler ? '含剧透，点击查看' : preview?.text;
        const open = () => setExpanded(id);
        return <article className="friend-tile" key={id}>
          <div className="friend-by"><Avatar person={person} size="h-6 w-6" />
            <span className="truncate" title={row.scopeName}><b>{name}</b> {action}{row.circle && !self && ' · ' + row.circle}</span>
            <time title={new Date(row.at).toLocaleString()}>{new Date(row.at).toDateString() === new Date().toDateString() ? clock.format(row.at) : date.format(row.at)}</time>
          </div>
          <div className="friend-art"><Poster work={row.work} onOpen={onOpen} />
            {message && <button className="friend-bubble" data-self={self} type="button" onClick={open}><span>{message}</span></button>}
          </div>
          <div className="friend-caption">
            <button className="truncate" title={row.work.title} type="button" onClick={() => onOpen(row.work)}>{row.work.title}</button>
            <small>{row.work.year}</small>
            <button type="button" title={thread?.unread ? thread.unread + ' 条未读留言' : '查看留言'} aria-label={'查看留言 · ' + row.work.title} className={thread?.unread ? 'is-new' : ''} onClick={open}>
              <Icon name="message" className="h-4 w-4" />{thread?.unread ? thread.unread : null}
            </button>
          </div>
        </article>;
      })}</div>
      {!!more.length && <button type="button" className="btn-ghost mx-auto mt-5" disabled={more.some(stream => stream.isFetching)}
        onClick={() => more.forEach(stream => void stream.fetchNextPage())}>查看更早的作品</button>}
    </div>
    {current && visible && <ActivityDialog row={current} thread={rows.get(threadId(current))} me={me} onOpen={onOpen} refresh={refresh} close={() => setExpanded(undefined)} />}
  </>;
}

const ranks: [FeedMode, string][] = [['week', '本周热门'], ['month', '本月热门'], ['recommended', '推荐最多'], ['completed', '看完人数最多']];
export function CircleRank({ me, circle, refresh, onOpen }: { me: FriendPerson; circle: Circle; refresh: Refresh; onOpen: OpenWork }) {
  const [mode, setMode] = useState<FeedMode>('week');
  const [expanded, setExpanded] = useState<string>();
  const query = useQuery({ queryKey: [...friendsKey, me.id, 'rank', circle.id, mode], queryFn: () => friendsCall('circle-rank', { circleId: circle.id, mode }), retry: false });
  return <div className="grid gap-3">
    <div className="following-tabs" role="group" aria-label="榜单周期">{ranks.map(([value, label]) => <button type="button" key={value}
      aria-pressed={mode === value} onClick={() => { setMode(value); setExpanded(undefined); }}>{label}</button>)}</div>
    {query.isPending ? <p role="status" className="text-sm text-muted">正在读取圈内榜单…</p>
      : query.isError ? <Problem text="暂时无法读取榜单" retry={() => void query.refetch()} />
      : !query.data.items.length ? <p className="py-6 text-sm text-muted">圈友有了分享和互动后，作品会出现在这里。</p>
      : <ol className="grid gap-2">{query.data.items.map(item => <li className={cardClass} key={item.threadId}>
        <div className="flex gap-3"><Poster work={item.work} onOpen={onOpen} /><div className="grid min-w-0 flex-1 gap-2">
          <WorkTitle work={item.work} open={onOpen} />
          <p className="text-sm text-muted">{item.count} 位圈友{mode === 'completed' ? '已看完' : mode === 'recommended' ? '推荐' : '参与'}</p>
          <div className="flex flex-wrap gap-1"><WorkActions work={item.work} onOpen={onOpen} /><DiscussionToggle open={expanded === item.threadId}
            toggle={() => setExpanded(old => old === item.threadId ? undefined : item.threadId)} /></div>
        </div></div>
        {expanded === item.threadId && <Conversation me={me} discussion={{ threadId: item.threadId, title: `${item.work.title}留言` }} refresh={refresh} />}
      </li>)}</ol>}
  </div>;
}
