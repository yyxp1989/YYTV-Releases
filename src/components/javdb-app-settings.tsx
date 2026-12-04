'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, JAVDB_ACCOUNTS_QUERY_KEY, JAVDB_APP_STATUS_QUERY_KEY, JAVDB_REGISTER_URL } from '@/lib/client-api';
import type { PublicJavDbAccount } from '@/lib/javdb-accounts';
import type { JavDbAppStatus } from '@/lib/javdb-app-api';
import { Icon } from './icon';
import { JavDbAddAccountModal } from './javdb-add-account';
import { JavDbCaptchaDialog } from './javdb-captcha-dialog';

/** JavDB 账号库与 APP-API 登录态：多账号、登录/登出、添加账号（带图形验证码）。 */
export function JavDbAppSettings({ onChanged, disabled }: {
  onChanged: (signedIn: boolean) => void;
  disabled?: boolean;
}) {
  const client = useQueryClient();
  const accountsQuery = useQuery({ queryKey: JAVDB_ACCOUNTS_QUERY_KEY, queryFn: ({ signal }) => api.javdbAccounts(signal), retry: false });
  const statusQuery = useQuery({
    queryKey: JAVDB_APP_STATUS_QUERY_KEY, queryFn: ({ signal }) => api.javdbAppStatus(signal), staleTime: 0, retry: false,
  });
  const accounts = accountsQuery.data?.accounts;
  const status = statusQuery.data;
  const [adding, setAdding] = useState(false);
  const [loginAccount, setLoginAccount] = useState<PublicJavDbAccount>();
  const [pending, setPending] = useState<{ action: 'remove' | 'logout'; id: string }>();
  const [error, setError] = useState<string>();
  const busy = !!(disabled || pending || adding || loginAccount);

  const updateStatus = async (result: JavDbAppStatus) => {
    await client.cancelQueries({ queryKey: JAVDB_APP_STATUS_QUERY_KEY });
    client.setQueryData(JAVDB_APP_STATUS_QUERY_KEY, result);
    onChanged(result.configured);
  };

  const logout = async (id: string) => {
    if (busy) return;
    setError(undefined);
    setPending({ action: 'logout', id });
    try {
      await updateStatus(await api.javdbAppLogout());
    } catch { setError('登出失败，请稍后重试。'); }
    finally { setPending(undefined); }
  };

  const remove = async (id: string) => {
    if (busy) return;
    setError(undefined);
    setPending({ action: 'remove', id });
    try {
      const result = await api.javdbRemoveAccount(id);
      await client.cancelQueries({ queryKey: JAVDB_ACCOUNTS_QUERY_KEY });
      client.setQueryData(JAVDB_ACCOUNTS_QUERY_KEY, { accounts: result.accounts });
      await updateStatus(result.status);
    } catch { setError('移除失败，请稍后重试。'); }
    finally { setPending(undefined); }
  };

  const activeId = status?.configured
    ? status.accountId ?? accounts?.find(account => account.username === status.username)?.id : undefined;
  const queryFailed = accountsQuery.isError || statusQuery.isError;
  return <div className="javdb-account-panel" role="group" aria-label="JAVDB APP-API 账号">
    <div className="javdb-account-actions">
      <button type="button" className="btn-primary btn-sm" disabled={busy}
        onClick={() => { setError(undefined); setAdding(true); }}>添加账号</button>
      <a className="btn-ghost btn-sm" href={JAVDB_REGISTER_URL} target="_blank" rel="noreferrer">注册账号</a>
    </div>
    {queryFailed && <div className="javdb-account-actions">
      <p role="alert">暂时无法读取账号状态。</p>
      <button type="button" className="btn-ghost btn-sm" onClick={() => {
        void accountsQuery.refetch();
        void statusQuery.refetch();
      }}>重试</button>
    </div>}
    {accounts?.length ? <ul className="javdb-account-list" aria-label="已保存账号">
      {accounts.map(account => {
        const active = account.id === activeId;
        return <li key={account.id}>
          <div className="javdb-account-identity">
            <span className={active ? 'javdb-account-dot is-on' : 'javdb-account-dot'} aria-hidden="true"
              title={!status ? '登录状态未确认' : active ? '已登入' : '未登入'} />
            <span className="sr-only">{!status ? '登录状态未确认' : active ? '已登入' : '未登入'}</span>
            <span className="javdb-account-name" title={account.username}>{account.username}</span>
          </div>
          <div className="javdb-account-row-actions">
            <button type="button" className="btn-ghost btn-sm" disabled={busy || !status}
              onClick={() => {
                if (active) void logout(account.id);
                else { setError(undefined); setLoginAccount(account); }
              }}>
              {active ? pending?.action === 'logout' && pending.id === account.id ? '正在登出…' : '登出' : '登入'}
            </button>
            <button type="button" className="adult-account-remove" aria-label={`移除 ${account.username}`} title="移除账号"
              disabled={busy} onClick={() => void remove(account.id)}><Icon name="close" /></button>
          </div>
        </li>;
      })}
    </ul> : !queryFailed && <p role="status" className="text-muted">{accounts ? '还没有保存账号。' : '正在读取账号…'}</p>}
    {error && <p role="alert">{error}</p>}
    {loginAccount && <JavDbCaptchaDialog username={loginAccount.username} onClose={() => setLoginAccount(undefined)}
      onLogin={async captcha => {
        const result = await api.javdbAppLoginSaved(loginAccount.id, captcha);
        if (!result.configured) throw new Error('登入失败，请检查账号。');
        await updateStatus(result);
      }} />}
    {adding && <JavDbAddAccountModal disabled={disabled} onClose={() => setAdding(false)}
      onAdded={({ accounts, ...result }) => {
        void client.cancelQueries({ queryKey: JAVDB_ACCOUNTS_QUERY_KEY }, { revert: false });
        client.setQueryData(JAVDB_ACCOUNTS_QUERY_KEY, { accounts });
        void updateStatus(result);
      }} />}
  </div>;
}
