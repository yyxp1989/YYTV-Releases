'use client';
import { useEffect, useState } from 'react';
import { SectionTitle } from './settings-shared';
import { formatCacheBytes } from '@/lib/video-cache-groups';
export function HttpCachePanel() {
  const [status, setStatus] = useState<Awaited<ReturnType<NonNullable<Window['libreTVDesktop']>['httpCacheStatus']>> | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { void window.libreTVDesktop?.httpCacheStatus().then(setStatus).catch(() => setError('无法统计 HTTP 缓存')); }, []);
  const clear = async (days: 7 | 30 | 'all') => {
    const desktop = window.libreTVDesktop; if (!desktop || busy) return;
    setBusy(true); setError('');
    try { const result = await desktop.httpCacheClear(days); if (!result.restarting) setStatus(await desktop.httpCacheStatus()); }
    catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '缓存清理失败'); }
    finally { setBusy(false); }
  };
  if (!status && !error) return null;
  return <section className="profile-location-panel" aria-label="HTTP 缓存管理"><SectionTitle title="HTTP 缓存" /><p className="profile-location-label">当前占用 {status ? formatCacheBytes(status.bytes) : '…'}</p><p className="profile-location-help">封面图片与网页请求的临时缓存。App 不设置容量上限。按缓存写入时间清理旧内容时，会先保存进度并重启；完全清理立即生效。</p><div className="book-inline-actions"><button className="btn-ghost" disabled={busy} onClick={() => void clear(7)}>清理 7 天前并重启</button><button className="btn-ghost" disabled={busy} onClick={() => void clear(30)}>清理 30 天前并重启</button><button className="btn-ghost" disabled={busy} onClick={() => void clear('all')}>完全清理</button></div><p className="profile-location-help">保留登录、配置、关注与进度，以及独立管理的视频、书籍和漫画缓存。</p>{busy && <p role="status">正在保存与清理…</p>}{status?.last && <p role="status" className="book-muted">{status.last.error || `最近清理：${new Date(status.last.at).toLocaleString('zh-CN')} · ${formatCacheBytes(status.last.bytes || 0)}`}</p>}{error && <p role="alert" className="book-error">{error}</p>}</section>;
}
