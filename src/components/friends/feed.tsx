'use client';

import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { isSharedBook, bookKindLabels, friendKindLabels, sameSharedWork, friendRequestId, friendsCall, friendsKey, friendsStateLabels,
  type FriendDraft, type FriendFinished, type Friend, type FriendStatus,
  type FriendPerson, type FriendThread, type SharedWork, type ReactionKind, type Reactions,
} from '@/lib/friends';
import { actor, removeShare, threadId, type Activity, type ActivityFilter, type activityRows } from './activity';

import { ConfirmDialog } from '../confirm-dialog';
import { Icon } from '../icon';
import { BookCover } from '../books/book-card';
import { SmartImage } from '../smart-image';
import { useWatched, WatchedCheck } from '../watched-check';
import { FollowButton } from '../follow-button';
import { Avatar, Check, inputClass, labelClass, Problem, Stamp, useFriendAction } from './controls';

type Refresh = () => Promise<unknown>;
type OpenWork = (work: SharedWork) => void;

function Poster({ work, onOpen }: { work: SharedWork; onOpen: OpenWork }) {
  const { isWatched } = useWatched();
  const watched = !isSharedBook(work) && work.kind !== 'short' && isWatched({ ...work, kind: work.kind, year: work.year?.toString() });
  const image = isSharedBook(work)
    ? <BookCover key={work.cover} book={{ name: work.title, author: work.author || '', cover: work.cover || '' }} />
    : <><Icon name="play" className="h-5 w-5 text-faint" />{work.cover &&
    <SmartImage url={work.cover} mode="direct" alt="" className="absolute inset-0 h-full w-full object-cover" />}{watched && <WatchedCheck />}</>;
  const className = 'relative grid h-[5.25rem] w-14 shrink-0 place-items-center overflow-hidden rounded-md bg-chip';
  return <button type="button" className={className} aria-label={`查看《${work.title}》详情${watched ? '，已看完' : ''}`} onClick={() => onOpen(work)}>{image}</button>;
}

function queryFans(row: FriendThread | FriendFinished, me: FriendPerson) {
  return 'viewer' in row ? row.fans : row.scopeId === row.author.id || row.scopeId === me.id;
}

