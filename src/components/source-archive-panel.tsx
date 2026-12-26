'use client';

import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useLiveQuery } from 'dexie-react-hooks';
import { libraryDB } from '@/lib/books/storage';
import { activeBookSources } from '@/lib/books/source-groups';
import { sourceContentType } from '@/lib/books/comics';
import { checkCleanImportFiles, readSourceArchive, SOURCE_ARCHIVE_PARTS, writeSourceArchive, type SourceArchiveFile, type SourceArchiveKind } from '@/lib/source-archive';
import { useAppStore } from '@/lib/store';
import { enabledVodCollections } from '@/lib/vod-collections';
import { sourceVodTags } from '@/lib/vod-source-tags';
import { enabledLiveSourceRows } from '@/lib/live-source-export';
import { downloadSourceFile } from '@/lib/source-export';
import { planLiveSourceImport } from '@/lib/source-import';
import { api } from '@/lib/client-api';
import { describeParseStats } from '@/lib/tvbox-parser';
import type { SourceConfig, SourceListPayload } from '@/lib/types';
import { ClearSourcesDialog } from './clear-sources-dialog';
import { BookSourceFileStep } from './books/book-source-file-step';
import { Icon } from './icon';
import { useToast } from './toast';
import { useVodSourceImport, VodSourceFileReview } from './vod-source-import';
import { VodSourceClassification } from './vod-source-classification';

export function SourceArchivePanel() {
  const library = useLiveQuery(() => libraryDB.transaction('r', [libraryDB.sources, libraryDB.sourceGroups],
    () => Promise.all([libraryDB.sources.toArray(), libraryDB.sourceGroups.toArray()])), []);
  const state = useAppStore(useShallow(state => ({
    envSources: state.envSources, customAPIs: state.customAPIs, selectedKeys: state.selectedKeys,
    subscriptions: state.subscriptions, sourcePreferences: state.sourcePreferences, vodSourceTags: state.vodSourceTags,
    liveEnvSources: state.liveEnvSources, liveSubscriptions: state.liveSubscriptions, liveSelectedUrls: state.liveSelectedUrls,
  })));
  const [excluded, setExcluded] = useState<SourceArchiveKind[]>([]);
  const [files, setFiles] = useState<SourceArchiveFile[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const vod = enabledVodCollections(state);
  const books = library ? activeBookSources(...library) : [];
  const live = enabledLiveSourceRows(state);
  const counts = { vod: vod.reduce((count, collection) => count + collection.rows.length, 0), text: 0, comic: 0, live: live.length };
  for (const source of books) counts[sourceContentType(source)]++;
  const hasSources = Boolean(state.envSources.length || state.customAPIs.length || state.subscriptions.length ||
    state.liveEnvSources.length || state.liveSubscriptions.length || library?.[0].length ||
    library?.[1].some(group => group.kind === 'subscription'));
  const available = SOURCE_ARCHIVE_PARTS.filter(part => counts[part.id] > 0);
  const selected = new Set(available.filter(part => !excluded.includes(part.id)).map(part => part.id));

  async function save() {
    setBusy(true);
    setError('');
    try {
      const blob = await writeSourceArchive({ vod, books, live, tags: state.vodSourceTags }, selected);
      downloadSourceFile(blob, `YYTV-数据源-${new Date().toLocaleDateString('sv-SE')}.zip`);
      toast('已导出数据源 ZIP', 'success');
    } catch (error) {
      setError(error instanceof Error ? error.message : '数据源导出失败');
    } finally {
      setBusy(false);
    }
  }

  async function read(file: File) {
    setBusy(true);
    setError('');
    try { setFiles(await readSourceArchive(file)); }
    catch (error) {
      const message = error instanceof Error && /ZIP|大小|数据源|JSON/.test(error.message) && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message : '无法读取数据源 ZIP，文件可能已损坏';
      setError(message);
    } finally { setBusy(false); }
  }

  return <section className="space-y-3">
    <p className="text-sm text-muted">勾选要导出的源类型，各类已启用的源保存为独立 JSON。</p>
    {available.length > 0 ? <div className="divide-y divide-line border-y border-line">
      {available.map(({ id, label }) => <label key={id} className="flex items-center gap-2 py-2.5 text-sm">
        <input type="checkbox" className="size-4 accent-accent" disabled={busy} checked={selected.has(id)}
          onChange={event => setExcluded(current => event.target.checked ? current.filter(value => value !== id) : [...current, id])} />
        <span className="flex-1">{label}</span><span className="tabular-nums text-muted">{counts[id]} 个已启用</span>
      </label>)}
    </div> : <p className="py-2 text-sm text-muted">{library ? '暂无已启用的数据源' : '正在读取源清单…'}</p>}
    {error && <p role="alert" className="break-words text-sm text-warning">{error}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {busy && <span role="status" className="mr-auto text-sm text-muted">正在处理 ZIP…</span>}
      <input type="file" ref={input} hidden accept=".zip,application/zip" aria-label="数据源 ZIP 文件"
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void read(file); }} />
      <button type="button" className="btn-ghost mr-auto text-danger" disabled={busy || !library || !hasSources}
        onClick={() => setConfirmClear(true)}>清空全部数据源</button>
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => input.current?.click()}>导入 ZIP</button>
      <button type="button" className="btn-primary" disabled={busy || !library || !selected.size} onClick={() => void save()}>导出 ZIP</button>
    </div>
    {confirmClear && <ClearSourcesDialog onClose={() => setConfirmClear(false)} onCleared={() => {
      setConfirmClear(false);
      setExcluded([]);
      toast('已清空全部数据源', 'success');
    }} />}
    {files.length > 0 && <SourceArchiveImport files={files} hasSources={hasSources} onClose={() => setFiles([])} />}
  </section>;
}

