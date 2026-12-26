'use client';
import { lockBodyScroll } from '@/lib/body-scroll-lock';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { AppUpdateStatus } from '@/lib/app-update';
import { Icon } from './icon';
import { useFocusTrap } from './use-focus-trap';

let snapshot: AppUpdateStatus | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const publish = (value: AppUpdateStatus) => { snapshot = value; for (const listener of listeners) listener(); };
const getSnapshot = () => snapshot, getServerSnapshot = () => null;
const OPEN = 'yytv:open-update';
const busyPhases = new Set(['downloading', 'verifying', 'preparing', 'installing']);
const labels: Record<AppUpdateStatus['phase'], string> = { idle: '检查新版 YYTV', checking: '正在检查更新…', current: '已是最新版本', available: '发现新版本', downloading: '正在下载更新…', verifying: '正在校验更新…', preparing: '正在保存观看资料…', installing: '正在安装并重启…', updated: '更新成功', error: '更新暂未完成' };
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function UpdateNav({ menu = false, onOpen }: { menu?: boolean; onOpen?: () => void } = {}) {
  const status = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  if (!status) return null;
  const available = Boolean(status.version), busy = busyPhases.has(status.phase) || status.phase === 'checking';
  const label = status.phase === 'downloading'
    ? `正在下载 YYTV ${status.version}，${Math.min(100, Math.floor(status.downloaded / Math.max(1, status.total) * 100))}%`
    : busy ? labels[status.phase] : available ? `发现新版 YYTV ${status.version}，点击更新` : '检查 YYTV 更新';
  return <button type="button" className={`${menu ? 'topbar-menu-action' : 'update-nav'}${available ? ' has-update' : ''}`}
    data-tooltip={menu ? undefined : label} aria-label={label} aria-haspopup="dialog" onClick={() => { onOpen?.(); window.dispatchEvent(new Event(OPEN)); }}>
    <Icon name="update" className="w-5 h-5" />
    {menu && '应用更新'}
    {available && <span className="update-nav-dot" aria-hidden="true" />}
  </button>;
}

