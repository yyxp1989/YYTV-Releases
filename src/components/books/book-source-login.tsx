'use client';
import { useEffect, useRef, useState } from 'react';
import { sourceFingerprint } from '@/lib/books/source-health';
import { libraryDB } from '@/lib/books/storage';
import type { BookSource, BookSourceHealth } from '@/lib/books/types';
import type { BookLoginStatus } from '@/lib/books/source-login';

export function BookSourceLogin({ source, health, disabled, onSaved }: { source: BookSource; health?: BookSourceHealth; disabled: boolean; onSaved: (source: BookSource) => Promise<void> }) {
  const [available, setAvailable] = useState(false), [status, setStatus] = useState<BookLoginStatus>(), [opening, setOpening] = useState(false), [error, setError] = useState('');
  const live = useRef(true), pending = useRef(false), fingerprint = sourceFingerprint(source);
  useEffect(() => {
    live.current = true; const desktop = window.libreTVDesktop; setAvailable(!!desktop?.bookLoginOpen);
    if (desktop?.bookLoginStatus) void desktop.bookLoginStatus(source).then(value => { if (live.current) setStatus(value); }).catch(() => {});
    return () => { live.current = false; if (pending.current) void desktop?.bookLoginCancel(source.id).catch(() => {}); };
    // Rules identify the saved session; enablement and priority do not change it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id, fingerprint]);
  useEffect(() => {
    if (!status?.hasSession || !status.expiresAt) return;
    let current = true, timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const remaining = status.expiresAt! - Date.now();
      if (remaining > 0) { timer = setTimeout(refresh, Math.min(remaining, 2147483647)); return; }
      void window.libreTVDesktop?.bookLoginStatus(source).then(value => { if (!current) return; setStatus(value); if (!value.hasSession) setError('网站会话已到期，需要时请重新登录。'); }).catch(() => {});
    };
    refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [status, source]);
  const needsLogin = health?.steps.some(step => step.code === 'login');
  const login = async () => {
    const desktop = window.libreTVDesktop; if (!desktop || pending.current) return;
    pending.current = true; setOpening(true); setError('');
    try {
      const result = await desktop.bookLoginOpen(source); if (!live.current) return;
      if (result.error) throw new Error(result.error);
      const current = await libraryDB.sources.get(source.id);
      if (!current || sourceFingerprint(current) !== fingerprint) { await desktop.bookLoginClear(source); return; }
      setStatus(result);
      if (!result.cancelled && result.hasSession) { await onSaved(current); if (live.current) window.dispatchEvent(new CustomEvent('yytv:book-verified', { detail: { sourceId: current.id } })); }
      else setError('未取得网站会话，保留原有阅读资料。需要登录时请完成登录后再关闭窗口。');
    } catch { if (live.current) setError('网站登录未完成或会话未能保存，请重试。'); }
    finally { pending.current = false; if (live.current) setOpening(false); }
  };
  const clear = async () => {
    if (!window.libreTVDesktop || opening) return; setError(''); setOpening(true);
    try { const value = await window.libreTVDesktop.bookLoginClear(source); await libraryDB.sourceHealth.delete(source.id); if (live.current) setStatus(value); }
    catch { if (live.current) setError('网站会话未能清除，请重试。'); }
    finally { if (live.current) setOpening(false); }
  };
  if (!available) return needsLogin ? <p className="book-login-note">此来源需要网站登录，请在 Mac App 的书源管理中处理。</p> : null;
  return <div className="book-source-login">
    <div className="book-inline-actions"><button type="button" className={needsLogin ? 'btn-primary' : 'btn-ghost'} disabled={disabled || opening} onClick={() => void login()}>{opening ? '正在处理网站会话…' : status?.hasSession ? '重新登录' : '登录网站'}</button>{status?.hasSession && <button type="button" className="btn-ghost" disabled={disabled || opening} onClick={() => void clear()}>清除登录态</button>}<span className="book-muted" role="status">{needsLogin ? '需要登录或会话已失效' : status?.hasSession ? '网站会话已保存' : ''}</span></div>
    <p className="book-login-note">{opening ? '请在独立窗口完成网站登录，关闭窗口后自动保存会话并重新测活。' : '支持同站网页 Cookie 登录；脚本登录、图片解密等规则仍需分别适配。'}</p>
    {error && <p className="book-error" role="alert">{error}</p>}
  </div>;
}
