'use client';
import { lockBodyScroll } from '@/lib/body-scroll-lock';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { useShallow } from 'zustand/react/shallow';
import { db } from '@/lib/db';
import type { HongguoCacheItem, HongguoCacheKind, HongguoCacheSummary } from '@/lib/hongguo';
import { deleteVideoCaches, getCacheSummary, loadCacheSettings, saveCacheSettings, suspendVideoCacheWrites } from '@/lib/video-cache';
import { formatCacheBytes, groupVideoCache } from '@/lib/video-cache-groups';
import { getNextEpisodePrefetcher, getVideoPrefetcher } from '@/lib/video-prefetcher';
import { isFixedAdultSource } from '@/lib/source-policy';
import { useAppStore } from '@/lib/store';
import { formatRelativeTime } from '@/lib/utils';
import { matchingSourceCheck, sourceVodTags } from '@/lib/vod-source-tags';
import { Icon } from './icon';
import { SmartImage } from './smart-image';
import { useFocusTrap } from './use-focus-trap';
import { useToast } from './toast';
import { useDesktopMedia } from './use-desktop-media';
import { ToggleRow } from './settings-shared';

export function VideoCacheControl() {
  const enabled = useDesktopMedia();
  return enabled ? <DesktopVideoCacheControl /> : null;
}

