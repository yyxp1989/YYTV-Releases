'use client';

import { useAppStore } from '@/lib/store';
import { sourceIdentity } from '@/lib/source-policy';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import type { SourceConfig } from '@/lib/types';

export function AdultMatchSourceSettings({ sources, section: selected }: {
  sources: Record<AdultMediaSection, SourceConfig[]>;
  section: AdultMediaSection;
}) {
  const selection = useAppStore(state => state.adultMatchSources);
  return <section aria-label="匹配来源" className="adult-source-cover-storage">
    <h3>匹配来源</h3>
    <p>仅从勾选的来源查找片源和比对封面。按影片、动漫独立保存。</p>
    {(['movie', 'anime'] as const).map(section => {
      const label = section === 'movie' ? '影片' : '动漫';
      const enabled = sources[section];
      const keys = enabled.map(source => sourceIdentity(source.url));
      const checked = new Set(selection[section] ?? keys);
      const count = keys.filter(key => checked.has(key)).length;
      const save = (next: string[] | undefined) => {
        const state = useAppStore.getState();
        state.updateSettings({ adultMatchSources: { ...state.adultMatchSources, [section]: next } });
      };
      return <details key={section} open={section === selected}>
        <summary><strong>{label}</strong><span className="tabular-nums">{count} / {keys.length} 已选</span></summary>
        {keys.length ? <fieldset className="mx-3 mb-2 min-w-0" aria-label={label + '匹配来源'}>
          <div className="mb-1 flex flex-wrap gap-1">
            <button type="button" className="btn-ghost btn-sm" disabled={selection[section] === undefined} onClick={() => save(undefined)}>全选</button>
            <button type="button" className="btn-ghost btn-sm" disabled={!count} onClick={() => save([])}>清空选择</button>
          </div>
          <div className="grid gap-2 pb-2 sm:grid-cols-2">
            {enabled.map((source, index) => <label key={source.key} className="flex min-w-0 items-start gap-2 break-words text-sm">
              <input type="checkbox" className="mt-0.5 shrink-0" checked={checked.has(keys[index])}
                onChange={event => {
                  const current = useAppStore.getState().adultMatchSources[section] ?? keys;
                  const next = new Set(current);
                  if (event.currentTarget.checked) next.add(keys[index]);
                  else next.delete(keys[index]);
                  save([...next]);
                }} />
              <span className="min-w-0 break-all">{source.name}</span>
            </label>)}
          </div>
        </fieldset> : <p className="px-3 pb-2">暂无已启用的来源。</p>}
      </details>;
    })}
  </section>;
}