type Discussion = { threadId: string; title: string };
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
              {!note.status && (note.author.id === me.id || query.data?.pages[0]?.moderator) && <button className="text-muted hover:text-danger" type="button" disabled={busy}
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

function WorkActions({ work, onOpen }: { work: SharedWork; onOpen: OpenWork }) {
  return <>
    <button type="button" className="btn-ghost" onClick={() => onOpen(work)}>查看详情</button>
    {!isSharedBook(work) && work.kind !== 'short' && <FollowButton item={{ ...work, kind: work.kind, year: work.year?.toString() }} />}
  </>;
}

const filters = { all:'全部', received:'分享推荐', watching:'正在观看', finished:'最近看完' } as const;

function FeedCard({ work, self, message, thread, onOpen, open, post }: {
  work: SharedWork; self: boolean; message?: string; thread?: FriendThread; onOpen: OpenWork; open: () => void;
  post?: FriendThread;
}) {
  const client = useQueryClient();
  const { busy, error, run } = useFriendAction();
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const dismissRemoval = () => {
    setConfirmRemoval(false);
    removeButton.current?.focus({ preventScroll: true });
  };
  return <>
    <div className="friend-art"><Poster work={work} onOpen={onOpen} />
      {message && <button className="friend-bubble" data-self={self} type="button" onClick={open}><span>{message}</span></button>}
      {post && <button ref={removeButton} type="button" className="friend-unshare" title="取消分享"
        aria-label={`取消分享《${work.title}》`} aria-haspopup="dialog" disabled={busy} onClick={() => setConfirmRemoval(true)}>
        <Icon name="close" className="h-4 w-4" />
      </button>}
    </div>
    {post && confirmRemoval && <ConfirmDialog open danger title="取消分享？"
      message={`《${work.title}》的分享和全部留言将被删除，无法恢复。`}
      cancelLabel="保留分享" confirmLabel="确认取消分享" onCancel={dismissRemoval}
      onConfirm={() => {
        setConfirmRemoval(false);
        void run(() => removeShare(client, post.author.id, post.id));
      }} />}
    <div className="friend-caption">
      <button className="truncate" title={work.title} type="button" onClick={() => onOpen(work)}>{work.title}</button>
      {!isSharedBook(work) && <small>{work.year}</small>}
      <button type="button" title={thread?.unread ? thread.unread + ' 条未读留言' : '查看留言'} aria-label={'查看留言 · ' + work.title} className={thread?.unread ? 'is-new' : ''} onClick={open}>
        <Icon name="message" className="h-4 w-4" />{thread?.unread ? thread.unread : null}
      </button>
    </div>
    <Problem text={error} />
  </>;
}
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
        <p className="truncate text-sm text-muted">{[row.circle || (queryFans(row, me) ? '粉丝可见的留言' : '与' + row.scopeName + '的留言'), isSharedBook(work) ? bookKindLabels[work.kind] : friendKindLabels[work.kind], isSharedBook(work) ? work.author : work.year].filter(Boolean).join(' · ')}</p>
        {thread?.reactions && <ReactionButtons threadId={thread.id} reactions={thread.reactions} refresh={refresh} />}
        {'viewer' in row && row.viewer.id === me.id && <button type="button" className="self-start text-sm text-muted" disabled={busy}
          onClick={() => void run(async () => { await friendsCall('finished-remove', { threadId: row.threadId }); close(); await refresh(); })}>撤回共享</button>}
        <Problem text={error} />
        <Conversation discussion={{ threadId: threadId(row), title: work.title + '留言' }} me={me} refresh={refresh} />
      </div>
    </div>
  </dialog>;
}

