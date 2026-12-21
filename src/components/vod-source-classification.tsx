'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SourceConfig, VodCatalogSample } from '@/lib/types';
import { hSectionOfCategory, type AdultMediaSection } from '@/lib/adult-catalog';
import { isEthicsCategory } from '@/lib/vod-source-categories';
import { isHgSource } from '@/lib/hg-source';
import { isFixedAdultSource, sourceIdentity } from '@/lib/source-policy';
import { useAppStore } from '@/lib/store';
import { isVodCategoryEnabled, MAX_VOD_TAG_LENGTH, matchingSourceCheck, normalizeVodTagName, sourceVodTags, vodTagDisplayName, vodTagOptions, type VodBindingTag, type VodCategoryUsageEdits, type VodSourceTag, type VodSourceTagEdits, type VodSourceTagId } from '@/lib/vod-source-tags';
import { cn } from '@/lib/utils';
import { Icon } from './icon';
import { Switch } from './settings-shared';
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
  const [choices, setChoices] = useState<Record<string, VodSourceTagEdits>>({});
  const [usage, setUsage] = useState<Record<string, VodCategoryUsageEdits>>({});
  const [hOverrides, setHOverrides] = useState<Record<string, Record<string, AdultMediaSection | null>>>({});
  const [newNames, setNewNames] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [batch, setBatch] = useState<VodSourceTagId[]>([]);
  const options = vodTagOptions(categoryState.names, newNames);
  const baseline = new Map(sources.map(source => [
    sourceIdentity(source.url), sourceVodTags(source, checks[source.key], categoryState),
  ]));
  const assigned = new Map([...baseline].map(([address, tags]) => [
    address, options.filter(({ id }) => choices[address]?.[id] ?? tags.has(id)),
  ]));
  const changes = [...baseline].flatMap(([address, tags]) => {
    const edits = Object.entries(choices[address] ?? {}).filter(([id, selected]) => selected !== tags.has(id as VodSourceTagId));
    return edits.length ? [[address, Object.fromEntries(edits)] as const] : [];
  });

  const usageChanges = [...assigned].flatMap(([address, tags]) => {
    const categories = tags.length ? tags.map(({ id }) => id) : ['unknown' as const];
    const edits = categories.flatMap(category => {
      const enabled = usage[address]?.[category];
      return enabled !== undefined && enabled !== isVodCategoryEnabled(categoryState, address, category)
        ? [[category, enabled] as const] : [];
    });
    return edits.length ? [[address, Object.fromEntries(edits)] as const] : [];
  });
  const updatedSources = new Set([...changes, ...usageChanges].map(([address]) => address).concat(Object.keys(hOverrides)));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  const updateChoice = (url: string, category: VodSourceTagId) => setChoices(current => {
    const selected = current[url]?.[category] ?? baseline.get(url)?.has(category) ?? false;
    return { ...current, [url]: { ...current[url], [category]: !selected } };
  });
  const applyBatch = () => setChoices(current => ({
    ...current,
    ...Object.fromEntries([...checked].map(url =>
      [url, { ...current[url], ...Object.fromEntries(batch.map(id => [id, true])) }])),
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
    const candidate = vodTagOptions(categoryState.names, [...newNames, name]).find(tag => !options.some(option => option.id === tag.id));
    if (!candidate) { setError('请输入未使用的分类名称'); return; }
    setNewNames(current => [...current, candidate.name]);
    if (sources.length === 1) updateChoice(sourceIdentity(sources[0].url), candidate.id);
    else setBatch(current => [...current, candidate.id]);
    setError('');
    setCreating(false);
  };
  const save = () => {
    useAppStore.getState().saveVodSourceTags(Object.fromEntries(changes), newNames, Object.fromEntries(usageChanges));
    if (Object.keys(hOverrides).length) useAppStore.getState().applyHCategoryOverrides(hOverrides);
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
      <p className="mt-1 text-sm text-muted">分类来自组内各源。分类启停会保留，分组和源总开关打开后才生效。</p>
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
        const current = assigned.get(url) ?? [];
        const usageOptions = current.length ? current : [{ id: 'unknown' as const, name: '待分类' }];
        const categoryEnabled = (id: VodBindingTag) => usage[url]?.[id] ?? isVodCategoryEnabled(categoryState, url, id);
        const check = matchingSourceCheck(source, checks[source.key]);
        const original = [...new Set(check?.categories?.map(category => category.name))];
        const hCategories = current.some(tag => tag.id === 'adult') && !isHgSource(source)
          ? [...new Map((check?.categories ?? []).flatMap(row => row.typeId && /^\d{1,16}$/.test(row.typeId) && !isEthicsCategory(row.name)
            ? [[row.typeId, row] as const] : [])).entries()].sort(([, a], [, b]) => Number(b.kind === 'adult') - Number(a.kind === 'adult')) : [];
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
          <TagPicker label={`${source.name} 的分类`} description="分类标签" options={options} selected={current.map(({ id }) => id)}
            initiallyOpen={sources.length === 1} fixedTag={isFixedAdultSource(source) ? 'adult' : undefined}
            isEnabled={categoryEnabled} onToggle={id => updateChoice(url, id)} />
          <div role="group" aria-label={`${source.name} 的分类启停`} className="mt-2 rounded-lg bg-chip px-2.5 py-2">
            <p className="text-xs font-medium">参与取源</p>
            <div className="mt-1.5 grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-x-4 gap-y-2">
              {usageOptions.map(tag => {
                const { id } = tag;
                const name = vodTagDisplayName(tag);
                return <div key={id} className="flex min-w-0 items-center justify-between gap-2 text-xs">
                  <span className="vod-category-status break-all rounded px-1.5 py-0.5" data-category-enabled={categoryEnabled(id)}>{name}</span>
                  <Switch label={`启用 ${name} 分类`} checked={categoryEnabled(id)}
                    onChange={value => setUsage(current => ({ ...current, [url]: { ...current[url], [id]: value } }))} />
                </div>;
              })}
            </div>
          </div>
          <div className="mt-2 space-y-1.5">
            {original.length > 0 && <p className="break-words text-xs text-muted"><span className="mr-2 font-medium text-content">源内类目</span>{original.join('、')}</p>}
            {hCategories.length > 0 && <details className="py-1 text-xs text-muted">
              <summary className="cursor-pointer py-1 text-content">H 类目对应关系</summary>
              <div className="mt-1 max-h-44 space-y-1 overflow-y-auto">
                {hCategories.map(([id, row]) => {
                  const automatic = row.kind === 'adult' || isFixedAdultSource(source) ? hSectionOfCategory(row.name) ?? row.hSection : undefined;
                  const chosen = hOverrides[url] && Object.hasOwn(hOverrides[url], id) ? hOverrides[url][id] : categoryState.hCategoryOverrides?.[url]?.[id];
                  return <label key={id} className="flex min-w-0 items-center justify-between gap-3 py-0.5">
                    <span className="min-w-0 truncate" title={row.name}>{row.name}</span>
                    <select className="input shrink-0 px-2 py-1" aria-label={`${row.name} 的 H 类目`} value={chosen ?? ''}
                      onChange={event => {
                        const value = event.target.value as AdultMediaSection | '';
                        setHOverrides(current => ({ ...current, [url]: { ...current[url], [id]: value || null } }));
                      }}>
                      <option value="">{automatic ? `自动 · ${automatic === 'anime' ? '动漫' : '影片'}` : '自动'}</option>
                      <option value="movie">影片</option><option value="anime">动漫</option>
                    </select>
                  </label>;
                })}
              </div>
            </details>}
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
      {updatedSources.size > 0 && <span className="mr-auto text-xs text-muted">已调整 {updatedSources.size} 个源</span>}
      <button type="button" className="btn-ghost" onClick={onClose}>稍后处理</button>
      <button type="button" className="btn-primary" disabled={!updatedSources.size && !newNames.length} onClick={save}>保存分类</button>
    </footer>
  </dialog>;
}

function TagPicker({ label, description, options, selected, onToggle, initiallyOpen, fixedTag, isEnabled }: {
  label: string; description: string; options: VodSourceTag[]; selected: VodSourceTagId[];
  onToggle: (id: VodSourceTagId) => void; initiallyOpen?: boolean; fixedTag?: VodSourceTagId;
  isEnabled?: (id: VodSourceTagId) => boolean;
}) {
  const selectedTags = options.filter(tag => selected.includes(tag.id));
  return <details className="mt-2 rounded-lg bg-chip px-2.5 py-1.5" open={initiallyOpen}>
    <summary className="cursor-pointer break-words text-xs leading-5 text-content" aria-label={label}>
      {description}
      {selectedTags.length > 0 && <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
        {selectedTags.map(tag => <span key={tag.id} className="vod-category-status rounded px-1.5"
          data-category-enabled={isEnabled?.(tag.id) ?? true}>{vodTagDisplayName(tag)}</span>)}
      </span>}
    </summary>
    <div role="group" aria-label={label} className="mt-1.5 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
      {options.map(tag => {
        const { id } = tag;
        const checked = selected.includes(id);
        const fixed = fixedTag === id;
        const enabled = checked ? isEnabled?.(id) ?? true : undefined;
        return <label key={id} data-category-enabled={enabled} className={cn('vod-category-status flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-content hover:bg-hover',
          fixed && 'cursor-default')}>
          <input type="checkbox" checked={checked} disabled={fixed} aria-description={enabled === false ? '该分类已停用' : undefined}
            onChange={() => onToggle(id)} className="size-3.5 shrink-0 accent-accent" />
          <span className="break-all">{vodTagDisplayName(tag)}</span>
          {fixed && <span className="text-muted" aria-hidden="true" title="此源仅用于 H 分页">固定</span>}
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
