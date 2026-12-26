'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { requestShowFollowing } from '@/lib/following-events';
import { titleIdentity } from '@/lib/catalog';
import { isSharedBook, sharedBookKey, canUseFriends, sameSharedWork, friendRequestId, friendsCall, friendsKey, friendsStatusKey,
  type FriendDraft, type SharedWork } from '@/lib/friends';
import { removeShare } from './activity';
import { Icon } from '../icon';
import { useToast } from '../toast';

type Post = { id: string; work: SharedWork };

function indexPosts({ items }: { items: Post[] }) {
  const groups = new Map<string, Post[]>();
  const keys = (w: SharedWork) => isSharedBook(w) ? [sharedBookKey(w)] : w.kind === 'short' ? ['s:' + w.seriesId] : [
    w.doubanId && 'd:' + w.doubanId, w.imdbId && 'i:' + w.imdbId, w.bangumiId && 'b:' + w.bangumiId,
    w.kind + ':' + titleIdentity(w.title),
  ];
  for (const post of items) {
    for (const key of keys(post.work)) {
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(post);
    }
  }
  return (work: SharedWork) => {
    for (const key of keys(work)) {
      if (!key) continue;
      const hit = groups.get(key)?.find(post => sameSharedWork(post.work, work));
      if (hit) return hit;
    }
  };
}

const ShareContext = createContext<{
  me?: string; pending: boolean; failed: boolean; lookup?: ReturnType<typeof indexPosts>;
}>({ pending: true, failed: false });

export function ShareProvider({ children }: { children: ReactNode }) {
  const status = useQuery({ queryKey: friendsStatusKey, queryFn: () => friendsCall('status', {}),
    enabled: canUseFriends(), staleTime: 12_000, retry: false });
  const me = status.data?.setup ? status.data.account?.id : undefined;
  const index = useQuery({
    queryKey: [...friendsKey, me, 'share-index'], queryFn: () => friendsCall('share-index', {}),
    enabled: !!me, staleTime: 30_000, retry: false, select: indexPosts,
  });
  const pending = status.isPending || (!!me && index.isPending);
  const failed = status.isError || (!!me && index.isError);
  const lookup = index.data;
  const value = useMemo(() => ({ me, pending, failed, lookup }), [me, pending, failed, lookup]);
  return <ShareContext.Provider value={value}>{children}</ShareContext.Provider>;
}

export function FriendShareButton({ draft, compact = false, className = 'btn-ghost', beforeOpen }: {
  draft?: FriendDraft; compact?: boolean; className?: string; beforeOpen?: () => void;
}) {
  if (!draft || !canUseFriends()) return null;
  return <FanShare draft={draft} compact={compact} className={className} beforeOpen={beforeOpen} />;
}

function FanShare({ draft, compact, className, beforeOpen }: {
  draft: FriendDraft; compact: boolean; className: string; beforeOpen?: () => void;
}) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const { me, pending, lookup, failed } = useContext(ShareContext);
  const post = lookup?.(draft.work);
  const toggle = async () => {
    if (failed) {
      await client.invalidateQueries({queryKey:me ? [...friendsKey,me,'share-index'] : friendsStatusKey});
      return;
    }
    if (!me) {
      toast('登录观影搭子后即可分享', 'info');
      beforeOpen?.();
      requestShowFollowing({category:'friends'});
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      if (post) {
        await removeShare(client, me, post.id);
        toast('已取消分享','success');
        return;
      }
      const result = await friendsCall('share',{ ...draft, targets:[{kind:'fans',id:me}], text:'', requestId:friendRequestId() });
      if (result.results[0]?.error) throw new Error(result.results[0].error);
      await client.invalidateQueries({ queryKey: [...friendsKey, me, 'share-index'] });
      void client.invalidateQueries({ queryKey: [...friendsKey, me, 'feed'] });
      toast('已分享给所有粉丝','success',{action:{label:'留言',onClick:()=>{
        beforeOpen?.();
        requestShowFollowing({category:'friends',draft});
      }}});
    } catch (err) { toast(err instanceof Error ? err.message : '分享操作失败','error'); }
    finally { setBusy(false); }
  };
  const label = failed ? '重新读取分享状态' : post ? '取消分享' : '分享';
  return <button type="button" className={`fan-share ${className}`} disabled={busy || pending}
    aria-pressed={!!post} aria-label={label+'《'+draft.work.title+'》'}
    title={failed ? label : post ? '已分享' : '分享给所有粉丝'} onClick={() => void toggle()}>
    <Icon name="share" className="h-4 w-4 shrink-0" />{!compact && (post ? '已分享' : '分享')}
  </button>;
}
