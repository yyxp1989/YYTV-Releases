'use client';

/* eslint-disable @next/next/no-img-element -- 图形验证码是服务端返回的 base64 GIF。 */

import { useEffect, useState } from 'react';
import { api, type JavDbAddAccountResult } from '@/lib/client-api';
import { Icon } from './icon';

/** 添加 JavDB 账号：与 App 登录一致，用户名/密码 + 图形验证码，确认后立即登录 APP-API。 */
export function JavDbAddAccountModal({ onClose, onAdded, disabled }: {
  onClose: () => void;
  onAdded: (result: JavDbAddAccountResult) => void;
  disabled?: boolean;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<{ key: string; image: string; type: string }>();
  const [captchaCode, setCaptchaCode] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaError, setCaptchaError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();

  const loadCaptcha = async () => {
    setCaptchaLoading(true);
    setCaptcha(undefined);
    setCaptchaCode('');
    setCaptchaError(undefined);
    try {
      const value = await api.javdbAppCaptcha();
      setCaptcha({ key: value.captchaKey, image: value.image, type: value.captchaType || 'image' });
    } catch {
      setCaptchaError('验证码刷新失败，请稍后重试。');
    } finally { setCaptchaLoading(false); }
  };
  useEffect(() => { void loadCaptcha(); }, []);

  const submit = async () => {
    if (pending || disabled || captchaLoading || !captcha) return;
    if (!username.trim() || !password) { setMessage({ text: '请输入账号和密码。', error: true }); return; }
    if (!captchaCode.trim()) { setMessage({ text: '请输入图形验证码。', error: true }); return; }
    setPending(true);
    setMessage(undefined);
    try {
      const result = await api.javdbAddAccount(username.trim(), password, undefined,
        { code: captchaCode.trim(), key: captcha.key });
      if (result.error) {
        setMessage({ text: result.error, error: true });
        void loadCaptcha();
        return;
      }
      onAdded(result);
      onClose();
    } catch (error) {
      const text = error instanceof Error ? error.message : '添加失败';
      setMessage({ text, error: true });
      void loadCaptcha();
    } finally { setPending(false); }
  };

  return <div className="cache-modal-backdrop" onClick={event => { if (event.target === event.currentTarget && !pending) onClose(); }}>
    <section className="cache-modal adult-account-modal" role="dialog" aria-modal="true" aria-labelledby="javdb-account-title"
      onKeyDown={event => { if (event.key === 'Escape' && !pending) { event.stopPropagation(); onClose(); } }}>
      <header className="cache-modal-header">
        <h2 id="javdb-account-title">添加 JavDB 账号</h2>
        <button type="button" aria-label="关闭添加账号" disabled={pending} onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="adult-settings-content">
        <label><span>账号</span><input className="input" value={username} autoComplete="username" autoFocus
          disabled={pending} onChange={event => setUsername(event.target.value)} placeholder="JavDB 用户名或邮箱" /></label>
        <label><span>密码</span><input className="input" type="password" value={password} autoComplete="current-password"
          disabled={pending} onChange={event => setPassword(event.target.value)} placeholder="JavDB 密码" /></label>
        <label><span>图形验证码</span>
          <div className="adult-account-captcha">
            {captcha
              ? <img alt="图形验证码" width={120} height={40}
                  src={`data:${captcha.type === 'image' ? 'image/gif' : 'image/png'};base64,${captcha.image}`} />
              : <span className="text-muted">{captchaLoading ? '正在获取验证码…' : '验证码暂不可用'}</span>}
            <button type="button" className="btn-ghost btn-sm" disabled={pending || captchaLoading} onClick={() => void loadCaptcha()}>
              {captchaLoading ? '正在刷新…' : '换一张'}
            </button>
          </div>
          <input className="input" value={captchaCode} disabled={pending || captchaLoading || !captcha}
            onChange={event => setCaptchaCode(event.target.value)} placeholder="输入图片中的字符" />
        </label>
        <p>与 App 登录一致：先取图形验证码，再提交账号、密码和验证码；确认后立即登录 APP-API。</p>
        {captchaError && <p role="alert">{captchaError}</p>}
        {message && <p role="alert">{message.text}</p>}
        <div className="adult-account-actions">
          <button type="button" className="btn-primary" disabled={disabled || pending || captchaLoading || !captcha} onClick={() => void submit()}>
            {pending ? '正在登录…' : '确认添加并登录'}
          </button>
          <button type="button" className="btn-ghost" disabled={pending} onClick={onClose}>取消</button>
        </div>
      </div>
    </section>
  </div>;
}