export function FriendFeed({ view, showFinished, change, visible, me, scope, initialDraft, contacts, status, streams, model, mine, setMine, refresh, onOpen }: {
  view: ActivityFilter; showFinished: boolean; change: (value: ActivityFilter) => void; visible: boolean; me: FriendPerson; scope?: string; initialDraft?: FriendDraft; contacts: Friend[];
  status: FriendStatus; streams: Activity; model: ReturnType<typeof activityRows>; mine: boolean; setMine: (value: boolean) => void;
  refresh: Refresh; onOpen: OpenWork;
}) {
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const marked = useRef(0);
  const recent = view === 'finished';
  const { entries, rows, destination } = model;
  const { received, sent, finished, own } = streams;
  const watching = contacts.filter(row => row.following && row.watching);
  const sources = recent ? [mine ? own : finished] : view === 'sent' ? [sent]
    : view === 'received' ? [received] : view === 'all' ? (showFinished ? [received, finished] : [received]) : [];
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
    if (row.circle) continue;
    if (scope && destination(row) !== scope) continue;
    if (view === 'received' && actor(row).id === me.id) continue;
    if (recent && kind && row.work.kind !== kind) continue;
    if (search && ![row.work.title, isSharedBook(row.work) && row.work.author].some(value =>
      value && value.toLowerCase().includes(search.trim().toLowerCase()))) continue;
    const key = threadId(row);
    if (!cards.has(key)) cards.set(key, row);
  }
  const draftThread = initialDraft && view === 'sent'
    ? Array.from(cards.values()).find(row => sameSharedWork(initialDraft.work, row.work)) : undefined;
  const current = expanded === undefined ? draftThread : cards.get(expanded);
  const more = sources.filter(stream => stream.hasNextPage);
  const pending = sources.some(stream => stream.isPending);
  const failed = sources.filter(stream => stream.isError);
  return <>
    <div className="friend-filters" role="group" aria-label="好友栏目">
      {view === 'sent' ? <strong className="text-content">我的分享</strong> : (Object.keys(filters) as (keyof typeof filters)[]).filter(value =>
        showFinished || value !== 'finished'
      ).map(value => <button type="button" key={value} aria-label={filters[value]} aria-pressed={value === view}
        onClick={() => { change(value); setKind(''); setMine(false); setExpanded(undefined); }}>
        {filters[value]}{value === 'finished' && !scope && status.recent && <i aria-label="有新动态" />}
      </button>)}
      {view !== 'watching' && <>{search !== undefined && <input autoFocus type="search" aria-label="搜索作品" placeholder="搜索作品" value={search}
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setSearch(undefined); } }}
        onChange={event => setSearch(event.target.value)} />}
      <button type="button" className={search === undefined ? 'ml-auto' : undefined} title="搜索作品" aria-label="搜索作品" onClick={() => setSearch(search === undefined ? '' : undefined)}>
        <Icon name={search === undefined ? 'search' : 'close'} className="h-5 w-5" />
      </button></>}
    </div>
    {recent && <div className="friend-context">
      <select aria-label="作品类型" value={kind} onChange={event => setKind(event.target.value)}><option value="">全部类型</option>
        {Object.entries(friendKindLabels).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <Check checked={mine} onChange={setMine}>我分享的</Check>
    </div>}
    <div className="friend-scroll" key={JSON.stringify([view, mine, search, kind])}>
      {(view === 'watching' || view === 'all') && watching.length > 0 && <div className="today-live">
        {watching.map(({person,alias,watching})=><div key={person.id}>
          {!scope && <Avatar person={person}/>}<div><small>{scope ? '正在观看' : (alias || person.name) + ' 在看'}</small><strong>{watching}</strong></div>
        </div>)}
      </div>}
      {!!failed.length && <Problem text="部分动态未能读取" retry={() => failed.forEach(stream => void stream.refetch())} />}
      {!((view === 'watching' || view === 'all') && watching.length) && !cards.size && !failed.length && <p className="py-12 text-center text-sm text-muted" role="status">{pending ? '正在读取动态…'
        : more.length ? '当前已加载的动态中没有匹配作品' : search ? '没有匹配的作品' : '这里还没有动态'}</p>}
      <div className="friend-wall" data-posts={view === 'sent' || undefined}>{Array.from(cards, ([id,row]) => {
        const person = actor(row);
        const self = person.id === me.id;
        const thread = 'viewer' in row ? rows.get(id) : row;
        const preview = thread?.author.id === person.id ? thread : undefined;
        const name = self ? '我' : row.circle ? person.name : row.scopeName;
        const action = 'viewer' in row ? (self ? '分享给 ' + row.scopeName : '看完了') : !row.status ? '留言' : '分享了';
        const message = preview?.spoiler ? '含剧透，点击查看' : preview?.text;
        const open = () => setExpanded(id);
        return <article className="friend-tile" key={id}>
          {(!scope || self) && <div className="friend-by"><Avatar person={person} size="h-6 w-6" />
            <span className="truncate" title={row.scopeName}><b>{name}</b> {action}{row.circle && !self && ' · ' + row.circle}</span>
            <time title={new Date(row.at).toLocaleString()}>{new Date(row.at).toDateString() === new Date().toDateString() ? clock.format(row.at) : date.format(row.at)}</time>
          </div>}
          <FeedCard work={row.work} self={self} message={message} thread={thread} onOpen={onOpen} open={open}
            post={self && thread?.scopeId === me.id && thread.status ? thread : undefined} />
          {isSharedBook(row.work) && <p className="truncate text-xs text-muted" title={row.work.author}>
            {bookKindLabels[row.work.kind]} · {row.work.author || '作者未提供'}
          </p>}
        </article>;
      })}</div>
      {!!more.length && <button type="button" className="btn-ghost mx-auto mt-5" disabled={more.some(stream => stream.isFetching)}
        onClick={() => more.forEach(stream => void stream.fetchNextPage())}>查看更早的作品</button>}
    </div>
    {current && visible && <ActivityDialog row={current} thread={rows.get(threadId(current))} me={me} onOpen={onOpen} refresh={refresh} close={() => setExpanded('')} />}
  </>;
}
