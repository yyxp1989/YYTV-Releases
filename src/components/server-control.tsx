'use client';
import { lockBodyScroll } from '@/lib/body-scroll-lock';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LAN_CATEGORY_OPTIONS, type LanServerOptions, type LanServerStatus } from '@/lib/lan-server';
import { copyToClipboard } from '@/lib/clipboard';
import { Icon } from './icon';
import { useFocusTrap } from './use-focus-trap';
import { useToast } from './toast';

export function ServerControl({ menu = false, onOpen }: { menu?: boolean; onOpen?: () => void } = {}) {
  const [status, setStatus] = useState<LanServerStatus | null>(null), [open, setOpen] = useState(false);
  useEffect(() => {
    const desktop = window.libreTVDesktop; if (!desktop) return;
    let cancelled = false;
    const refresh = () => void desktop.serverStatus().then(value => { if (!cancelled) setStatus(value); }).catch(() => {});
    refresh(); const timer = setInterval(refresh, open ? 2000 : 10000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [open]);
  if (!status) return null;
  const label = `局域网服务器 · ${status.running ? '运行中' : '未启用'}`;
  return <><button type="button" className={`${menu ? 'topbar-menu-action' : 'server-nav'}${status.running ? ' is-running' : ''}`}
    aria-label={label} data-tooltip={menu ? undefined : label} aria-haspopup="dialog" onClick={() => { onOpen?.(); setOpen(true); }}>
    <Icon name="server" />{menu && '局域网服务器'}{status.running && <span className="server-nav-dot" aria-hidden="true" />}
  </button>
    {open && createPortal(<ServerPanel initial={status} onStatus={setStatus} onClose={() => setOpen(false)} />, document.body)}
  </>;
}

function ServerPanel({ initial, onStatus, onClose }: { initial: LanServerStatus; onStatus: (status: LanServerStatus) => void; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null), { toast } = useToast();
  const [status, setStatus] = useState(initial), [port, setPort] = useState(String(initial.port)), [autoStart, setAutoStart] = useState(initial.autoStart);
  const [categories, setCategories] = useState(initial.categories);
  const [passwordEnabled, setPasswordEnabled] = useState(initial.passwordRequired), [password, setPassword] = useState(''), [busy, setBusy] = useState(''), [error, setError] = useState(initial.error);
  useFocusTrap(true, panel);
  useEffect(() => lockBodyScroll(), []);
  useEffect(() => {
    setStatus(initial);
  }, [initial]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close);
  }, [busy, onClose]);
  const commit = async (action: 'start' | 'save' | 'stop') => {
    const desktop = window.libreTVDesktop; if (!desktop || busy) return;
    setError('');
    const options: LanServerOptions = { port: Number(port), autoStart, categories, password: passwordEnabled ? password || undefined : '' };
    if (action !== 'stop') {
      if (!/^\d+$/.test(port) || !Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) { setError('端口须为 1024—65535 的整数'); return; }
      if (passwordEnabled && ((!password && !status.passwordRequired) || (password && password.length < 4))) { setError('请输入至少 4 个字符的访问密码'); return; }
    }
    setBusy(action);
    try {
      const next = await (action === 'stop' ? desktop.serverStop() : action === 'save' ? desktop.serverSave(options) : desktop.serverStart(options));
      setStatus(next); onStatus(next); setPort(String(next.port)); setAutoStart(next.autoStart); setCategories(next.categories); setPasswordEnabled(next.passwordRequired); setPassword('');
      toast(action === 'start' ? '局域网服务器已启用' : action === 'stop' ? '局域网服务器已停止' : '服务器设置已保存', 'success');
    } catch (reason) { setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作未完成，请重试'); }
    finally { setBusy(''); }
  };
  const copy = async (url: string) => { toast(await copyToClipboard(url) ? '访问地址已复制' : '复制失败，请手动选择地址复制', 'info'); };
  return <div className="cache-modal-backdrop server-backdrop" onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={panel} role="dialog" aria-modal="true" aria-label="局域网服务器" aria-describedby="lan-server-description" className="cache-modal server-modal" tabIndex={-1}>
      <header className="cache-modal-header"><div><h2><Icon name="server" className="w-6 h-6" />局域网服务器</h2><p id="lan-server-description">让同一局域网的手机、平板和电脑通过浏览器访问 YYTV。</p></div><button type="button" disabled={!!busy} aria-label="关闭服务器设置" onClick={onClose}><Icon name="close" /></button></header>
      <div className="server-modal-body">
        <div className={`server-state${status.running ? ' is-running' : ''}`} role="status"><span />{status.running ? '服务器运行中' : '服务器未启用'}<small>HTTP</small></div>
        <form id="lan-server-form" onSubmit={event => { event.preventDefault(); void commit('start'); }}>
          <fieldset disabled={status.running || !!busy}>
            <label className="server-field" htmlFor="lan-server-port">访问端口<input id="lan-server-port" aria-label="访问端口" aria-describedby="lan-server-port-help" className="input" type="number" inputMode="numeric" min={1024} max={65535} step={1} value={port} onChange={event => setPort(event.target.value)} /><small id="lan-server-port-help">默认 8080，可设置 1024—65535。</small></label>
            <label className="server-check"><input type="checkbox" checked={passwordEnabled} onChange={event => setPasswordEnabled(event.target.checked)} />设置访问密码<span>可选</span></label>
            {passwordEnabled && <label className="server-field server-password" htmlFor="lan-server-password">访问密码<input id="lan-server-password" aria-label="访问密码" aria-describedby="lan-server-password-help" type="password" className="input" autoComplete="new-password" minLength={password || !status.passwordRequired ? 4 : undefined} maxLength={128} placeholder={status.passwordRequired ? '已设置，留空保留原密码' : '至少 4 个字符'} value={password} onChange={event => setPassword(event.target.value)} /><small id="lan-server-password-help">仅用于局域网浏览器，App 仍自动进入。</small></label>}
            <label className="server-check"><input type="checkbox" checked={autoStart} onChange={event => setAutoStart(event.target.checked)} />下次打开 App 时自动启用</label>
            <fieldset className="server-categories">
              <legend>网页显示栏目</legend>
              <div className="server-category-options">
                {LAN_CATEGORY_OPTIONS.map(([category, label]) => <label className="server-check" key={category}>
                  <input type="checkbox" checked={categories.includes(category)} onChange={event => {
                    const checked = event.target.checked;
                    setCategories(current => checked ? [...current, category] : current.filter(item => item !== category));
                  }} />{label}
                </label>)}
              </div>
              <small>短片通过官网播放。</small>
            </fieldset>
          </fieldset>
        </form>
        {status.running && <div className="server-addresses"><h3>浏览器访问地址</h3>{status.urls.length ? status.urls.map(url => <div className="server-address" key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a><button type="button" aria-label={`复制地址 ${url}`} title="复制地址" onClick={() => void copy(url)}><Icon name="link" className="w-4 h-4" />复制</button></div>) : <p>暂未获取到局域网 IPv4 地址，请连接 Wi-Fi 或有线网络。</p>}<p className="server-local-address">本机测试：<a href={status.localUrl} target="_blank" rel="noreferrer">{status.localUrl}</a></p></div>}
        <p className="server-note">{status.running ? '修改设置前请先停止服务器。' : '保存设置不会立即启用服务。'}Mac 与访问设备需连接同一局域网，App 退出或 Mac 休眠后服务不可用。关注、观看历史和播放进度与 Mac 双向同步；偏好设置由各设备单独保存。</p>
        {error && <p role="alert" className="server-error">{error}</p>}
      </div>
      <footer className="cache-modal-footer server-modal-footer"><p>{status.running ? `${status.passwordRequired ? '已设置访问密码' : '无需访问密码'} · 端口 ${status.port}` : '默认关闭，由你决定何时启用'}</p><div>{status.running ? <button type="button" className="btn-ghost" disabled={!!busy} onClick={() => void commit('stop')}>{busy ? '正在停止…' : '停止服务器'}</button> : <><button type="button" className="btn-ghost" disabled={!!busy} onClick={() => void commit('save')}>{busy === 'save' ? '保存中…' : '保存设置'}</button><button type="submit" form="lan-server-form" className="server-primary" disabled={!!busy}>{busy === 'start' ? '正在启用…' : '启用服务器'}</button></>}</div></footer>
    </section>
  </div>;
}
