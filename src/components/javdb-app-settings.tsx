'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/client-api';

interface Account { id: string; username: string; addedAt: number }

/** JavDB 账号库：支持多个账号；APP-API 自动登录用它们，网页登录预填第一个账号。 */
export function JavDbAppSettings({ onChanged, disabled }: {
  onChanged: (signedIn: boolean) => void;
  disabled?: boolean;
}) {
  const [accounts, setAccounts] = useState<Account[]>();
  const [status, setStatus] = useState<{ configured: boolean; username?: string; expiresAt?: number; signedOut?: true }>();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState<'add' | 'remove' | 'logout'>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();

  const load = async () => {
    const [list, app] = await Promise.allSettled([api.javdbAccounts(), api.javdbAppStatus()]);
    if (list.status === 'fulfilled') setAccounts(list.value.accounts);
    if (app.status === 'fulfilled') setStatus(app.value);
  };
  useEffect(() => { void load(); }, []);

  const add = async () => {
    if (pending || disabled) return;
    if (!username.trim() || !password) { setMessage({ text: '请输入账号和密码。', error: true }); return; }
    setPending('add');
    setMessage(undefined);
    try {
      const result = await api.javdbAddAccount(username.trim(), password);
      setAccounts(result.accounts);
      setPassword('');
      if (result.configured) setStatus({ configured: true, username: username.trim(), expiresAt: result.expiresAt });
      onChanged(result.configured);
      setMessage(result.error
        ? { text: `账号已保存；APP-API 登录失败：${result.error}`, error: true }
        : { text: '账号已添加，APP-API 已登录。' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '添加失败', error: true });
    } finally { setPending(undefined); }
  };

  const remove = async (id: string) => {
    if (pending) return;
    setPending('remove');
    try {
      const result = await api.javdbRemoveAccount(id);
      setAccounts(result.accounts);
      setMessage({ text: '账号已删除。' });
    } catch { setMessage({ text: '删除失败，请稍后重试。', error: true }); }
    finally { setPending(undefined); }
  };

  const logout = async () => {
    if (pending) return;
    setPending('logout');
    try {
      setStatus(await api.javdbAppLogout());
      onChanged(false);
      setMessage({ text: '已退出 APP-API，自动登录已暂停。' });
    } catch { setMessage({ text: '清除失败，请稍后重试。', error: true }); }
    finally { setPending(undefined); }
  };

  const configured = status?.configured ?? false;
  return <div className="adult-metadata-source-fields" role="group" aria-label="JAVDB 账号">
    <p>{configured
      ? `APP-API 已登录${status?.username ? '：' + status.username : ''}${status?.expiresAt ? '（' + new Date(status.expiresAt).toLocaleDateString('zh-CN') + ' 到期）' : ''}。`
      : status?.signedOut ? '已退出 APP-API。重新登录时，请输入账号和密码。' : 'APP-API 尚未登录。'}</p>
    {accounts?.length ? <ul aria-label="已保存账号">
      {accounts.map(account => <li key={account.id}>
        <span>{account.username}</span>
        <button type="button" className="btn-ghost btn-sm" disabled={!!pending || disabled}
          onClick={() => void remove(account.id)}>删除</button>
      </li>)}
    </ul> : <p role="status">{accounts ? '还没有保存账号。' : '正在读取账号…'}</p>}
    <label><span>新增账号</span><input className="input" value={username} autoComplete="username" disabled={!!pending || disabled}
      onChange={event => setUsername(event.target.value)} placeholder="JavDB 用户名" /></label>
    <label><span>密码</span><input className="input" type="password" value={password} autoComplete="current-password" disabled={!!pending || disabled}
      onChange={event => setPassword(event.target.value)} placeholder="JavDB 密码" /></label>
    <div>
      <button type="button" className="btn-primary btn-sm" disabled={!!pending || disabled} onClick={() => void add()}>
        {pending === 'add' ? '正在登录…' : status?.signedOut ? '重新登录' : '添加账号并登录'}
      </button>
      {status && !status.signedOut && (configured || !!accounts?.length) && <button type="button" className="btn-ghost btn-sm" disabled={!!pending} onClick={() => void logout()}>
        {pending === 'logout' ? '正在清除…' : '退出 APP-API'}
      </button>}
    </div>
    <p>账号只存本机（仅当前用户可读）；APP-API 请求按 2 秒间隔串行；网页登录窗口会预填第一个账号。</p>
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </div>;
}
