'use client';
import { useSyncExternalStore } from 'react';
import { syncUserData, userSyncStatus } from '@/lib/user-sync';
import { useAuth } from './auth';

const initial: ReturnType<typeof userSyncStatus.snapshot> = { ready: false, running: false, pending: 0, blocked: 0 };
export function UserSyncControl() {
  const { verified } = useAuth(), state = useSyncExternalStore(userSyncStatus.subscribe, userSyncStatus.snapshot, () => initial);
  if (!verified) return null;
  const label = state.running ? '正在同步…' : state.blocked ? '部分资料待同步' : state.error ? '同步待重试' : state.lastSuccess ? '数据已同步' : '连接同步服务';
  return <button type="button" className="user-sync-control" onClick={() => { void syncUserData().catch(() => {}); }} disabled={state.running} title={`${state.error || '关注、观看历史和进度自动双向同步'}${state.pending ? ` · ${state.pending} 项待同步` : ''}${state.lastSuccess ? ` · 最近同步 ${new Date(state.lastSuccess).toLocaleString('zh-CN')}` : ''}`}><span>{label}</span><small>{state.blocked ? '异常记录保留本机，其余资料正常同步' : state.error ? '本地操作已保留，点击重试' : '关注 · 历史 · 进度'}</small></button>;
}
