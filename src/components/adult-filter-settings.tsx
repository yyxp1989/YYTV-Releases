'use client';

import { useEffect, useRef, useState } from 'react';
import { adultTagAliasKey, adultTagKey, adultTagSearchKeys, displayAdultTags } from '@/lib/adult-catalog';
import { simplifyAdultTag } from '@/lib/javdb-tag-directory';
import { lockBodyScroll } from '@/lib/body-scroll-lock';
import { defaultAdultContentFilters, type AdultContentFilters } from '@/lib/adult-content-filters';
import type { HgTagGroup } from '@/lib/types';
import { Icon } from './icon';
import { useFocusTrap } from './use-focus-trap';

export function AdultFilterSettings({ filters, groups, discoveredTags, loadingTags, onClose, onSave }: {
  filters: AdultContentFilters;
  groups: HgTagGroup[];
  discoveredTags: string[];
  loadingTags: boolean;
  onClose: () => void;
  onSave: (filters: AdultContentFilters) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [keywords, setKeywords] = useState(filters.keywords.join('\n'));
  const [blockedTags, setBlockedTags] = useState(() => displayAdultTags(filters.tags));
  const [tagQuery, setTagQuery] = useState('');

  useFocusTrap(true, panel);
  useEffect(() => lockBodyScroll(), []);

  const namedGroups = groups.map(group => ({ ...group, tags: displayAdultTags(group.tags) }));
  const listedTags = new Set(namedGroups.flatMap(group => group.tags.map(adultTagAliasKey)));
  const unlisted = displayAdultTags([...defaultAdultContentFilters().tags, ...discoveredTags, ...blockedTags])
    .filter(tag => !listedTags.has(adultTagAliasKey(tag)));
  const tagGroups = unlisted.length ? [...namedGroups, { name: '其他片目标签', tags: unlisted }] : namedGroups;
  const search = adultTagKey(simplifyAdultTag(tagQuery));
  const visibleGroups = tagGroups.map(group => ({ ...group, tags: group.tags.filter(tag => adultTagSearchKeys(tag).some(key => key.includes(search))) }))
    .filter(group => group.tags.length > 0);
  const selected = new Set(blockedTags.map(adultTagAliasKey));

  return <div className="cache-modal-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={panel} role="dialog" aria-modal="true" aria-labelledby="adult-filter-title" tabIndex={-1} className="cache-modal adult-filter-modal"
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <header className="cache-modal-header">
        <div><h2 id="adult-filter-title">屏蔽设置</h2><p>应用于 H 分页的短剧、影片和动漫。</p></div>
        <button type="button" aria-label="关闭屏蔽设置" onClick={onClose}><Icon name="close" /></button>
      </header>
      <form id="adult-filter-form" className="adult-filter-body" onSubmit={event => {
        event.preventDefault();
        onSave({ keywords: keywords.split(/[\n,，;；]+/), tags: blockedTags });
      }}>
        <label className="adult-filter-keywords" htmlFor="adult-filter-keywords">
          <span>屏蔽关键词</span>
          <textarea id="adult-filter-keywords" className="input" rows={3} maxLength={8100}
            value={keywords} onChange={event => setKeywords(event.target.value)} aria-describedby="adult-filter-keyword-hint" />
          <small id="adult-filter-keyword-hint">用换行或逗号分隔。匹配片名和标签。</small>
        </label>
        <fieldset className="adult-filter-tag-groups">
          <legend>屏蔽标签 <small aria-live="polite">已选 {blockedTags.length} 个</small></legend>
          {tagGroups.length > 0 && <input className="input adult-filter-tag-search" type="search" aria-label="搜索可屏蔽标签"
            placeholder="搜索可屏蔽标签…" value={tagQuery} onChange={event => setTagQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />}
          {visibleGroups.map(group => <div key={group.name} className="adult-filter-tag-group">
            <h3>{group.name}</h3>
            <div>{group.tags.map(tag => <label key={tag} className="adult-filter-tag">
              <input type="checkbox" checked={selected.has(adultTagAliasKey(tag))} onChange={event => {
                const checked = event.target.checked;
                setBlockedTags(tags => checked ? [...tags, tag] : tags.filter(value => adultTagAliasKey(value) !== adultTagAliasKey(tag)));
              }} />
              <span>{tag}</span>
            </label>)}</div>
          </div>)}
          {visibleGroups.length === 0 && <p className="text-muted text-sm" role="status">
            {loadingTags ? '正在读取片源标签…' : search ? '没有匹配的标签' : '已启用的点播源暂未提供标签'}
          </p>}
        </fieldset>
      </form>
      <footer className="cache-modal-footer adult-filter-footer">
        <button type="button" className="btn-ghost" disabled={!keywords && !blockedTags.length} onClick={() => { setKeywords(''); setBlockedTags([]); }}>清空规则</button>
        <div><button type="button" className="btn-ghost" onClick={onClose}>取消</button>
          <button type="submit" className="btn-primary" form="adult-filter-form">保存</button></div>
      </footer>
    </section>
  </div>;
}
