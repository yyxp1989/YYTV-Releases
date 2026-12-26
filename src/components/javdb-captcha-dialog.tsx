'use client';

/* eslint-disable @next/next/no-img-element -- 验证码是服务端返回的 base64 GIF。 */

import { useEffect, useState } from 'react';
import { api } from '@/lib/client-api';
import { Icon } from './icon';

/** 已有账号的验证码登录：点击图片或“换一张”刷新，提交后由调用方完成登录。 */
export function JavDbCaptchaDialog({ username, onClose, onLogin }: {
  username: string;
  onClose: () => void;
  onLogin: (captcha?: { code: string; key: string }) => Promise<void>;
}) {
  const [captcha, setCaptcha] = useState<{ key: string; image: string; type: string }>();
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const load = async (clearError = true) => {
    setLoading(true);
    setCaptcha(undefined);
    setCode('');
    try {
      const value = await api.javdbAppCaptcha();
      setCaptcha({ key: value.captchaKey, image: value.image, type: value.captchaType || 'image' });
      if (clearError) setError(undefined);
    } catch {
      setError('验证码刷新失败，请稍后重试。');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const submit = async () => {
    if (pending || loading || !captcha) return;
    if (!code.trim()) { setError('请输入图形验证码。'); return; }
    setPending(true);
    setError(undefined);
    try {
      await onLogin({ code: code.trim(), key: captcha.key });
      onClose();
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : '登录失败';
      setError(text);
      void load(false);
    } finally { setPending(false); }
  };

  return <div className="cache-modal-backdrop" onClick={event => { if (event.target === event.currentTarget && !pending) onClose(); }}>
    <section className="cache-modal adult-account-modal" role="dialog" aria-modal="true" aria-labelledby="javdb-captcha-title"
      onKeyDown={event => { if (event.key === 'Escape' && !pending) { event.stopPropagation(); onClose(); } }}>
      <header className="cache-modal-header">
        <h2 id="javdb-captcha-title" className="javdb-login-title">登入 {username}</h2>
        <button type="button" aria-label="关闭登录" disabled={pending} onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="adult-settings-content">
        <div className="adult-account-captcha">
          {captcha
            ? <button type="button" className="javdb-captcha-image" title="点击刷新验证码" disabled={pending}
                onClick={() => void load()} aria-label="刷新验证码">
                <img alt="图形验证码" width={120} height={40}
                  src={`data:${captcha.type === 'image' ? 'image/gif' : 'image/png'};base64,${captcha.image}`} />
              </button>
            : <span className="text-muted">{loading ? '正在获取验证码…' : '验证码暂不可用'}</span>}
          <button type="button" className="btn-ghost btn-sm" disabled={pending || loading} onClick={() => void load()}>
            {loading ? '正在刷新…' : '换一张'}
          </button>
        </div>
        <label><span>图形验证码</span><input className="input" value={code} autoFocus disabled={pending || loading || !captcha}
          onChange={event => setCode(event.target.value)} placeholder="输入图片中的字符" /></label>
        {error && <p role="alert">{error}</p>}
        <div className="adult-account-actions">
          <button type="button" className="btn-primary" disabled={pending || loading || !captcha} onClick={() => void submit()}>
            {pending ? '正在登录…' : '确认登录'}
          </button>
          <button type="button" className="btn-ghost" disabled={pending} onClick={onClose}>取消</button>
        </div>
      </div>
    </section>
  </div>;
}
