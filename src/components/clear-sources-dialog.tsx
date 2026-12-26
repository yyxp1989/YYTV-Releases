'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { clearAllSources } from '@/lib/clear-sources';

export function ClearSourcesDialog({ prepare, onClose, onCleared }: {
  prepare?: () => Promise<void>;
  onClose: () => void;
  onCleared: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId(), descriptionId = useId();
  const [lastStep, setLastStep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useEffect(() => { cancel.current?.focus(); }, [lastStep]);

  async function clear() {
    setBusy(true);
    setError('');
    try {
      await prepare?.();
      await clearAllSources();
    } catch (error) {
      setError(error instanceof Error ? error.message : '清空数据源失败，请重试');
      setBusy(false);
      return;
    }
    onCleared();
  }

  return <dialog ref={dialog} role="alertdialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl bg-surface-raised p-5 text-content shadow-2xl backdrop:bg-black/70"
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2 id={titleId} className="text-base font-semibold">{lastStep ? '再次确认清空' : '清空全部数据源？'}</h2>
    <p id={descriptionId} className="mt-2 text-sm leading-relaxed text-muted">{lastStep
      ? prepare ? '当前四类数据源都将移除。之后可从这个 ZIP 逐项导入。' : '清空后无法撤销，可通过已导出的数据源文件重新导入。'
      : '将移除所有点播源、书源、漫画源、直播源及其订阅分组。保留书架、关注、历史和进度。'}</p>
    {error && <p role="alert" className="mt-3 break-words text-sm text-warning">{error}</p>}
    <div className="mt-5 flex flex-wrap justify-end gap-2">
      <button ref={cancel} type="button" className="btn-ghost" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className={lastStep ? 'btn bg-danger text-white hover:bg-danger-hover' : 'btn-ghost'}
        disabled={busy} onClick={event => {
          if (event.detail > 1) return;
          if (lastStep) void clear();
          else setLastStep(true);
        }}>{busy ? '正在清空…' : lastStep ? '确认清空' : '继续'}</button>
    </div>
  </dialog>;
}
