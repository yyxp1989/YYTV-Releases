'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isSharedBook, friendsCall, friendsKey, type FriendPerson, type FriendThread, type SharedWork } from '@/lib/friends';
import { hongguoCoverUrl, type HongguoCard } from '@/lib/hongguo';
import { Avatar } from './friends/controls';
import { ActivityDialog } from './friends/feed';
import { useStream } from './friends/activity';
import { SmartImage } from './smart-image';
import { Icon } from './icon';
import { useWatched, WatchedCheck } from './watched-check';
import { PosterDetailsButton } from './poster-details-button';

export function TodayTitle({ as: Tag, title }: { as: 'h2' | 'h4' | 'strong'; title: string }) {
  const [show, setShow] = useState(false);
  return <Tag className="today-title" onMouseEnter={({ currentTarget }) => {
    setShow(currentTarget.scrollWidth > currentTarget.clientWidth);
  }} onMouseLeave={() => setShow(false)}>
    {title}
    {show && <span className="today-title-tip" aria-hidden="true">{title}</span>}
  </Tag>;
}

export function TodayHeading({ title, action, onClick, children }: { title: string; children?: ReactNode; action?: string; onClick?: () => void }) {
  return <div className="today-heading"><h3>{title}</h3>{children}{onClick && <button type="button" onClick={onClick}>{action}<Icon name="chevronRight" /></button>}</div>;
}

export function TodayFriends({ me, open, more }: {
  me: FriendPerson; open: (work: SharedWork) => void; more: () => void;
}) {
  const client = useQueryClient();
  const { isWatched } = useWatched();
  const home = useQuery({ queryKey: [...friendsKey, me.id, 'home'], queryFn: () => friendsCall('home', {}), refetchInterval: 12000, retry: false });
  const received = useStream(me.id, 'received', true);
  const [selected, setSelected] = useState<string>();
  const friends = home.isSuccess ? home.data.friends.filter(f => f.following && f.watching) : [];
  const rows = received.isSuccess ? received.data.pages.flatMap(page => page.items)
    .filter((row): row is FriendThread => !('viewer' in row) && row.author.id !== me.id) : [];
  const current = rows.find(row => row.id === selected);
  return <>
    {!!friends.length && <section>
      <TodayHeading title="好友在看" />
      <div className="today-live">{friends.map(({ person, alias, watching }) => <div key={person.id}>
        <Avatar person={person} size="w-9 h-9" /><div><small>{alias || person.name}</small><TodayTitle as="strong" title={watching || ''} /></div>
      </div>)}</div>
    </section>}
    {!!rows.length && <section>
      <TodayHeading title="好友推荐" action="全部动态" onClick={more} />
      <div className="today-strip">{rows.map(row => {
        const { work } = row;
        const watched = !isSharedBook(work) && work.kind !== 'short' && isWatched({ ...work, kind: work.kind, year: work.year?.toString() });
        return <article key={row.id}>
          <div className="following-art">
            <button type="button" className="following-card-cover" onClick={() => open(work)} aria-label={`打开《${work.title}》${watched ? '，已看完' : ''}`}>
              <Icon name={isSharedBook(work) ? 'book' : 'play'} />
              {work.cover && <SmartImage mode="direct" url={work.cover} className="poster-image" alt="" />}
              {watched && <WatchedCheck />}
            </button>
            <PosterDetailsButton className="following-detail-button" title={work.title} onClick={() => open(work)} />
          </div>
          <button className="today-note" type="button" onClick={() => setSelected(row.id)} aria-label={`查看《${work.title}》留言`}>
            <span>{row.spoiler ? '含剧透，点击查看' : row.text || '查看留言'}</span>
          </button>
          <TodayTitle as="h4" title={work.title} />
          <button type="button" className="today-author" onClick={() => setSelected(row.id)}>
            <Avatar person={row.author} size="w-5 h-5" /><span>{row.author.name}</span>{row.unread > 0 && <i aria-label="有未读留言" />}
          </button>
        </article>;
      })}</div>
    </section>}
    {current && <ActivityDialog row={current} thread={current} me={me} close={() => setSelected(undefined)} onOpen={open}
      refresh={() => client.invalidateQueries({ queryKey: friendsKey })} />}
  </>;
}

export function TodayRank({ open, close }: { open: (id: string) => void; close: () => void }) {
  // 短剧分页拥有取榜权限，「我的」只读它已加载的榜单。
  const rank = useQuery<HongguoCard[]>({ queryKey: ['today-short-hot'], enabled: false });
  if (!rank.data?.length) return <Link href="/short-drama" onClick={close} className="flex items-center gap-2 text-sm text-muted">浏览短剧热播榜 <Icon name="chevronRight" className="h-4 w-4" /></Link>;
  return <section><TodayHeading title="短剧热播榜" />
    <div className="today-strip">{rank.data.map((row, index) => <article key={row.seriesId}>
      <button type="button" className="w-full text-left" onClick={() => open(row.seriesId)}>
        <span className="following-card-cover">
          <SmartImage mode="direct" url={hongguoCoverUrl(row.cover)} alt="" className="poster-image" />
          <b className="today-number">{row.rank || index+1}</b>
        </span>
        <TodayTitle as="strong" title={row.title} />
      </button>
      <PosterDetailsButton className="following-detail-button" title={row.title} onClick={() => open(row.seriesId)} />
    </article>)}</div>
  </section>;
}
