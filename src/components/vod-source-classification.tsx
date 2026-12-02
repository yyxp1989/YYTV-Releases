'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SourceConfig, VodCatalogSample } from '@/lib/types';
import { sourceIdentity } from '@/lib/source-policy';
import { useAppStore } from '@/lib/store';
import { MAX_VOD_TAG_LENGTH, manualVodTags, matchingSourceCheck, normalizeVodTagName, sourceVodTags, vodTagOptions, type VodSourceTag, type VodSourceTagId } from '@/lib/vod-source-tags';
import { cn } from '@/lib/utils';
import { Icon } from './icon';
import { useSourceProbe } from './use-source-probe';

function toggleTag(tags: VodSourceTagId[], id: VodSourceTagId) {
  return tags.includes(id) ? tags.filter(tag => tag !== id) : [...tags, id];
}

export function VodSourceClassification({ sources, onClose }: { sources: SourceConfig[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const categoryState = useAppStore(state => state.vodSourceTags);
  const checks = useAppStore(state => state.sourceChecks);
  const filterAdult = useAppStore(state => state.yellowFilter);
  const { probe, checking, progress } = useSourceProbe();
  const retry = (source: SourceConfig) => probe([source], (row, report) => {
    useAppStore.getState().recordSourceChecks({ [row.key]: report });
  });
  const [choices, setChoices] = useState<Record<string, VodSourceTagId[]>>({});
  const [newNames, setNewNames] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [batch, setBatch] = useState<VodSourceTagId[]>([]);
  const options = vodTagOptions([...categoryState.names, ...newNames]);
  const changes = Object.entries(choices).filter(([url, tags]) => {
    const previous = manualVodTags(categoryState, url);
    return tags.length !== previous.length || tags.some(tag => !previous.includes(tag));
  });

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  const updateChoice = (url: string, category: VodSourceTagId) => setChoices(current => ({
    ...current, [url]: toggleTag(current[url] ?? manualVodTags(categoryState, url), category),
  }));
  const applyBatch = () => setChoices(current => ({
    ...current,
    ...Object.fromEntries([...checked].map(url =>
      [url, [...new Set([...(current[url] ?? manualVodTags(categoryState, url)), ...batch])]])),
  }));
  const toggleSource = (url: string) => setChecked(current => {
    const next = new Set(current);
    if (next.has(url)) next.delete(url);
    else next.add(url);
    return next;
  });
  const newCategory = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = normalizeVodTagName(nameInput.current?.value ?? '');
    const candidate = vodTagOptions([...categoryState.names, ...newNames, name]).find(tag => !options.some(option => option.id === tag.id));
    if (!candidate) { setError('请输入未使用的分类名称'); return; }
    setNewNames(current => [...current, candidate.name]);
    if (sources.length === 1) updateChoice(sourceIdentity(sources[0].url), candidate.id);
    else setBatch(current => [...current, candidate.id]);
    setError('');
    setCreating(false);
  };
  const save = () => {
    useAppStore.getState().saveVodSourceTags(Object.fromEntries(changes), newNames);
    onClose();
  };

  return <dialog ref={dialog} aria-labelledby="vod-classification-title"
    className="m-auto w-[calc(100%-2rem)] max-w-[680px] max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl bg-surface-raised text-content shadow-2xl backdrop:bg-black/70 open:flex"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="shrink-0 px-4 pt-4 pb-3 sm:px-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="vod-classification-title" className="text-base font-semibold">点播源分类</h2>
        <button type="button" className="btn-ghost btn-sm" onClick={onClose} aria-label="关闭点播源分类">
          <Icon name="close" className="size-4" />
        </button>
      </div>
      <p className="mt-1 text-sm text-muted">每个源可选多个分类，也可以给勾选的源批量添加。</p>
      <button type="button" className="btn-ghost btn-sm mt-2.5 min-h-8" aria-expanded={creating} onClick={() => {
        setCreating(value => !value);
        setError('');
        if (!creating) requestAnimationFrame(() => nameInput.current?.focus());
      }}><Icon name="plus" className="size-4" /> 新建分类</button>
      {creating && <form className="mt-2 flex flex-wrap gap-2" onSubmit={newCategory}>
        <input ref={nameInput} className="input min-w-28 flex-1" maxLength={MAX_VOD_TAG_LENGTH} required
          aria-label="新分类名称" placeholder="输入分类名称" onChange={() => error && setError('')} />
        <button type="submit" className="btn-ghost">创建</button>
        {error && <p role="alert" className="basis-full text-xs text-warning">{error}</p>}
      </form>}
    </header>

    {sources.length > 1 && <div className="shrink-0 border-t border-line px-4 py-2 sm:px-5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="mr-auto inline-flex items-center gap-2 whitespace-nowrap text-sm">
          <input type="checkbox" className="size-4 accent-accent" checked={checked.size === sources.length}
            onChange={event => setChecked(event.target.checked ? new Set(sources.map(source => sourceIdentity(source.url))) : new Set())} />
          全选
        </label>
        <button type="button" className="btn-ghost btn-sm min-h-8" disabled={!batch.length || !checked.size}
          onClick={applyBatch}>添加到所选</button>
      </div>
      <TagPicker label="批量添加分类" description="批量添加分类" options={options} selected={batch}
        onToggle={id => setBatch(current => toggleTag(current, id))} />
    </div>}

    <ul className="min-h-0 overflow-y-auto overscroll-contain border-y border-line divide-y divide-line">
      {sources.map(source => {
        const url = sourceIdentity(source.url);
        const current = choices[url] ?? manualVodTags(categoryState, url);
        const check = matchingSourceCheck(source, checks[source.key]);
        const original = [...new Set(check?.categories?.map(category => category.name))];
        const inferred = sourceVodTags(source, check);
        const automatic = options.filter(tag => inferred.has(tag.id)).map(tag => tag.name);
        const samples = filterAdult
          ? (check?.catalogSamples ?? []).filter(sample => !source.isAdult && !sample.adult)
          : check?.catalogSamples ?? [];
        return <li key={source.key} className="px-4 py-3 sm:px-5">
          <div className="flex items-start gap-2">
            {sources.length > 1 && <input type="checkbox" className="mt-2 size-4 shrink-0 accent-accent" checked={checked.has(url)}
              onChange={() => toggleSource(url)} aria-label={`选择 ${source.name}`} />}
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="truncate text-sm font-semibold" title={source.name}>{source.name}</p>
              <p className="truncate text-xs text-muted" title={source.url}>{source.url}</p>
            </div>
          </div>
          <TagPicker label={`${source.name} 的分类`} description="选择分类" options={options} selected={current}
            initiallyOpen={sources.length === 1} onToggle={id => updateChoice(url, id)} />
          <div className="mt-2 space-y-1.5">
            {automatic.length > 0 && <p className="break-words text-xs text-muted">
              <span className="mr-2 font-medium text-content">自动识别</span>{automatic.join('、')}</p>}
            {original.length > 0 && <p className="break-words text-xs text-muted"><span className="mr-2 font-medium text-content">源内类目</span>{original.join('、')}</p>}
            {samples.length > 0 ? <div className="space-y-1.5">
              <p className="text-xs font-medium text-content">片目样本 <span className="ml-1 font-normal text-muted">{samples.length} 部</span></p>
              <CatalogTitles samples={samples.slice(0, 3)} />
              {samples.length > 3 && <details className="text-xs text-muted">
                <summary className="cursor-pointer py-0.5 hover:text-content">再看 {samples.length - 3} 部</summary>
                <CatalogTitles samples={samples.slice(3)} />
              </details>}
            </div> : <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span role="status">{checking.has(source.key) ? '正在读取片目…'
                : check?.catalogSamples?.length ? '片目样本已按当前内容设置过滤'
                : check?.error || '暂未读取到片目样本'}</span>
              {!check?.catalogSamples?.length && <button type="button" disabled={!!progress} onClick={() => void retry(source)}
                className="btn-ghost btn-sm" aria-label={`读取 ${source.name} 的片目`}>读取片目</button>}
            </div>}
          </div>
        </li>;
      })}
    </ul>

    <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-5">
      {changes.length > 0 && <span className="mr-auto text-xs text-muted">已调整 {changes.length} 个源</span>}
      <button type="button" className="btn-ghost" onClick={onClose}>稍后处理</button>
      <button type="button" className="btn-primary" disabled={!changes.length && !newNames.length} onClick={save}>保存分类</button>
    </footer>
  </dialog>;
}

function TagPicker({ label, description, options, selected, onToggle, initiallyOpen }: {
  label: string; description: string; options: VodSourceTag[]; selected: VodSourceTagId[];
  onToggle: (id: VodSourceTagId) => void; initiallyOpen?: boolean;
}) {
  const names = options.filter(tag => selected.includes(tag.id)).map(tag => tag.name);
  return <details className="mt-2 rounded-lg bg-chip px-2.5 py-1.5" open={initiallyOpen}>
    <summary className="cursor-pointer break-words text-xs leading-5 text-content" aria-label={label}>
      {description}
      {names.length > 0 && <span className="ml-2 text-accent">{names.join('、')}</span>}
    </summary>
    <div role="group" aria-label={label} className="mt-1.5 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
      {options.map(({ id, name }) => {
        const checked = selected.includes(id);
        return <label key={id} className={cn('flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:bg-hover',
          checked ? 'bg-accent/10 text-accent' : 'text-content')}>
          <input type="checkbox" checked={checked} onChange={() => onToggle(id)} className="size-3.5 shrink-0 accent-accent" />
          <span className="break-all">{name}</span>
        </label>;
      })}
    </div>
  </details>;
}

function CatalogTitles({ samples }: { samples: VodCatalogSample[] }) {
  return <ul className="grid gap-1 text-xs">
    {samples.map(sample => <li key={sample.title} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 break-words">
      <span className="text-content">{sample.title}</span>
      {(sample.category || sample.year) && <span className="text-muted">{[sample.category, sample.year].filter(Boolean).join(' · ')}</span>}
    </li>)}
  </ul>;
}