export function AppUpdateManager() {
  const status = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [open, setOpen] = useState(false), [error, setError] = useState('');
  const panel = useRef<HTMLElement>(null);
  const alertedAt = useRef<number>(undefined);
  const critical = status?.phase === 'preparing' || status?.phase === 'installing';
  useFocusTrap(open, panel);
  useEffect(() => {
    const desktop = window.libreTVDesktop; if (!desktop?.updateStatus) return;
    let cancelled = false, receivedStatus = false;
    const receive = (value: AppUpdateStatus) => {
      publish(value);
      if (value.checkConnectionError && value.checkedAt !== alertedAt.current) {
        alertedAt.current = value.checkedAt;
        setError('');
        setOpen(true);
      }
    };
    const stop = desktop.onUpdateStatus(value => { receivedStatus = true; receive(value); });
    void desktop.updateStatus().then(value => { if (!cancelled && !receivedStatus) receive(value); }).catch(() => {});
    const show = () => {
      setError('');
      setOpen(true);
      if (snapshot && !busyPhases.has(snapshot.phase) && snapshot.phase !== 'available') {
        void desktop.updateCheck().catch(() => setError('暂时无法检查更新，请稍后重试。'));
      }
    };
    const stopOpen = desktop.onUpdateOpen(show);
    window.addEventListener(OPEN, show);
    return () => { cancelled = true; stop(); stopOpen(); window.removeEventListener(OPEN, show); };
  }, []);
  useEffect(() => {
    if (!open) return;
    const unlockScroll = lockBodyScroll();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); if (!critical) setOpen(false); }
      if (event.key === 'Tab') {
        const nodes = [...(panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]), summary, a[href], [tabindex="0"]') || [])].filter(node => node.getClientRects().length > 0);
        event.preventDefault(); event.stopImmediatePropagation();
        const current = nodes.indexOf(document.activeElement as HTMLElement);
        (nodes[(current + (event.shiftKey ? nodes.length - 1 : 1)) % nodes.length] || panel.current)?.focus();
      }
    };
    // A native-menu update can open over an existing settings drawer; keep its key handlers underneath.
    window.addEventListener('keydown', keys, true);
    return () => { unlockScroll(); window.removeEventListener('keydown', keys, true); };
  }, [open, critical]);
  if (!status) return null;
  const busy = busyPhases.has(status.phase);
  const available = Boolean(status.version);
  const offer = status.phase === 'available' && available;
  const percent = Math.min(100, Math.floor(status.downloaded / Math.max(1, status.total) * 100));
  const groups = available ? status.noteGroups ?? [] : [];
  const latest = groups.find(group => group.version === status.version);
  const showGroup = (group: typeof groups[number]) => <section key={group.version}>
    <h4>v{group.version}{group.date && <time dateTime={group.date}>{group.date}</time>}</h4>
    <UpdateNotes lines={group.lines} />
  </section>;
  const message = status.checkConnectionError || status.message;
  const act = async (operation: 'updateCheck' | 'updateInstall' | 'updateCancel' | 'updateDismiss') => {
    setError('');
    try { await window.libreTVDesktop?.[operation](); }
    catch {
      setError(operation === 'updateInstall' ? '暂时无法开始安装，请重新检查更新后再试。' : '暂时无法完成，请稍后重试。');
    }
  };
  return createPortal(<>
    {status.prompt && ['updated', 'error'].includes(status.phase) && !open && (
      <aside className="update-notice" aria-label="YYTV 更新结果">
        <div role="status">
          <strong>{status.phase === 'updated' ? 'YYTV 已更新' : '更新暂未完成'}</strong>
          <p>{status.message}</p>
        </div>
        <div className="update-notice-actions">
          <button type="button" className="btn-ghost" onClick={() => void act('updateDismiss')}>知道了</button>
          {status.phase === 'error' && <button type="button" className="server-primary" onClick={() => setOpen(true)}>查看详情</button>}
        </div>
      </aside>
    )}
    {status.prompt && offer && !open && (
      <aside className="update-notice update-notice--available" aria-label="YYTV 升级提示">
        <div role="status" aria-atomic="true">
          <div className="update-notice-heading">
            <span className="update-emblem"><Icon name="update" /></span>
            <div>
              <strong>YYTV 有新版本</strong>
              <span className="update-notice-version">v{status.version}</span>
            </div>
          </div>
          <p>更新后保留配置和观看记录。</p>
        </div>
        <div className="update-notice-actions">
          <button type="button" className="server-primary" onClick={() => setOpen(true)}>查看更新<Icon name="chevronRight" /></button>
        </div>
      </aside>
    )}
    {open && (
      <div className="cache-modal-backdrop update-backdrop" onClick={event => { if (event.target === event.currentTarget && !critical) setOpen(false); }}>
        <section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="YYTV 应用更新" className="cache-modal update-modal">
          <header className="cache-modal-header">
            <div>
              <h2>YYTV 应用更新</h2>
              <p>当前版本 v{status.currentVersion}{available && !offer && ` → v${status.version}`}{!available && ' · Apple Silicon'}</p>
            </div>
            <button type="button" disabled={critical} aria-label="关闭更新窗口" onClick={() => setOpen(false)}><Icon name="close" /></button>
          </header>
          <div className="update-body">
            {offer ? (
              <div className="update-offer">
                <span className="update-emblem"><Icon name="update" /></span>
                <h3 role="status">发现新版本 <strong>v{status.version}</strong></h3>
              </div>
            ) : <h3 role="status">{status.checkConnectionError ? '无法检查更新' : labels[status.phase]}</h3>}
            {message && <p className={status.phase === 'error' || status.checkConnectionError ? 'update-error' : 'update-description'}
              role={status.phase === 'error' || status.checkConnectionError ? 'alert' : undefined}>{message}</p>}
            {status.phase === 'downloading' && (
              <div>
                <div className="update-progress" role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></div>
                <p className="update-transfer">{size(status.downloaded)} / {size(status.total)} · {percent}%</p>
              </div>
            )}
            {latest && groups.length === 1 ? <>
              <h4>本次更新</h4>
              <UpdateNotes lines={latest.lines} />
            </> : groups.slice(0, 3).map(showGroup)}
            {groups.length > 3 && (
              <details key={status.version} className="update-history">
                <summary>查看更多更新（{groups.length - 3} 个版本）</summary>
                {groups.slice(3).map(showGroup)}
              </details>
            )}
            {available && <p className="update-description">更新后继续使用当前资料目录。涉及资料格式变更时会创建回滚备份。</p>}
            {error && <p role="alert" className="update-error">{error}</p>}
            {status.checkedAt && <p className="update-checked">上次检查：{new Date(status.checkedAt).toLocaleString('zh-CN', { hour12: false })}</p>}
          </div>
          <footer className="cache-modal-footer">
            <p>{busy ? critical ? '请等待 App 自动重启' : '下载期间可继续观看' : available ? `更新包 ${size(status.total)}` : '从 YYTV 官方发行仓库检查更新'}</p>
            <div>
              {!busy && <button type="button" className="btn-ghost" disabled={status.phase === 'checking'} onClick={() => void act('updateCheck')}>重新检查</button>}
              {available && !busy && <button type="button" className="server-primary" onClick={() => void act('updateInstall')}>开始更新并自动安装</button>}
              {(status.phase === 'downloading' || status.phase === 'verifying') && <button type="button" className="btn-ghost" onClick={() => void act('updateCancel')}>取消更新</button>}
            </div>
          </footer>
        </section>
      </div>
    )}
  </>, document.body);
}

function UpdateNotes({ lines }: { lines: string[] }) {
  return <ul className="update-notes" role="list">{lines.map(line => <li key={line}>{line}</li>)}</ul>;
}