function DesktopVideoCacheControl() {
  const [open, setOpen] = useState(false);
  const [shortCache, setShortCache] = useState<HongguoCacheSummary | null>(null);
  const summary = useLiveQuery(getCacheSummary, []);
  useEffect(() => {
    let active = true;
    const load = () => {
      if (document.hidden) return;
      void window.libreTVDesktop?.shortDramaCache?.().then(value => { if (active) setShortCache(value); }).catch(() => {});
    };
    load();
    const timer = open ? undefined : window.setInterval(load, 20_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [open]);
  const dramaBytes = (shortCache?.online.bytes || 0) + (shortCache?.compat.bytes || 0);
  const usage = summary ? formatCacheBytes(summary.bytes + dramaBytes) : '…';
  return <><button type="button" className="cache-nav" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={`视频缓存，${summary ? `已占用 ${usage}` : '正在统计'}`} data-tooltip={summary ? `视频缓存 · ${usage}` : "视频缓存 · 正在统计"}><Icon name="database" className="w-4 h-4" /><span className="cache-nav-label">缓存</span><span className="cache-nav-bytes">{usage}</span></button>
    {open && createPortal(<VideoCacheManager onClose={() => setOpen(false)} shortCache={shortCache} setShortCache={setShortCache} />, document.body)}
  </>;
}

function VideoCacheManager({ onClose, shortCache, setShortCache }: {
  onClose: () => void;
  shortCache: HongguoCacheSummary | null;
  setShortCache: (value: HongguoCacheSummary) => void;
}) {
  const [cacheEnabled, setCacheEnabled] = useState(() => loadCacheSettings().enabled);
  const [selectedScope, setScope] = useState<'film' | 'drama' | 'h'>('film');
  const [dramaError, setDramaError] = useState('');
  const panel = useRef<HTMLElement>(null), selectAll = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(''), [selected, setSelected] = useState<Set<string>>(() => new Set()), [busy, setBusy] = useState(''), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const { adultPageEnabled, customAPIs, envSources, sourceChecks, vodSourceTags } = useAppStore(useShallow(state => ({
    adultPageEnabled: state.adultPageEnabled, customAPIs: state.customAPIs, envSources: state.envSources,
    sourceChecks: state.sourceChecks, vodSourceTags: state.vodSourceTags,
  })));
  const scope = selectedScope === 'h' && !adultPageEnabled ? 'film' : selectedScope;
  const legacySources = useMemo(() => {
    const map = new Map<string, 'adult' | 'mixed' | 'film'>();
    for (const source of [...customAPIs, ...envSources]) {
      const check = matchingSourceCheck(source, sourceChecks[source.key]);
      if (isFixedAdultSource(source) || (check?.categoryEvidence === 'catalog' && check.categories?.length &&
        check.categories.every(row => row.kind === 'adult'))) map.set(source.key, 'adult');
      else if (check?.categories?.some(row => row.kind === 'adult') || sourceVodTags(source, check, vodSourceTags).has('adult')) map.set(source.key, 'mixed');
      else if (check?.categoryEvidence === 'catalog') map.set(source.key, 'film');
    }
    return map;
  }, [customAPIs, envSources, sourceChecks, vodSourceTags]);
  const data = useLiveQuery(async () => {
    try { const [metas, history] = await Promise.all([db.segmentMeta.toArray(), db.history.toArray()]); return { groups: groupVideoCache(metas, history, legacySources), error: '' }; }
    catch { return { groups: [], error: '暂时无法读取缓存，请重试' }; }
  }, [revision, legacySources]);
  const { film, h } = useMemo(() => {
    const groups = data?.groups ?? [];
    return {
      film: groups.filter(group => !group.isAdult).map(group => !adultPageEnabled && group.unclassified
        ? { ...group, title: '旧版视频缓存', pic: undefined, year: undefined } : group),
      h: groups.filter(group => group.isAdult),
    };
  }, [data, adultPageEnabled]);
  const groups = scope === 'h' ? h : film;
  const visible = useMemo(() => groups.filter((group) => group.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())), [groups, query]);
  const chosen = groups.filter((group) => selected.has(group.id));
  const filmBytes = film.reduce((total, group) => total + group.bytes, 0), hBytes = h.reduce((total, group) => total + group.bytes, 0);
  const selectedBytes = chosen.reduce((total, group) => total + group.bytes, 0);
  const scopeLabel = scope === 'h' ? 'H 缓存' : '影视缓存';
  const chooseScope = (next: typeof scope) => {
    setScope(next); setQuery(''); setSelected(new Set()); setError('');
  };
  const allVisible = visible.length > 0 && visible.every((group) => selected.has(group.id));
  const mode = useAppStore((state) => state.imageProxyMode), proxy = useAppStore((state) => state.customImageProxy);
  const { toast } = useToast();
  useFocusTrap(true, panel);
  useEffect(() => {
    const resume = suspendVideoCacheWrites();
    getVideoPrefetcher().stop(); getNextEpisodePrefetcher().stop();
    const unlockScroll = lockBodyScroll();
    return () => { unlockScroll(); resume(); };
  }, []);
  useEffect(() => { if (selectAll.current) selectAll.current.indeterminate = !allVisible && visible.some((group) => selected.has(group.id)); }, [allVisible, visible, selected]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [busy, onClose]);
  const clear = async (all: boolean) => {
    setBusy(all ? 'all' : 'selected'); setError('');
    try {
      await deleteVideoCaches((all ? groups : chosen).flatMap((group) => group.episodeKeys));
      setSelected(new Set()); toast(all ? `已清空${scopeLabel}` : `已清理 ${chosen.length} 部影片的缓存`, 'success');
    } catch (reason) { setError(reason instanceof Error && reason.message === '部分缓存未能清理，请重试' ? reason.message : '缓存清理未完成，请重试'); }
    finally { setRevision((value) => value + 1); setBusy(''); }
  };

  const manageShortCache = async (kind?: HongguoCacheKind) => {
    setBusy(kind || 'refresh');
    setDramaError('');
    try {
      const result = await window.libreTVDesktop!.shortDramaCache(kind);
      setShortCache(result);
      if (kind) {
        const current = result[kind];
        if (kind === 'compat' && result.compat.blocked) setDramaError('请先退出短剧播放或等待转码、投屏结束，再清理兼容缓存。');
        else if (current.failed) setDramaError('部分短剧缓存未能清理，请重试。');
        else toast(current.removed ? `已清理 ${current.removed} 项短剧缓存` : '暂无可清理的短剧缓存', 'success');
      }
    } catch { setDramaError(kind ? '短剧缓存清理未完成，请重试。' : '暂时无法读取短剧缓存，请刷新。'); }
    finally { setBusy(''); }
  };

  const dramaBytes = (shortCache?.online.bytes || 0) + (shortCache?.compat.bytes || 0);
  const visibleBytes = filmBytes + dramaBytes + (adultPageEnabled ? hBytes : 0);
  return <div className="cache-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={panel} className="cache-modal video-cache-modal" role="dialog" aria-modal="true" aria-label="视频缓存" aria-describedby="video-cache-description" tabIndex={-1}>
      <header className="cache-modal-header"><div><h2>视频缓存 <span>{data ? formatCacheBytes(visibleBytes) : '正在统计…'}</span></h2><p id="video-cache-description">按内容管理播放缓存。下载成品与观看进度会保留。</p></div><button type="button" aria-label="关闭缓存管理" title="关闭" disabled={!!busy} onClick={onClose}><Icon name="close" /></button></header>
      {(window.libreTVDesktop?.shortDramaCache || adultPageEnabled) && <div className="cache-scope" role="group" aria-label="缓存类型">
        <button type="button" aria-pressed={scope === 'film'} disabled={!!busy} onClick={() => chooseScope('film')}>影视缓存 <small>{data ? formatCacheBytes(filmBytes) : '…'}</small></button>
        {window.libreTVDesktop?.shortDramaCache && <button type="button" aria-pressed={scope === 'drama'} disabled={!!busy} onClick={() => {
          chooseScope('drama'); void manageShortCache();
        }}>短剧缓存 <small>{shortCache ? formatCacheBytes(dramaBytes) : '…'}</small></button>}
        {adultPageEnabled && <button type="button" aria-pressed={scope === 'h'} disabled={!!busy} onClick={() => chooseScope('h')}>H <small>{data ? formatCacheBytes(hBytes) : '…'}</small></button>}
      </div>}
      {scope !== 'drama' ? <>
      <div className="cache-preferences"><ToggleRow label="开启本地视频缓存" description={cacheEnabled ? '自动缓存当前及后续视频片段，仅保存在这台 Mac。' : '已停止新增缓存，已有缓存仍可在下方清理。'} checked={cacheEnabled} onChange={(enabled) => setCacheEnabled(saveCacheSettings({ enabled }).enabled)} /></div>
      <div className="cache-modal-tools"><input className="input" type="search" aria-label="搜索缓存影片" placeholder="搜索缓存影片…" value={query} onChange={(event) => setQuery(event.target.value)} disabled={!!busy} /><label><input ref={selectAll} type="checkbox" aria-label="全选当前列表" checked={allVisible} disabled={!!busy || !visible.length} onChange={() => setSelected((previous) => { const next = new Set(previous); for (const group of visible) { if (allVisible) next.delete(group.id); else next.add(group.id); } return next; })} />全选当前列表</label><span>{groups?.length || 0} 部影片</span></div>
      {(error || data?.error) && <div role="alert" className="cache-error">{error || data?.error}<button type="button" className="btn-ghost btn-sm" disabled={!!busy} onClick={() => { setError(''); setRevision((value) => value + 1); }}>刷新列表</button></div>}
      <div className="cache-modal-list">
        {!data ? <p role="status" className="cache-empty">正在读取视频缓存…</p> : data.error ? <p className="cache-empty">缓存列表暂不可用。</p> : !groups?.length ? <div className="cache-empty"><Icon name="database" className="w-9 h-9" /><h3>暂无视频缓存</h3><p>观看影片时产生的本地缓存会显示在这里。</p></div> : !visible.length ? <p className="cache-empty">没有符合条件的缓存影片</p> : <ul>{visible.map((group) => <li key={group.id} data-cache-group={group.id}><label className={`cache-entry${selected.has(group.id) ? ' is-selected' : ''}`}>
          <input type="checkbox" aria-label={`选择《${group.title}》${group.year ? `（${group.year}）` : ''}的缓存`} checked={selected.has(group.id)} disabled={!!busy} onChange={() => setSelected((previous) => { const next = new Set(previous); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next; })} />
          <span className="cache-entry-cover">{group.pic ? <SmartImage url={group.pic} mode={mode} customProxy={proxy} alt="" className="poster-image" /> : <Icon name="database" />}</span>
          <span className="cache-entry-copy"><strong>{group.title}</strong><span>{[group.year, group.sourceKeys.length > 1 ? `${group.sourceKeys.length} 个来源` : '本地播放缓存'].filter(Boolean).join(' · ')}</span><span>最近使用 {formatRelativeTime(group.lastAccess)}</span></span><strong className="cache-entry-bytes">{formatCacheBytes(group.bytes)}</strong>
        </label></li>)}</ul>}
      </div>
      <footer className="cache-modal-footer"><p>{chosen.length ? `已选 ${chosen.length} 部 · ${formatCacheBytes(selectedBytes)}` : '选择影片，批量清理缓存'}</p><div><button type="button" className="btn-ghost" disabled={!!busy || !groups.length} onClick={() => void clear(true)}>{busy === 'all' ? '正在清空…' : `清空${scopeLabel}`}</button><button type="button" className="btn-primary" disabled={!!busy || !chosen.length} onClick={() => void clear(false)}>{busy === 'selected' ? '正在清理…' : `清理已选${chosen.length ? `（${chosen.length}）` : ''}`}</button></div></footer>
      </> : <>
        {dramaError && <div role="alert" className="cache-error">{dramaError}</div>}
        <div className="cache-modal-list short-drama-cache-list">
          <div className="short-drama-cache-row">
            <div><h3>在线播放缓存</h3><p>短剧播放时产生的临时数据。在用的内容会保留。</p></div>
            <strong>{shortCache ? formatCacheBytes(shortCache.online.bytes) : '…'}</strong>
            <button type="button" className="btn-ghost" disabled={!!busy || !shortCache || shortCache.online.count <= shortCache.online.protectedCount} onClick={() => void manageShortCache('online')}>{busy === 'online' ? '正在清理…' : '清理在线播放缓存'}</button>
          </div>
          <DramaCacheItems summary={shortCache?.online} />
          <div className="short-drama-cache-row">
            <div><h3>兼容播放缓存</h3><p>为兼容解码生成的转码文件。播放、转码或投屏时可稍后清理。</p></div>
            <strong>{shortCache ? formatCacheBytes(shortCache.compat.bytes) : '…'}</strong>
            <button type="button" className="btn-ghost" disabled={!!busy || !shortCache?.compat.count || shortCache.compat.blocked} onClick={() => void manageShortCache('compat')}>{busy === 'compat' ? '正在清理…' : '清理兼容播放缓存'}</button>
          </div>
          <DramaCacheItems summary={shortCache?.compat} />
        </div>
        <footer className="cache-modal-footer"><p role="status">{busy === 'refresh' ? '正在统计短剧缓存…' : shortCache?.online.protectedCount ? `${shortCache.online.protectedCount} 项在线播放缓存正在使用` : '短剧缓存由红果模块管理'}</p><div><button type="button" className="btn-ghost" disabled={!!busy} onClick={() => void manageShortCache()}>刷新短剧缓存</button></div></footer>
      </>}
    </section>
  </div>;
}

function DramaCacheItems({ summary }: { summary?: { count: number; items?: HongguoCacheItem[] } }) {
  if (!summary?.count) return null;
  const items = summary.items || [];
  const unattributed = summary.count - items.reduce((total, row) => total + row.count, 0);
  return <ul className="short-drama-cache-items">
    {items.map(item => <li key={item.title}>
      <span><strong>{item.title}</strong>{!!item.episodes.length && <small>第 {[...item.episodes].sort((a, b) => a - b).join('、')} 集</small>}</span>
      <small>{formatCacheBytes(item.bytes)}</small>
    </li>)}
    {unattributed > 0 && <li><small>{unattributed} 项旧缓存未关联剧名</small></li>}
  </ul>;
}
