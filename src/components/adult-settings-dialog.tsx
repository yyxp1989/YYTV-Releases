'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLiveQuery } from 'dexie-react-hooks';
import { api } from '@/lib/client-api';
import { adultMetadataStorage } from '@/lib/adult-library';
import { H_METADATA_TASK_INTERVAL } from '@/lib/adult-metadata';
import { useAppStore } from '@/lib/store';
import { formatCacheBytes } from '@/lib/video-cache-groups';
import { lockBodyScroll } from '@/lib/body-scroll-lock';
import type { AdultSection, AdultMediaSection } from '@/lib/adult-catalog';
import type { SourceConfig } from '@/lib/types';
import { useFocusTrap } from './use-focus-trap';
import { AdultFilterSettings } from './adult-filter-settings';
import { AdultMatchSourceSettings } from './adult-match-source-settings';
import { AdultSourceCoverStorage } from './adult-source-cover-storage';
import { JavDbAppSettings } from './javdb-app-settings';
import type { useAdultMetadata } from './use-adult-metadata';
import { JavDbLoginSettings } from './javdb-login-settings';
import { Icon } from './icon';
import { useAuth } from './auth';

const sections = [{ id: 'short', name: '短剧' }, { id: 'movie', name: '影片' }, { id: 'anime', name: '动漫' }] as const;
const panels = [{ id: 'display', name: '显示设置' }, { id: 'blocking', name: '屏蔽设置' }, { id: 'metadata', name: '补全设置' }, { id: 'accounts', name: 'JAVDB账号管理' }] as const;

type SettingsTab = typeof panels[number]['id'];

function MetadataStorageRow({ section, clearing, selected, onSelect }: {
  section: AdultMediaSection; clearing: boolean; selected: boolean; onSelect: () => void;
}) {
  const local = useLiveQuery(() => adultMetadataStorage(section).catch(() => null), [section]);
  const server = useQuery({ queryKey: ['adult-metadata-storage', section],
    queryFn: ({ signal }) => api.adultMetadataStorage(section, signal), retry: false });
  const bytes = local ? local.bytes + (server.data?.indexBytes ?? 0) : undefined;
  const cacheBytes = server.data?.cacheBytes;
  const label = section === 'movie' ? '影片' : '动漫';
  return <button type="button" className="adult-settings-storage-row btn-ghost" aria-pressed={selected} onClick={onSelect} disabled={clearing}>
    <strong>{label}</strong>
    <span>{bytes !== undefined && local ? `${local.count} 部 · 约 ${formatCacheBytes(bytes)}` : local === null ? '暂时无法统计' : '正在统计…'}
      {!!cacheBytes && <small>内存缓存 {formatCacheBytes(cacheBytes)}</small>}</span>
  </button>;
}

