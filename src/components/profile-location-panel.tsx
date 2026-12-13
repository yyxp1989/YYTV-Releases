'use client';

import { useEffect, useState } from 'react';
import { SectionTitle } from './settings-shared';

export function ProfileLocationPanel() {
  const [status, setStatus] = useState<{ directory: string; enabled: boolean } | null>(null);
  const [selection, setSelection] = useState<{ token: string; directory: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void window.libreTVDesktop?.profileStatus().then(setStatus).catch(() => setError('无法读取资料保存位置'));
  }, []);
  const choose = async () => {
    const desktop = window.libreTVDesktop; if (!desktop || busy) return;
    setBusy(true); setError('');
    try { const value = await desktop.profileChoose(); if (value) setSelection(value); }
    catch (err) { setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '无法选择文件夹'); }
    finally { setBusy(false); }
  };
  const move = async () => {
    const desktop = window.libreTVDesktop; if (!desktop || !selection || busy) return;
    setBusy(true); setError('');
    try { await desktop.profileMove(selection.token); }
    catch (err) { setBusy(false); setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '资料移动未完成'); }
  };
  if (!status && !error) return null;
  return <section className="profile-location-panel" aria-label="资料保存位置">
    <SectionTitle title="资料保存位置" />
    {status && <>
      <p className="profile-location-label">当前目录</p>
      <p className="profile-location-path">{status.directory}</p>
      <p className="profile-location-help">可选择任意可写的空文件夹，包括 iCloud Drive 内的文件夹。更改后将移动原目录内的全部资料，后续从新位置保存和读取。</p>
      <button className="btn-ghost text-sm" onClick={() => void choose()} disabled={busy || !status.enabled}>{busy ? '正在处理…' : '选择文件夹'}</button>
      {selection && <div className="profile-location-selection">
        <p className="profile-location-label">移动到</p>
        <p className="profile-location-path">{selection.directory}</p>
        <p className="profile-location-help">配置、关注、历史、播放进度及缓存将一起迁移。App 将退出、移动资料并自动重新打开，不额外保留备份副本。</p>
        <div className="profile-location-actions">
          <button className="btn-ghost text-sm" onClick={() => setSelection(null)} disabled={busy}>取消</button>
          <button className="btn-primary text-sm" onClick={() => void move()} disabled={busy}>{busy ? '正在保存，即将重启…' : '迁移并重启'}</button>
        </div>
      </div>}
    </>}
    {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
  </section>;
}
