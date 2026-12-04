'use client';

import { useEffect, useRef, useState } from 'react';
import { lockBodyScroll } from '@/lib/body-scroll-lock';
import { useFocusTrap } from './use-focus-trap';
import type { BookLoginStatus } from '@/lib/books/source-login';
import { Icon } from './icon';
import { JavDbAppSettings } from './javdb-app-settings';

export function JavDbLoginSettings({ loginRequired, onChanged }: {
  loginRequired: boolean;
  onChanged: (signedIn: boolean) => void;
}) {
  const [available, setAvailable] = useState(false);
  const [status, setStatus] = useState<BookLoginStatus>();
  const [pending, setPending] = useState<'open' | 'clear' | 'import'>();
  const [message, setMessage] = useState('');
  const running = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop?.javDbLogin) return;
    mounted.current = true;
    setAvailable(true);
    return () => {
      mounted.current = false;
      if (running.current) void desktop.javDbLogin('cancel').catch(() => {});
    };
  }, []);
  useEffect(() => {
    const desktop = window.libreTVDesktop;
    if (!desktop?.javDbLogin) return;
    let current = true;
    void desktop.javDbLogin('status').then(value => { if (current && !running.current) setStatus(value); })
      .catch(() => { if (current && !running.current) setMessage('暂时无法读取登录状态。'); });
    return () => { current = false; };
  }, [loginRequired]);

  if (!available) return null;

  const run = async (action: 'open' | 'clear' | 'import') => {
    const desktop = window.libreTVDesktop;
    if (running.current || !desktop?.javDbLogin) return;
    running.current = true;
    setPending(action);
    setMessage('');
    try {
      const result = await desktop.javDbLogin(action);
      if (!mounted.current) return;
      if (result.error) { setMessage(result.error); return; }
      if (result.cancelled && (action === 'import' || action === 'open')) return;
      if (action !== 'clear' && !result.hasSession) {
        setMessage(action === 'open' ? '尚未确认登录成功。若网页无法打开，可用系统浏览器登录后导入会话。'
          : '此会话未通过 JavDB 登录检查，请确认会话仍然有效。');
        return;
      }
      setStatus(result);
      onChanged(result.hasSession);
      if (action === 'clear') setMessage('已清除本机 JavDB 会话。');
    } catch {
      if (mounted.current) setMessage('暂时无法处理 JavDB 登录，请稍后重试。');
    } finally {
      running.current = false;
      if (mounted.current) setPending(undefined);
    }
  };

  return <section className="adult-settings-javdb" aria-label="JavDB 登录">
    <div className="adult-settings-javdb-heading">
      <h3>JavDB 登录</h3>
      <span role="status">{status?.hasSession && !loginRequired ? '已登录' : status || loginRequired ? '未登录' : '正在检查…'}</span>
    </div>
    <p>{pending === 'open' ? '请在 JavDB 窗口完成登录和验证码，再点击「保存会话」。' : '登录后可补全需要账号的 JavDB 资料。'}</p>
    <div className="adult-settings-javdb-actions">
      <button type="button" className="btn-ghost" disabled={!!pending}
        onClick={() => void run('open')}>{status?.hasSession && !loginRequired ? '重新登录' : '登录 JavDB'}</button>
      <button type="button" className="btn-ghost" disabled={!!pending} onClick={() => {
        void window.libreTVDesktop?.javDbLogin('browser').catch(() => setMessage('无法打开系统浏览器。'));
      }}>在浏览器登录</button>
      <button type="button" className="btn-ghost" disabled={!!pending} onClick={() => void run('import')}>导入会话</button>
      {status?.hasSession && !loginRequired && <button type="button" className="btn-ghost" disabled={!!pending}
        onClick={() => void run('clear')}>清除会话</button>}
    </div>
    {message && <p role="status">{message}</p>}
  </section>;
}

export function JavDbLoginPrompt({ forRank = false, forBatch = false, chain = 'web', onChanged, onClose }: {
  forRank?: boolean;
  forBatch?: boolean;
  chain?: 'web' | 'app';
  onChanged: (signedIn: boolean) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useFocusTrap(true, panel);
  useEffect(() => lockBodyScroll(), []);
  return <div className="cache-modal-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={panel} className="cache-modal adult-settings-modal" role="dialog" aria-modal="true" tabIndex={-1}
      aria-labelledby="javdb-prompt-title" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
      }}>
      <header className="cache-modal-header">
        <h2 id="javdb-prompt-title">{chain === 'app' ? '登录 APP-API 后继续' : forRank ? '登录后查看榜单' : forBatch ? '登录后执行一键补全' : '登录后继续自动补全'}</h2>
        {forRank || forBatch
          ? <button type="button" aria-label="关闭登录提示" onClick={onClose}><Icon name="close" /></button>
          : <button type="button" className="btn-ghost" onClick={onClose}>稍后</button>}
      </header>
      <div className="adult-settings-content">
        {!forRank && !forBatch && <p>影片补全任务已暂停，登录 JavDB 后会自动继续。</p>}
        {chain === 'app'
          ? <JavDbAppSettings onChanged={signedIn => { onChanged(signedIn); if (signedIn) onClose(); }} />
          : <JavDbLoginSettings loginRequired onChanged={signedIn => {
            onChanged(signedIn);
            if (signedIn) onClose();
          }} />}
      </div>
    </section>
  </div>;
}