export function AdultSettingsDialog({ hidden, onVisibility, metadata, defaultSection, sources, blocking, onClose }: {
  hidden: AdultSection[];
  onVisibility: (section: AdultSection, visible: boolean) => void;
  metadata: ReturnType<typeof useAdultMetadata>;
  defaultSection: AdultSection;
  sources: Record<AdultMediaSection, SourceConfig[]>;
  blocking: Parameters<typeof AdultFilterSettings>[0];
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const id = useId();
  const { lanAdultPageEnabled } = useAuth();
  const availablePanels = lanAdultPageEnabled === undefined ? panels : panels.slice(0, 2);
  const [tab, setTab] = useState<SettingsTab>('display');
  const [visitedBlocking, setVisitedBlocking] = useState(false);
  const [section, setSection] = useState<AdultMediaSection>(defaultSection === 'anime' ? 'anime' : 'movie');
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const interval = useAppStore(state => state.adultMetadataTaskIntervalSeconds);
  const updateSettings = useAppStore(state => state.updateSettings);
  const [intervalDraft, setIntervalDraft] = useState<string>();
  const label = section === 'movie' ? '影片' : '动漫';
  const selectTab = (next: SettingsTab) => {
    setTab(next);
    setConfirmClear(false);
    if (next === 'blocking') setVisitedBlocking(true);
  };
  const clear = async () => {
    setConfirmClear(false);
    setMessage(undefined);
    try {
      await metadata.clearSection(section);
      setMessage({ text: `已清空${label}补全资料。` });
    } catch { setMessage({ text: `${label}补全资料未能全部清理，请重试。`, error: true }); }
  };

  useFocusTrap(true, panel);
  useEffect(() => lockBodyScroll(), []);

  return <div className="cache-modal-backdrop" onClick={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={panel} className="cache-modal adult-filter-modal adult-settings-modal" role="dialog" aria-modal="true"
      tabIndex={-1} aria-labelledby="adult-settings-title" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); if (confirmClear) setConfirmClear(false); else onClose(); }
      }}>
      <header className="cache-modal-header">
        <h2 id="adult-settings-title">H 设置</h2>
        <button type="button" aria-label="关闭 H 设置" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="adult-settings-tabs" role="tablist" aria-label="设置分类">
        {availablePanels.map(({ id: value, name }, index) => <button key={value} id={`${id}-tab-${value}`} type="button" role="tab"
          aria-selected={tab === value} aria-controls={`${id}-panel-${value}`} tabIndex={tab === value ? 0 : -1}
          onClick={() => selectTab(value)} onKeyDown={event => {
            const last = availablePanels.length - 1;
            let next: number;
            switch (event.key) {
              case 'ArrowLeft': next = (index + last) % availablePanels.length; break;
              case 'ArrowRight': next = (index + 1) % availablePanels.length; break;
              case 'Home': next = 0; break;
              case 'End': next = last; break;
              default: return;
            }
            event.preventDefault();
            const target = availablePanels[next].id;
            selectTab(target);
            document.getElementById(`${id}-tab-${target}`)?.focus();
          }}>{name}</button>)}
      </div>
      <div className="adult-settings-tabpanel" id={`${id}-panel-display`} role="tabpanel"
        aria-labelledby={`${id}-tab-display`} hidden={tab !== 'display'}>
        <div className="adult-settings-content">
          <h3>显示栏目</h3>
          {sections.map(({ id, name }) => <label className="adult-settings-visibility" key={id}>
            <span>{name}</span>
            <input type="checkbox" role="switch" checked={!hidden.includes(id)}
              onChange={event => onVisibility(id, event.target.checked)} />
          </label>)}
          <p>关闭栏目后会停止该栏目的预加载和自动补全。</p>
        </div>
      </div>
      <div className="adult-settings-tabpanel" id={`${id}-panel-blocking`} role="tabpanel"
        aria-labelledby={`${id}-tab-blocking`} hidden={tab !== 'blocking'}>
        {visitedBlocking && <AdultFilterSettings {...blocking} />}
      </div>
      <div className="adult-settings-tabpanel" id={`${id}-panel-metadata`} role="tabpanel"
        aria-labelledby={`${id}-tab-metadata`} hidden={tab !== 'metadata'}>
        {tab === 'metadata' && <div className="adult-settings-content">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div>
              <label htmlFor={`${id}-task-interval`} className="font-medium">任务间隔</label>
              <p id={`${id}-task-interval-help`}>上一项补全结束后等待的时间，影片和动漫共用。可设 1–300 秒。</p>
            </div>
            <div className="flex items-center gap-2">
              <input id={`${id}-task-interval`} aria-describedby={`${id}-task-interval-help`} type="number" step={1}
                min={H_METADATA_TASK_INTERVAL.min} max={H_METADATA_TASK_INTERVAL.max}
                className="input w-24 text-right tabular-nums" value={intervalDraft ?? interval}
                onChange={event => setIntervalDraft(event.currentTarget.value)}
                onBlur={event => {
                  const input = event.currentTarget;
                  if (input.value && input.validity.valid && input.valueAsNumber !== interval) {
                    updateSettings({ adultMetadataTaskIntervalSeconds: input.valueAsNumber });
                  }
                  setIntervalDraft(undefined);
                }}
                onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
              <span className="text-sm text-muted">秒</span>
            </div>
          </div>
          <div className="adult-settings-storage" role="group" aria-label="已补全资料与占用">
            {(['movie', 'anime'] as const).map(value => <MetadataStorageRow key={value} section={value} clearing={!!metadata.clearing}
              selected={section === value} onSelect={() => { setSection(value); setConfirmClear(false); setMessage(undefined); }} />)}
          </div>
          <AdultMatchSourceSettings sources={sources} section={section} />
          {typeof window !== 'undefined' && window.libreTVDesktop && <AdultSourceCoverStorage sources={sources} section={section} />}
          <p className="text-muted">账号、登录与取源链路已移到“JAVDB账号管理”。</p>
          <div className="adult-settings-clear">
            {confirmClear ? <>
              <p>将取消全部补全任务，并清空{label}的补全资料、缓存和补全封面。</p>
              <div><button type="button" className="btn-ghost" onClick={() => setConfirmClear(false)}>取消</button>
                <button type="button" className="btn-ghost adult-clear-button" onClick={() => void clear()}>确认清空{label}</button></div>
            </> : <button type="button" className="btn-ghost adult-clear-button" disabled={!!metadata.clearing}
              onClick={() => setConfirmClear(true)}>{metadata.clearing ? '正在清空…' : `清空${label}补全资料`}</button>}
            {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
          </div>
        </div>}
      </div>
      <div className="adult-settings-tabpanel" id={`${id}-panel-accounts`} role="tabpanel"
        aria-labelledby={`${id}-tab-accounts`} hidden={tab !== 'accounts'}>
        {tab === 'accounts' && <div className="adult-settings-content">
          <div className="adult-metadata-source-fields" role="group" aria-label="取源链路">
            <label>
              <span>取源链路</span>
              <select className="input" value={metadata.chain} disabled={!!metadata.clearing}
                onChange={event => metadata.setChain(event.target.value === 'app' ? 'app' : 'web')}>
                <option value="app">APP-API（默认）</option>
                <option value="web">网页会话（备用）</option>
              </select>
            </label>
          </div>
          <JavDbAppSettings disabled={!!metadata.clearing} onChanged={metadata.appSessionChanged} />
          <details className="javdb-backup-session">
            <summary>备用链路：JAVDB 网页会话登录</summary>
            <JavDbLoginSettings loginRequired={metadata.javDbLoginRequired} onChanged={metadata.javDbSessionChanged} />
          </details>
        </div>}
      </div>
    </section>
  </div>;
}
