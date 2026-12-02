'use client';

import { useEffect, useState, type Ref } from 'react';
import { formatCacheBytes } from '@/lib/video-cache-groups';
import type { ProfileCleanupGroup, ProfileCleanupItem, ProfileCleanupResult } from '@/lib/profile-cleanup';
import { SectionTitle } from './settings-shared';
import { useDesktopMedia } from './use-desktop-media';

const labels: Record<ProfileCleanupGroup, string> = {
  runtime: '旧版运行文件',
  browser: '浏览器代码与图形缓存',
  duplicates: '临时日志与锁文件副本',
  legacyBackups: '旧式升级文件夹备份',
  legacyHghub: '旧模块资料',
};

export function ProfileCleanupPanel({ scanButtonRef }: { scanButtonRef: Ref<HTMLButtonElement> }) {
  const desktopMedia = useDesktopMedia();
  const [items, setItems] = useState<ProfileCleanupItem[] | null>(null);
  const [selected, setSelected] = useState<ProfileCleanupGroup[]>([]);
  const [last, setLast] = useState<ProfileCleanupResult | null>(null);
  const [phase, setPhase] = useState<'scanning' | 'restarting'>();
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void window.libreTVDesktop?.profileCleanupStatus?.().then(result => { if (!cancelled) setLast(result); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const scan = async () => {
    setPhase('scanning');
    setError('');
    try {
      const found = await window.libreTVDesktop!.profileCleanupScan();
      setItems(found);
      setSelected(found.filter(item => item.count && item.id !== 'legacyBackups' && item.id !== 'legacyHghub').map(item => item.id));
    } catch { setError('无法扫描配置目录，请稍后重试。'); }
    finally { setPhase(undefined); }
  };

  const clean = async () => {
    setPhase('restarting');
    setError('');
    try { await window.libreTVDesktop!.profileCleanupRun(selected); }
    catch (cause) {
      setPhase(undefined);
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '配置目录清理未能开始。');
    }
  };

  if (!desktopMedia || !window.libreTVDesktop?.profileCleanupScan) return null;
  const bytes = items?.filter(item => selected.includes(item.id)).reduce((sum, item) => sum + item.bytes, 0) || 0;
  const available = items?.some(item => item.count);
  return <section className="profile-location-panel" aria-label="清理配置目录">
    <SectionTitle title="清理配置目录" />
    <p className="profile-location-help">清理完成后 YYTV 可正常运行，继续使用当前配置、登录、关注和进度。当前版本和回滚版本的运行文件会保留。</p>
    <button ref={scanButtonRef} type="button" className="btn-ghost text-sm" disabled={!!phase} onClick={() => void scan()}>
      {phase === 'scanning' ? '正在扫描…' : items ? '重新扫描' : '扫描可清理项'}
    </button>
    {items && (available ? <>
      <ul className="profile-cleanup-items" aria-label="可清理项">
        {items.filter(item => item.count).map(item => <li key={item.id}>
          <label className="profile-cleanup-item">
            <input type="checkbox" checked={selected.includes(item.id)} disabled={!!phase} onChange={event => setSelected(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))} />
            <span>{labels[item.id]}<small>{item.count} 项</small></span>
            <span className="profile-cleanup-size">{item.bytes ? formatCacheBytes(item.bytes) : '未占本机空间'}</span>
          </label>
        </li>)}
      </ul>
      <p className="profile-location-help">所选项目的本机占用约 {formatCacheBytes(bytes)}。iCloud 目录中的删除会同步。</p>
      <button type="button" className="btn-primary text-sm" disabled={!selected.length || !!phase} onClick={() => void clean()}>
        {phase === 'restarting' ? '正在保存，即将重启…' : '清理所选并重启'}
      </button>
    </> : <p role="status" className="profile-location-help">没有可清理的项目。</p>)}
    {last?.error && <p role="status" className="profile-location-help">{last.error}</p>}
    {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
  </section>;
}
