'use client';

import { useEffect, useRef, useState } from 'react';
import { SOURCE_IMPORT_MAX_BYTES } from '@/lib/source-import';
import { writeVodCollections, type VodCollection } from '@/lib/vod-collection-format';
import { Icon } from './icon';
import { useToast } from './toast';

export function VodSourceExport({ collections, onClose }: { collections: VodCollection[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [checked, setChecked] = useState(() => new Set(collections.map(collection => collection.id)));
  const [error, setError] = useState('');
  const { toast } = useToast();
  const selected = collections.filter(collection => checked.has(collection.id));
  const count = selected.reduce((sum, collection) => sum + collection.rows.length, 0);
  const allChecked = collections.length > 0 && selected.length === collections.length;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function save() {
    try {
      const payload = writeVodCollections(selected);
      const count = payload.collections.reduce((sum, collection) => sum + collection.groups.reduce((n, group) => n + group.sources.length, 0), 0);
      if (!count) throw new Error('所选集合中没有可导出的点播源。');
      const file = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
      if (file.size > SOURCE_IMPORT_MAX_BYTES) throw new Error('导出文件超过 2 MB，请减少所选集合。');
      const address = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = address;
      link.download = `YYTV-点播源-${new Date().toLocaleDateString('sv-SE')}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(address), 1000);
      toast(`已导出 ${count} 个点播源`, 'success');
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '导出失败，请重试。');
    }
  }

  return <dialog ref={dialog} aria-labelledby="vod-export-title" aria-describedby="vod-export-description"
    className="fixed inset-0 !m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[520px] flex-col overflow-hidden rounded-xl bg-surface-raised text-content shadow-2xl backdrop:bg-black/70 open:flex"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <header className="flex shrink-0 items-start justify-between gap-3 px-5 py-4">
      <div>
        <h2 id="vod-export-title" className="text-base font-semibold">导出点播源</h2>
        <p id="vod-export-description" className="mt-1 text-sm text-muted">选择要导出的集合。JSON 文件会保留所选集合的分组和已启用点播源。</p>
      </div>
      <button type="button" className="btn-ghost btn-sm" onClick={onClose} aria-label="关闭导出面板"><Icon name="close" className="size-4" /></button>
    </header>
    <div className="min-h-0 overflow-y-auto overscroll-contain border-y border-line">
      {collections.length ? <>
        <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-2">
          <span className="text-sm text-muted">集合</span>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setChecked(new Set(allChecked ? [] : collections.map(collection => collection.id)))}>
            {allChecked ? '取消全选' : '全选'}
          </button>
        </div>
        <ul className="divide-y divide-line">
          {collections.map(collection => {
            const groups = new Set(collection.rows.flatMap(source => source.vodGroup ? [source.vodGroup] : []));
            return <li key={collection.id}>
              <label className="flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-hover">
                <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={checked.has(collection.id)}
                  aria-label={collection.name} onChange={event => {
                    const selected = event.target.checked;
                    setChecked(current => { const next = new Set(current); if (selected) next.add(collection.id); else next.delete(collection.id); return next; });
                  }} />
                <span className="min-w-0 flex-1 break-words text-sm font-medium">{collection.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted">{groups.size ? `${groups.size} 组 · ` : ''}{collection.rows.length} 个源</span>
              </label>
            </li>;
          })}
        </ul>
      </> : <p className="px-5 py-6 text-sm text-muted">没有可导出的已启用点播源。</p>}
    </div>
    {error && <p role="alert" className="px-5 pt-3 text-sm text-warning">{error}</p>}
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 py-3">
      <span className="mr-auto text-xs tabular-nums text-muted">已选 {selected.length} 个集合 · {count} 个源</span>
      <button type="button" className="btn-ghost" onClick={onClose}>取消</button>
      <button type="button" className="btn-primary" disabled={!count} onClick={save}>导出 JSON</button>
    </footer>
  </dialog>;
}
