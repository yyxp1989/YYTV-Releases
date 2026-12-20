'use client';

import { useId, useState } from 'react';
import { adultTagAliasKey, type AdultTagDirectory } from '@/lib/adult-catalog';
import { AdultTagDirectoryPanel } from './adult-tag-directory-panel';
import { Icon } from './icon';

export function AdultCatalogTagFilter({ groups, directories = [], selected, loading = false, emptyLabel = '当前片目暂无标签', onToggle, onClear, onRetry }: {
  groups: { name?: string; tags: string[] }[];
  directories?: AdultTagDirectory[];
  selected: readonly string[];
  loading?: boolean;
  emptyLabel?: string;
  onToggle: (tag: string) => void;
  onClear: () => void;
  onRetry?: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const selectedKeys = new Set(selected.map(adultTagAliasKey));
  const renderGroups = (entries: typeof groups) => entries.map(({ name, tags }) => <div key={name || 'tags'} className="adult-catalog-tag-group">
    {name && <h3>{name}</h3>}
    <div>{tags.map(tag => <button type="button" key={tag} className="btn-ghost btn-sm"
      aria-pressed={selectedKeys.has(adultTagAliasKey(tag))} onClick={() => onToggle(tag)}>{tag}</button>)}</div>
  </div>);
  return <section className="adult-catalog-tag-filter" aria-label="片目标签筛选">
    <div className="adult-catalog-tag-actions">
      <button type="button" className="btn-ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        <Icon name="filter" className="w-4 h-4" />标签筛选
        {selected.length > 0 && <span className="adult-catalog-tag-count">已选 {selected.length}</span>}
        <Icon name="chevronDown" className="adult-catalog-tag-chevron w-4 h-4" />
      </button>
      <button type="button" className="btn-ghost btn-sm" disabled={!selected.length} onClick={onClear}>清空选择</button>
    </div>
    <div id={id} hidden={!open} className="adult-catalog-tag-panel">
      {open && <>
        {directories.length > 0 || groups.some(group => group.tags.length) ? <div className="adult-catalog-tag-options" role="group" aria-label="可筛选标签">
          {directories.length === 1 && renderGroups(directories[0].groups)}
          {directories.length > 1 && <div className="adult-tag-directories">
            {directories.map(directory => <AdultTagDirectoryPanel key={directory.name} name={directory.name}>
              {() => renderGroups(directory.groups)}
            </AdultTagDirectoryPanel>)}
          </div>}
          {renderGroups(groups)}
        </div> : <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-muted">{loading ? '正在读取短剧标签…' : emptyLabel}</p>
          {!loading && onRetry && <button type="button" className="btn-ghost btn-sm" onClick={onRetry}>重试</button>}
        </div>}
      </>}
    </div>
  </section>;
}