function SourceArchiveImport({ files, hasSources, onClose }: { files: SourceArchiveFile[]; hasSources: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [results, setResults] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [started, setStarted] = useState(false);
  const [clean, setClean] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const part = started ? files[results.length] : undefined;

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  const advance = (summary: string) => {
    setResults(current => [...current, summary]);
    heading.current?.focus();
  };

  return <dialog ref={dialog} aria-labelledby="source-archive-title"
    className="fixed inset-0 !m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[600px] flex-col overflow-hidden rounded-xl bg-surface-raised text-content shadow-2xl backdrop:bg-black/70 open:flex"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!working) onClose(); }}>
    <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-5 py-4">
      <div>
        <h2 id="source-archive-title" ref={heading} tabIndex={-1} className="text-base font-semibold">导入数据源包</h2>
        <p className="mt-1 text-sm text-muted">各模块单独确认，处理完成后立即保存。</p>
      </div>
      <button type="button" className="btn-ghost btn-sm" aria-label="关闭导入" disabled={working} onClick={onClose}><Icon name="close" className="size-4" /></button>
    </header>
    <div className="min-h-0 overflow-y-auto px-5 py-4">
      <ol className="mb-4 divide-y divide-line" aria-label="导入步骤">
        {files.map((file, index) => <li key={file.id} className="flex items-center justify-between gap-2 py-2 text-sm"
          aria-current={part?.id === file.id ? 'step' : undefined}>
          <span className={part?.id === file.id ? 'font-semibold text-accent' : undefined}>{file.label}</span>
          <span className="text-muted">{results[index] ?? (part?.id === file.id ? '当前步骤' : '待处理')}</span>
        </li>)}
      </ol>
      {!started && hasSources && <label className="flex items-start gap-2 py-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-accent" checked={clean} onChange={event => setClean(event.target.checked)} />
        <span>清空当前所有源后导入 <span className="block text-xs text-muted">清空范围包含 ZIP 中未提供的源类型。</span></span>
      </label>}
      {part?.id === 'vod' && <VodSourceArchiveStep file={part.file} onDone={advance} />}
      {(part?.id === 'text' || part?.id === 'comic') && <BookSourceFileStep key={part.id} file={part.file} type={part.id} onDone={advance} onWorking={setWorking} />}
      {part?.id === 'live' && <LiveSourceArchiveStep file={part.file} onDone={advance} />}
    </div>
    <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-5 py-3">
      {!started ? <button type="button" className="btn-primary" onClick={() => {
        if (clean && hasSources) setConfirmClear(true);
        else setStarted(true);
      }}>开始导入</button> : part ? <button type="button" className="btn-ghost" disabled={working} onClick={() => advance('已跳过')}>跳过{part.label}</button>
        : <button type="button" className="btn-primary" onClick={onClose}>完成</button>}
    </footer>
    {confirmClear && <ClearSourcesDialog prepare={() => checkCleanImportFiles(files)} onClose={() => setConfirmClear(false)} onCleared={() => {
      setConfirmClear(false);
      setStarted(true);
    }} />}
  </dialog>;
}

