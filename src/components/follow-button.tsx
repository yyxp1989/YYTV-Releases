'use client';
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { addFollow, deleteShared, findFollow } from '@/lib/db';
import { enqueueFollowChecks } from '@/lib/follow-sync';
import type { FollowAvailability, FollowIdentity } from '@/lib/following';
import { useToast } from './toast';
import { Icon } from './icon';
import { cn } from '@/lib/utils';

export function FollowButton({ item, availability, compact = false, className }: { item: FollowIdentity; availability?: FollowAvailability; compact?: boolean; className?: string }) {
  const followed = useLiveQuery(() => findFollow(item), [item.title, item.year, item.kind, item.doubanId, item.bangumiId]);
  const [busy, setBusy] = useState(false); const { toast } = useToast();
  return <button type="button" className={cn('follow-button', compact && 'is-compact', followed && 'is-followed', className)} disabled={busy} aria-label={`${followed ? '取消关注' : '关注'}《${item.title}》`} aria-pressed={!!followed} title={followed ? '取消关注' : '关注更新'} onClick={async (event) => {
    event.stopPropagation(); setBusy(true);
    try { if (followed) { await deleteShared('follows', followed.id); toast('已取消关注', 'info'); }
      else { const entry = await addFollow(item, availability); toast('已关注，可在「我的」查看更新和进度', 'success'); void enqueueFollowChecks([entry.id]); }
    } catch { toast('关注保存失败，请重试', 'error'); } finally { setBusy(false); }
  }}><Icon name={followed ? 'check' : 'plus'} className="w-4 h-4" />{!compact && (followed ? '已关注' : '关注')}</button>;
}
