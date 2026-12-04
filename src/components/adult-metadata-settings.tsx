'use client';

import { useState } from 'react';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import { adultMetadataLabel, adultMetadataProviders, type AdultMetadataProvider } from '@/lib/adult-metadata';
import { adultMetadataReplacementJobs, countAdultMetadataTitles, type AdultMetadataReplacementJob, type BoundAdultMetadata } from '@/lib/adult-library';
import type { AdultMetadataReplacementProgress } from './use-adult-metadata';

export function AdultMetadataSettings({ section, rows, progress, onStart, disabled }: {
  section: AdultMediaSection;
  rows: BoundAdultMetadata[] | null | undefined;
  disabled: boolean;
  progress?: AdultMetadataReplacementProgress;
  onStart: (jobs: AdultMetadataReplacementJob[]) => void;
}) {
  const [source, setSource] = useState<AdultMetadataProvider>();
  const [target, setTarget] = useState<AdultMetadataProvider>();
  if (section === 'anime') return <p className="text-sm text-muted">动漫资料由 JavDB 补全。</p>;
  const sources: readonly AdultMetadataProvider[] = adultMetadataProviders[section];
  const counts = sources.map(provider => ({
    provider, titles: countAdultMetadataTitles(section, (rows ?? []).filter(row => row.match.provider === provider)),
  }));
  const active = source ?? counts.find(entry => entry.titles > 0)?.provider;
  const jobs = rows && active && target ? adultMetadataReplacementJobs(section, rows, active, target) : [];
  const selected = counts.find(entry => entry.provider === active)?.titles ?? 0;
  const tagCount = section === 'movie' && active === 'jav321'
    ? countAdultMetadataTitles(section, (rows ?? []).filter(row => row.match.provider === active && row.match.tagSource === 'JavDB')) : 0;
  const activeProgress = progress?.section === section ? progress : undefined;
  const running = progress?.state === 'running';
  const ready = !!rows?.length && !running && !disabled;

  return <>
      <form id="adult-metadata-settings-form" className="adult-metadata-settings-body" onSubmit={event => {
        event.preventDefault();
        if (ready && jobs.length) {
          setSource(active);
          onStart(jobs);
        }
      }}>
        {rows?.length ? <div className="adult-metadata-source-fields">
          <label>
            <span>现有补全源</span>
            <select className="input" value={active ?? ''} disabled={running || disabled} onChange={event => {
              setSource(sources.find(provider => provider === event.target.value));
              setTarget(undefined);
            }}>
              {counts.map(({ provider, titles }) => <option key={provider} value={provider} disabled={!titles}>
                {adultMetadataLabel(provider)} · {titles} 部
              </option>)}
            </select>
          </label>
          <label>
            <span>新的补全源</span>
            <select className="input" value={target ?? ''} disabled={running || disabled} onChange={event => {
              setTarget(sources.find(provider => provider === event.target.value && provider !== active));
            }}>
              <option value="">选择补全源</option>
              {sources.filter(provider => provider !== active).map(provider => <option key={provider} value={provider}>{adultMetadataLabel(provider)}</option>)}
            </select>
          </label>
          {tagCount > 0 && <p>其中 {tagCount} 部的标签由 JavDB 补齐。</p>}
          {target && jobs.length < selected && <p>有 {selected - jobs.length} 部缺少可核对的编号，将跳过替换。</p>}
        </div> : <p role="status">{rows === undefined ? '正在读取片库…' : rows === null ? '暂时无法读取片库。' : '片库暂无已补全片目。'}</p>}
        {activeProgress ? <div className="adult-metadata-replace-progress" role="status">
          <strong>{activeProgress.state === 'running' ? '正在替换资料' : activeProgress.state === 'complete' ? '批量替换完成' : activeProgress.error}</strong>
          <progress aria-label="替换进度" max={activeProgress.total} value={activeProgress.checked} />
          <span>已处理 {activeProgress.checked} / {activeProgress.total} 部 · 已替换 {activeProgress.updated} 部
            {activeProgress.unmatched ? ' · 未替换 ' + activeProgress.unmatched + ' 部' : ''}</span>
        </div> : running && <p role="status">另一分类正在替换资料。</p>}
      </form>
      <div className="adult-metadata-replace-actions">
        <button type="submit" form="adult-metadata-settings-form" className="btn-primary" disabled={!ready || !jobs.length}>
          {running ? '正在替换…' : jobs.length ? '替换 ' + jobs.length + ' 部' : '批量替换'}
        </button>
      </div>
  </>;
}
