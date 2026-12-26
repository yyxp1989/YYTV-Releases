'use client';

import { useMemo, useState } from 'react';
import { adultJavDbTagDirectories, adultTagAliasKey, adultTagKey, adultTagSearchKeys, displayAdultTags, type AdultTagGroup } from '@/lib/adult-catalog';
import { simplifyAdultTag } from '@/lib/javdb-tag-directory';
import { defaultAdultContentFilters, type AdultContentFilters } from '@/lib/adult-content-filters';
import type { HgTagGroup } from '@/lib/types';
import { AdultTagDirectoryPanel } from './adult-tag-directory-panel';

const javDbDirectories = [...adultJavDbTagDirectories.movie.map(directory => ({ ...directory, name: `影片 · ${directory.name}` })),
  ...adultJavDbTagDirectories.anime];

export function AdultFilterSettings({ filters, groups, discoveredTags, loadingTags, onSave }: {
  filters: AdultContentFilters;
  groups: HgTagGroup[];
  discoveredTags: string[];
  loadingTags: boolean;
  onSave: (filters: AdultContentFilters) => void;
}) {
  const [keywords, setKeywords] = useState(filters.keywords.join('\n'));
  const [blockedTags, setBlockedTags] = useState(() => displayAdultTags(filters.tags));
  const [tagQuery, setTagQuery] = useState('');

  const directories = useMemo(() => groups.length
    ? [{ name: '短剧', groups: groups.map(group => ({ ...group, tags: displayAdultTags(group.tags) })) }, ...javDbDirectories]
    : javDbDirectories, [groups]);
  const listedTags = useMemo(() => new Set(directories.flatMap(directory => directory.groups.flatMap(group => group.tags.map(adultTagKey)))), [directories]);
  const unlisted = displayAdultTags([...defaultAdultContentFilters().tags, ...discoveredTags, ...blockedTags])
    .filter(tag => !listedTags.has(adultTagKey(tag)));
  const search = adultTagKey(simplifyAdultTag(tagQuery));
  const findGroups = (entries: AdultTagGroup[]) => search
    ? entries.map(group => ({ ...group, tags: group.tags.filter(tag => adultTagSearchKeys(tag).some(key => key.includes(search))) }))
      .filter(group => group.tags.length)
    : entries;
  const visibleDirectories = directories.map(directory => ({ ...directory, groups: findGroups(directory.groups) }))
    .filter(directory => directory.groups.length);
  const otherGroups = unlisted.length ? findGroups([{ name: '其他片目标签', tags: unlisted }]) : [];
  const selected = new Set(blockedTags.map(adultTagAliasKey));
  const renderGroups = (entries: AdultTagGroup[]) => entries.map(group => <div key={group.name} className="adult-filter-tag-group">
    <h4>{group.name}</h4>
    <div>{group.tags.map(tag => <label key={tag} className="adult-filter-tag">
      <input type="checkbox" checked={selected.has(adultTagAliasKey(tag))} onChange={event => {
        const checked = event.target.checked;
        setBlockedTags(tags => checked ? [...new Set([...tags, tag])] : tags.filter(value => adultTagAliasKey(value) !== adultTagAliasKey(tag)));
      }} />
      <span>{tag}</span>
    </label>)}</div>
  </div>);

  return <>
      <form id="adult-filter-form" className="adult-filter-body" onSubmit={event => {
        event.preventDefault();
        onSave({ keywords: keywords.split(/[\n,，;；]+/), tags: blockedTags });
      }}>
        <p className="text-muted text-sm">所有榜单均跳过屏蔽规则。</p>
        <label className="adult-filter-keywords" htmlFor="adult-filter-keywords">
          <span>屏蔽关键词</span>
          <textarea id="adult-filter-keywords" className="input" rows={3} maxLength={8100}
            value={keywords} onChange={event => setKeywords(event.target.value)} aria-describedby="adult-filter-keyword-hint" />
          <small id="adult-filter-keyword-hint">用换行或逗号分隔。匹配片名和标签。</small>
        </label>
        <fieldset className="adult-filter-tag-groups">
          <legend>屏蔽标签 <small aria-live="polite">已选 {blockedTags.length} 个</small></legend>
          <input className="input adult-filter-tag-search" type="search" aria-label="搜索可屏蔽标签"
            placeholder="搜索可屏蔽标签…" value={tagQuery} onChange={event => setTagQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
          {renderGroups(otherGroups)}
          {visibleDirectories.length > 0 && <div className="adult-tag-directories">
            {visibleDirectories.map(directory => search
              ? <section key={directory.name} aria-label={directory.name}>
                <h3>{directory.name}</h3>{renderGroups(directory.groups)}
              </section>
              : <AdultTagDirectoryPanel key={directory.name} name={directory.name}>
                {() => renderGroups(directory.groups)}
              </AdultTagDirectoryPanel>)}
          </div>}
          {visibleDirectories.length === 0 && otherGroups.length === 0 && <p className="text-muted text-sm" role="status">
            {loadingTags ? '正在读取片源标签…' : '没有匹配的标签'}
          </p>}
        </fieldset>
      </form>
      <footer className="cache-modal-footer adult-filter-footer">
        <button type="button" className="btn-ghost" disabled={!keywords && !blockedTags.length} onClick={() => { setKeywords(''); setBlockedTags([]); }}>清空规则</button>
        <div><button type="submit" className="btn-primary" form="adult-filter-form">保存屏蔽规则</button></div>
      </footer>
  </>;
}