function VodSourceArchiveStep({ file, onDone }: { file: File; onDone: (summary: string) => void }) {
  const state = useVodSourceImport();
  const [classification, setClassification] = useState<SourceConfig[]>([]);
  const [count, setCount] = useState(0);

  function imported(sources: SourceConfig[]) {
    const current = useAppStore.getState();
    const waiting = sources.filter(source => sourceVodTags(source, current.sourceChecks[source.key], current.vodSourceTags).has('unknown'));
    if (waiting.length) {
      setCount(sources.length);
      setClassification(waiting);
    } else {
      onDone(`已导入 ${sources.length} 个`);
    }
  }

  return <div className="space-y-3">
    <VodSourceFileReview state={state} onImported={imported} />
    {!!state.review && !state.review.candidates.length && !state.progress && <button type="button" className="btn-primary"
      onClick={() => onDone('已跳过重复项')}>继续</button>}
    {!state.loading && !state.review && !classification.length && <button type="button" className="btn-primary"
      onClick={() => void state.readFile(file, { archive: true })}>{state.error ? '重新读取' : '读取并测活'}</button>}
    {classification.length > 0 && <VodSourceClassification sources={classification} onClose={() => onDone(`已导入 ${count} 个`)} />}
  </div>;
}

function LiveSourceArchiveStep({ file, onDone }: { file: File; onDone: (summary: string) => void }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [payload, setPayload] = useState<SourceListPayload | null>(null);
  const [error, setError] = useState('');
  const store = useAppStore(useShallow(state => ({
    liveEnvSources: state.liveEnvSources, liveSubscriptions: state.liveSubscriptions, liveSelectedUrls: state.liveSelectedUrls,
  })));
  const preview = payload ? planLiveSourceImport(store, payload.liveSources) : null;
  const stats = describeParseStats(payload?.stats);
  useEffect(() => () => request.current?.abort(), []);

  async function read() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await api.parseSourceFile(await file.text(), controller.signal);
      if (result.sources.length || !result.liveSources.length) throw new Error('直播源文件格式与数据源包不符');
      if (!controller.signal.aborted) setPayload(result);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '无法读取直播源');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function save() {
    if (!payload) return;
    const current = useAppStore.getState();
    const { patch, liveCount } = planLiveSourceImport(current, payload.liveSources);
    if (liveCount) useAppStore.setState(patch);
    onDone(liveCount ? `已导入 ${liveCount} 个` : '已跳过重复项');
  }

  return <div className="space-y-2">
    {error && <p role="alert" className="text-sm text-warning break-words">{error}</p>}
    {busy && <p role="status" className="text-sm text-muted">正在读取直播源…</p>}
    {preview && <p className="text-sm text-muted">{preview.liveCount} 个新源 · 跳过 {preview.duplicates + (payload?.duplicates ?? 0)} 个重复源</p>}
    {stats && <p className="text-sm text-muted">{stats}</p>}
    <div className="flex justify-end">
      <button type="button" className="btn-primary" disabled={busy}
        onClick={payload ? save : () => void read()}>{payload ? (preview?.liveCount ? '导入直播源' : '继续') : '读取直播源'}</button>
    </div>
  </div>;
}
