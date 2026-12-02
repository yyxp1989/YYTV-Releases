'use client';

import { useEffect, useRef, useState } from 'react';
import { sourcesForKind } from '@/lib/source-policy';
import { useAppStore } from '@/lib/store';
import {
  DEFAULT_VOD_SOURCE_BINDINGS, VOD_BINDING_TYPES, vodTagOptions, withVodSourceBindings,
  type VodBindingTag, type VodSourceBindings,
} from '@/lib/vod-source-tags';
import { cn } from '@/lib/utils';
import { Icon } from './icon';
import { useVodSources } from './use-vod-sources';

export function VodSourceBindingsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const tags = useAppStore(state => state.vodSourceTags);
  const checks = useAppStore(state => state.sourceChecks);
  const saved = useAppStore(state => state.vodSourceBindings);
  const [draft, setDraft] = useState(saved);
  const enabled = useVodSources();
  const options = [...vodTagOptions(tags.names).filter(tag => tag.id !== 'adult'), { id: 'unknown' as const, name: '待分类' }];
  const matchedSources = enabled.map(source => withVodSourceBindings(source, draft, tags, checks[source.key]));
  const toggle = (media: keyof VodSourceBindings, tag: VodBindingTag) => setDraft(current => ({
    ...current,
    [media]: current[media].includes(tag) ? current[media].filter(value => value !== tag) : [...current[media], tag],
  }));
  const save = (bindings: VodSourceBindings) => {
    useAppStore.getState().setVodSourceBindings(bindings);
    onClose();
  };

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  return <dialog ref={dialog} aria-labelledby="vod-bindings-title"
    className="m-auto w-[calc(100%-2rem)] max-w-[550px] max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl bg-surface-raised text-content shadow-2xl backdrop:bg-black/70 open:flex"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="flex shrink-0 items-start justify-between gap-3 px-4 py-4 sm:px-5">
      <div>
        <h2 id="vod-bindings-title" className="text-base font-semibold">分类绑定</h2>
        <p className="mt-1 text-sm text-muted">每个分页可以多选分类。匹配任一分类的已启用源可用于该分页取源。</p>
      </div>
      <button type="button" className="btn-ghost btn-sm" onClick={onClose} aria-label="关闭分类绑定">
        <Icon name="close" className="size-4" />
      </button>
    </header>
    <div className="min-h-0 overflow-y-auto overscroll-contain border-y border-line divide-y divide-line">
      {VOD_BINDING_TYPES.map(({ id, name }) => {
        const count = sourcesForKind(matchedSources, id).length;
        return <div key={id} role="group" aria-label={`${name}的点播源分类`} className="space-y-2 px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">{name}</h3>
            <span className="text-xs tabular-nums text-muted">{count} 个可用源</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {options.map(({ id: tag, name: label }) => {
              const checked = draft[id].includes(tag);
              return <label key={tag} className={cn('flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-sm',
                checked ? 'bg-accent/10 text-accent' : 'bg-chip text-content hover:bg-hover')}>
                <input type="checkbox" checked={checked} className="size-3.5 shrink-0 accent-accent"
                  onChange={() => toggle(id, tag)} />
                <span className="break-all">{label}</span>
              </label>;
            })}
          </div>
        </div>;
      })}
    </div>
    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-5">
      <button type="button" className="btn-ghost mr-auto" onClick={() => setDraft(DEFAULT_VOD_SOURCE_BINDINGS)}>恢复默认</button>
      <button type="button" className="btn-ghost" onClick={onClose}>取消</button>
      <button type="button" className="btn-primary" onClick={() => save(draft)}>保存绑定</button>
    </footer>
  </dialog>;
}
