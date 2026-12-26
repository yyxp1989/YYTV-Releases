'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, JAVDB_ACCOUNTS_QUERY_KEY, JAVDB_REGISTER_URL } from '@/lib/client-api';
import { JavDbAddAccountModal } from './javdb-add-account';

/** H 影片/动漫在未添加 JavDB 账号时提示注册或直接添加账号，成功后即时刷新登录态。 */
export function JavDbAccountGate({ section, signedIn, onChanged }: {
  section: 'movie' | 'anime';
  signedIn: boolean;
  onChanged: (signedIn: boolean) => void;
}) {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: JAVDB_ACCOUNTS_QUERY_KEY, queryFn: ({ signal }) => api.javdbAccounts(signal), enabled: !signedIn, retry: false,
  });
  const [adding, setAdding] = useState(false);

  if (signedIn || !data || data.accounts.length) return null;
  return <>
    <div className="javdb-account-gate" role="status" aria-label="JavDB 账号提示">
      <div>
        <strong>尚未添加 JavDB 账号</strong>
        <p>登录后可自动补全{section === 'anime' ? '动漫' : '影片'}资料，并使用 APP 榜单与封面。</p>
      </div>
      <div className="javdb-account-gate-actions">
        <button type="button" className="btn-primary btn-sm" onClick={() => setAdding(true)}>添加账号</button>
        <a className="btn-ghost btn-sm" href={JAVDB_REGISTER_URL} target="_blank" rel="noreferrer">注册账号</a>
      </div>
    </div>
    {adding && <JavDbAddAccountModal onClose={() => setAdding(false)} onAdded={result => {
      client.setQueryData(JAVDB_ACCOUNTS_QUERY_KEY, { accounts: result.accounts });
      onChanged(result.configured);
    }} />}
  </>;
}
