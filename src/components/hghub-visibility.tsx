'use client';

import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { ToggleRow } from './settings-shared';

let hidden: boolean | null = null;
let listening = false;
const listeners = new Set<() => void>();

function publish(value: boolean) {
  if (value === hidden) return;
  hidden = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const desktop = window.libreTVDesktop;
  if (!listening && desktop?.hghubHidden) {
    listening = true;
    let changed = false;
    desktop.onHghubVisibility(value => {
      changed = true;
      publish(value);
    });
    void desktop.hghubHidden().then(value => { if (!changed) publish(value); }).catch(() => {});
  }
  return () => { listeners.delete(listener); };
}

export function useHghubHidden() {
  return useSyncExternalStore(subscribe, () => hidden, () => null);
}

export function HghubVisibilitySetting() {
  const value = useHghubHidden();
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function apply(show: boolean) {
    const desktop = window.libreTVDesktop;
    if (busy || !desktop) return;
    setBusy(true);
    setError('');
    try {
      const result = await desktop.hghubSetHidden(!show, show ? password : undefined);
      if ('error' in result) {
        setError(result.error);
        setPassword('');
        return;
      }
      publish(result.hidden);
      setAsking(false);
      setPassword('');
    } catch {
      setError('无法保存设置，请重试');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void apply(true);
  }

  if (value === null) return null;
  return (
    <div>
      <ToggleRow label="成人内容"
        checked={!value} onChange={next => {
          if (busy) return;
          setError('');
          if (next) setAsking(true);
          else void apply(false);
        }} />
      {asking && (
        <form onSubmit={submit} className="mt-2 space-y-2" aria-label="验证密码">
          <label htmlFor="hghub-show-password" className="block text-sm text-content">输入密码</label>
          <input autoFocus id="hghub-show-password" type="password" autoComplete="off"
            className="input w-full" value={password} maxLength={128}
            onChange={event => setPassword(event.target.value)} required />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => {
              setAsking(false); setPassword(''); setError('');
            }}>取消</button>
            <button type="submit" className="btn-primary" disabled={busy || !password}>确认</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  );
}
