'use client';

import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from 'react';
import { ApiError, api } from '@/lib/client-api';
import { planLiveSourceImport, planSourceImport, SOURCE_IMPORT_MAX_BYTES } from '@/lib/source-import';
import { normalizeSubscriptionUrl, normalizeUrl } from '@/lib/source-list';
import { animeAdapter, newImportedSourceKey, sourceCheckFingerprint, sourceIdentity } from '@/lib/source-policy';
import { hasMissingHMetadata, sourceCheckPassed } from '@/lib/source-check-quality';
import { findSourceMirrors, installedSourcesToRecheck } from '@/lib/source-mirrors';
import { applySourceSubscription } from '@/lib/subscription-sync';
import { keyBelongsToSubscription, subKeyPrefix, useAppStore } from '@/lib/store';
import { describeParseStats } from '@/lib/tvbox-parser';
import type { SourceCheckRecord, SourceCheckStatus, SourceConfig, SourceListPayload } from '@/lib/types';
import { Icon } from './icon';
import { SearchInput, SelectRow } from './settings-shared';
import { useToast } from './toast';
import { useSourceProbe } from './use-source-probe';

const STATUS: Record<SourceCheckStatus, string> = {
  playable: '样本通过',
  'no-sample': '暂无检测样本',
  'media-unavailable': '片库可读，样本播放未验证',
  unreachable: '接口未连通',
  restricted: '访问受限',
  invalid: '格式不兼容',
  inconclusive: '待重试',
};

export function VodCheckStatus({ result, checking, showDate = false }: {
  result?: SourceCheckRecord; checking?: boolean; showDate?: boolean;
}) {
  if (checking) return <span className="text-accent">正在测活…</span>;
  if (!result) return <span className="text-muted">未检测</span>;
  const quality = hasMissingHMetadata(result) ? result.hMetadata : undefined;
  const missing = quality ? [
    ['简介', quality.missing.synopsis], ['日期', quality.missing.date], ['时长', quality.missing.duration],
  ].flatMap(([label, count]) => count ? [`${label} ${count}/${quality.samples}`] : []) : [];
  const reason = result.error === '媒体样本未通过' ? '重新测活可查看具体原因' : result.error;
  return <span title={result.sampleTitle && `样本「${result.sampleTitle}」`} className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5">
    <span className={sourceCheckPassed(result) ? 'text-success' : 'text-warning'}>{quality && result.status === 'playable' ? '可播放' : STATUS[result.status]}</span>
    {quality && <span className="text-warning">片源信息缺失 <span className="text-muted">· {missing.join('、')}</span></span>}
    {result.ms > 0 && <span className="tabular-nums">{result.ms} ms</span>}
    {result.height && <span className="tabular-nums">{result.height}p</span>}
    {showDate && Math.abs(result.checkedAt) <= 8.64e15 && <time dateTime={new Date(result.checkedAt).toISOString()}>
      {new Date(result.checkedAt).toLocaleString()}
    </time>}
    {reason && <span className="min-w-0 basis-full break-words text-muted">{reason}</span>}
  </span>;
}

export function VodCheckProgress({ progress, cancel }: Pick<ReturnType<typeof useSourceProbe>, 'progress' | 'cancel'>) {
  if (!progress) return null;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
    <progress className="h-1.5 min-w-16 flex-1 accent-accent" value={progress.done} max={progress.total} aria-label="测活进度" />
    <span role="status" className="tabular-nums">{progress.done}/{progress.total} · 样本通过 {progress.passed}</span>
    <button type="button" className="btn-ghost btn-sm" onClick={cancel}>停止测活</button>
  </div>;
}

type Candidate = SourceListPayload['sources'][number] & { key: string };
type Review = {
  title: string; payload: SourceListPayload; url?: string; updating?: boolean; local?: boolean;
  candidates: Candidate[]; changed: Candidate[]; retained: number; removed: number; duplicates: number;
  installed: Map<string, SourceConfig>; excluded: Set<string>;
};
type LinkMode = 'auto' | 'api' | 'subscription';

function planReview(title: string, payload: SourceListPayload, url?: string, updating?: boolean, local?: boolean): Review {
  const state = useAppStore.getState();
  const prefix = url ? subKeyPrefix(url) : '';
  const owned = state.customAPIs.filter(row => prefix && keyBelongsToSubscription(row.key, prefix));
  const installed = new Map(owned.map(row => [sourceIdentity(row.url), row]));
  const known = new Set([...state.customAPIs, ...state.envSources].map(row => sourceIdentity(row.url)));
  const returned = new Set(payload.sources.map(row => sourceIdentity(row.url)));
  const candidates = payload.sources.flatMap(row => {
    const key = sourceIdentity(row.url);
    if (known.has(key)) return [];
    known.add(key);
    return [{ ...row, key }];
  });
  const excluded = new Set(state.subscriptions.find(sub => sub.url === url)?.excludedVodUrls);
  const retained = payload.sources.filter(row => installed.has(sourceIdentity(row.url)));
  const changed = retained.flatMap(row => {
    const key = sourceIdentity(row.url);
    return sourceCheckFingerprint(installed.get(key)!) !== sourceCheckFingerprint(row) ? [{ ...row, key }] : [];
  });
  const removed = payload.stats?.truncated ? 0 : owned.filter(row => !returned.has(sourceIdentity(row.url))).length;
  return { title, payload, url, updating, local, candidates, changed, retained: retained.length - changed.length, removed,
    duplicates: payload.sources.length - candidates.length - retained.length + (payload.duplicates ?? 0) +
      (payload.liveSourceFile && !url ? planLiveSourceImport(state, payload.liveSources).duplicates : 0), installed, excluded };
}

function reviewLocalList(name: string, payload: SourceListPayload) {
  return planReview(name, { ...payload, name }, (payload.vodCollections || payload.liveSourceFile) ? undefined : `local:${newImportedSourceKey('group')}`, false, true);
}

export function useVodSourceImport() {
  const [updating, setUpdating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [results, setResults] = useState<Record<string, SourceCheckRecord>>({});
  const request = useRef<AbortController | null>(null);
  const { probe, cancel, progress, checking } = useSourceProbe();
  const { toast } = useToast();

  useEffect(() => () => { request.current?.abort(); }, []);

  const reset = () => {
    request.current?.abort();
    request.current = null;
    cancel();
    setLoading(false);
    setUpdating(false);
    setReview(null);
    setResults({});
    setError('');
  };
  const check = async (candidates: Candidate[]) => {
    const checked: SourceCheckRecord[] = [];
    const done = await probe(candidates, (source, record) => {
      checked.push(record);
      setResults(current => ({ ...current, [source.key]: record }));
    });
    if (!done) return;
    const state = useAppStore.getState();
    const existing = installedSourcesToRecheck(checked, [...state.customAPIs, ...state.envSources], state.sourceChecks);
    await probe(existing, (source, record) => useAppStore.getState().recordSourceChecks({ [source.key]: record }));
  };

  const load = async (read: (signal: AbortSignal) => Promise<Review>, isUpdate = false) => {
    reset();
    setUpdating(isUpdate);
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const next = await read(controller.signal);
      if (controller.signal.aborted) return;
      setReview(next);
      void check([...next.candidates, ...next.changed]);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error && failure.message !== 'fetch failed'
        ? failure.message : '无法读取源配置，请检查地址或网络后重试');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  };

  const readFile = (file: File, options?: { archive?: boolean }) => load(async signal => {
    if (file.size > SOURCE_IMPORT_MAX_BYTES) throw new Error('源 JSON 文件不能超过 2 MB');
    const payload = await api.parseSourceFile(await file.text(), signal);
    if (options?.archive && (!payload.vodCollections || payload.liveSources.length)) throw new Error('点播源文件格式与数据源包不符');
    return reviewLocalList(payload.name || file.name.replace(/\.json$/i, ''), payload);
  });

  const readSubscription = (url: string) => load(async signal => {
    try {
      const payload = await api.fetchSourceList(url, signal);
      const name = useAppStore.getState().subscriptions.find(row => row.url === url)?.name;
      const label = name || payload.name || new URL(url).hostname;
      return planReview(label, { ...payload, name: label }, url, true);
    } catch (failure) {
      if (!signal.aborted) useAppStore.getState().markSubscriptionFailed(url, failure instanceof Error ? failure.message : '读取失败');
      throw failure;
    }
  }, true);

  const readInput = (value: string, { mode, name, detailUrl }: {
    mode: LinkMode; name: string; detailUrl: string;
  }) => load(async signal => {
    const text = value.trim();
    if (/^[\[{]/.test(text)) {
      if (new Blob([text]).size > SOURCE_IMPORT_MAX_BYTES) throw new Error('源 JSON 内容不能超过 2 MB');
      const payload = await api.parseSourceFile(text, signal);
      return reviewLocalList(name.trim() || payload.name || '粘贴的 JSON', payload);
    }
    const url = normalizeUrl(text, true);
    const detail = detailUrl.trim() ? normalizeUrl(detailUrl, true) : undefined;
    if (!url || (detailUrl.trim() && !detail)) throw new Error('请输入有效的 HTTP 或 HTTPS 地址');
    const endpoint = new URL(url);
    const looksLikeApi = !!animeAdapter({ url }) || /(?:\/api\.php(?:\/|$)|\/provide\/vod(?:\/|$)|\/(?:vod|acg)(?:\/|$))/i.test(endpoint.pathname);
    if (mode === 'subscription' || (mode === 'auto' && !looksLikeApi)) {
      try {
        const subscription = normalizeSubscriptionUrl(url);
        const payload = await api.fetchSourceList(subscription, signal);
        const existing = useAppStore.getState().subscriptions.find(row => row.url === subscription);
        const label = name.trim() || existing?.name || payload.name || endpoint.hostname;
        if (payload.vodCollections && !existing) return reviewLocalList(label, payload);
        return planReview(label, { ...payload, name: label }, subscription, !!existing);
      } catch (failure) {
        if (mode !== 'auto' || /\.json$/i.test(endpoint.pathname) || !(failure instanceof ApiError) || failure.status !== 400) throw failure;
      }
    }
    const label = name.trim() || endpoint.hostname;
    return planReview(label, { sources: [{ name: label, url, detail }], liveSources: [] });
  });

  const commit = (selected: Candidate[], includeLive: boolean) => {
    if (!review) return;
    const { url, payload, installed, updating, local } = review;
    let vodCount: number, liveCount: number;
    const before = useAppStore.getState();
    if (updating && !before.subscriptions.some(sub => sub.url === url)) {
      setError('此订阅已移除，请先重新添加'); return;
    }
    if (updating && url) {
      const prefix = subKeyPrefix(url);
      const ownedNow = before.customAPIs.filter(row => keyBelongsToSubscription(row.key, prefix));
      if (ownedNow.length !== installed.size || ownedNow.some(row => {
        const old = installed.get(sourceIdentity(row.url));
        return !old || old.key !== row.key || sourceCheckFingerprint(old) !== sourceCheckFingerprint(row);
      })) {
        setError('订阅内容已在其他窗口变更，请重新检查更新'); return;
      }
    }
    const changed = new Set(review.changed.map(row => row.key));
    const accepted = new Set<string>();
    const retained = payload.sources.flatMap<SourceListPayload['sources'][number]>(row => {
      const key = sourceIdentity(row.url);
      const existing = installed.get(key);
      if (!existing) return [];
      if (!changed.has(key)) return [row];
      if (results[key]?.status !== 'playable') return [existing];
      accepted.add(key);
      return [{ ...row, hg: results[key].hg ?? row.hg }];
    });
    const next = {
      ...payload,
      sources: [...retained, ...selected.map(({ key, ...row }) => ({
        ...row, hg: results[key]?.hg ?? row.hg, enabled: row.enabled !== false && sourceCheckPassed(results[key]),
      }))],
      liveSources: includeLive ? payload.liveSources : before.liveSubscriptions
        .filter(row => updating && url && row.fromSubscriptions.includes(url))
        .map(({ url, name, epg }) => ({ url, name: name || url, epg })),
    };
    if (next.vodCollections && !updating) {
      const byAddress = new Map(next.sources.map(row => [sourceIdentity(row.url), row]));
      const independent: SourceListPayload['sources'] = [];
      vodCount = 0;
      liveCount = 0;
      for (const collection of next.vodCollections) {
        const rows = collection.urls.flatMap(address => byAddress.get(address) ?? []);
        if (!rows.length) continue;
        if (collection.kind !== 'collection') { independent.push(...rows); continue; }
        const result = applySourceSubscription(`local:${newImportedSourceKey('group')}`, { name: collection.name, sources: rows, liveSources: [] }, true, true);
        vodCount += result.vodCount;
      }
      if (independent.length) {
        const plan = planSourceImport(useAppStore.getState(), { sources: independent, liveSources: [] });
        useAppStore.setState(plan.patch);
        vodCount += plan.vodCount;
      }
    } else if (url) {
      ({ vodCount, liveCount } = applySourceSubscription(url, next, true, local));
    } else {
      const plan = planSourceImport(before, next);
      useAppStore.setState(plan.patch);
      ({ vodCount, liveCount } = plan);
    }
    const inserted = new Set(selected.map(row => row.key));
    const existingKeys = new Set(before.customAPIs.map(row => row.key));
    const state = useAppStore.getState();
    const added = state.customAPIs.filter(row => !existingKeys.has(row.key) && inserted.has(sourceIdentity(row.url)));
    const refreshed = state.customAPIs.filter(row => accepted.has(sourceIdentity(row.url)));
    const completed = Object.fromEntries([...added, ...refreshed].flatMap(row => {
      const result = results[sourceIdentity(row.url)];
      return result ? [[row.key, result]] : [];
    }));
    state.recordSourceChecks(completed);
    const importedTags = added.flatMap(source => {
      const address = sourceIdentity(source.url);
      const tags = payload.vodTags?.[address];
      return tags ? [{ address, ...tags }] : [];
    });
    if (importedTags.length) state.saveVodSourceTags(
      Object.fromEntries(importedTags.map(({ address, assignments, excluded }) => [address, Object.fromEntries([
        ...excluded.map(tag => [tag, false]), ...assignments.map(tag => [tag, true]),
      ])])),
      importedTags.flatMap(tags => tags.names),
      Object.fromEntries(importedTags.map(({ address, disabled }) => [address, Object.fromEntries(disabled.map(tag => [tag, false]))])),
    );
    const hOverrides = importedTags.flatMap(({ address, hCategories }) => hCategories ? [[address, hCategories] as const] : []);
    if (hOverrides.length) state.applyHCategoryOverrides(Object.fromEntries(hOverrides));
    toast(updating ? `已更新订阅 · ${vodCount} 个点播源` : `已导入 ${vodCount} 个点播源${liveCount ? `、${liveCount} 个直播源` : ''}`, 'success');
    reset();
    return [...added, ...refreshed];
  };

  return { updating, reset, loading, error, review, results, progress, checking, cancel, check, readFile, readSubscription, readInput, commit };
}

function isCompleteImport(text: string) {
  if (!text) return false;
  if (/^[\[{]/.test(text)) {
    if (new Blob([text]).size > SOURCE_IMPORT_MAX_BYTES) return true;
    try { JSON.parse(text); return true; } catch { return false; }
  }
  return !/\s/.test(text) && !!normalizeUrl(text, true);
}

export function VodSourceImport({ state, onImported }: {
  state: ReturnType<typeof useVodSourceImport>;
  onImported: (added: SourceConfig[]) => void;
}) {
  const [input, setInput] = useState('');
  const [name, setName] = useState('');
  const [detail, setDetail] = useState('');
  const [mode, setMode] = useState<LinkMode>('auto');
  const [advanced, setAdvanced] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLTextAreaElement>(null);
  const { toast } = useToast();

  const read = (value: string) => {
    if (value.trim() && !state.loading && !state.review) {
      void state.readInput(value, { mode, name, detailUrl: detail });
    }
  };
  const acceptPaste = (text: string) => {
    const value = text.trim();
    if (!value) return;
    setInput(value);
    if (!advanced && isCompleteImport(value)) read(value);
  };
  const paste = async () => {
    addressInput.current?.focus();
    addressInput.current?.select();
    try {
      const desktop = window.libreTVDesktop;
      if (desktop?.pasteSourceInput) {
        if (await desktop.pasteSourceInput() === false) toast('剪贴板没有可粘贴的文本', 'info');
        return;
      }
      const text = await navigator.clipboard.readText();
      if (text.trim()) acceptPaste(text);
      else toast('剪贴板没有可粘贴的文本', 'info');
    } catch { toast('请在输入框用快捷键粘贴', 'info'); }
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    const text = event.clipboardData.getData('text/plain');
    if (selectionStart === 0 && selectionEnd === value.length && text.trim()) {
      event.preventDefault();
      acceptPaste(text);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    read(input);
  };
  const focusDraft = () => requestAnimationFrame(() => addressInput.current?.focus());
  const back = () => {
    state.reset();
    focusDraft();
  };
  const finish = (selected: Candidate[], includeLive: boolean) => {
    const added = state.commit(selected, includeLive);
    if (!added) return;
    if (!state.review?.updating) {
      setInput('');
      setName('');
      setDetail('');
      setMode('auto');
      setAdvanced(false);
    }
    onImported(added);
    focusDraft();
  };
  const updating = state.updating || state.review?.updating;
  const editing = !state.loading && !state.review;
  return <div className="rounded-xl bg-card px-3.5 py-3.5 space-y-2.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-content">{updating ? '更新订阅' : '导入点播源'}</h3>
      {editing && !updating ? <div className="flex items-center gap-1.5">
        <button type="button" className="btn-ghost btn-sm min-h-8" onClick={() => void paste()}>粘贴</button>
        <button type="button" className="btn-ghost btn-sm min-h-8" onClick={() => fileInput.current?.click()}>选择文件</button>
        <input className="hidden" ref={fileInput} type="file" accept=".json,application/json" aria-label="导入源 JSON 文件"
          onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void state.readFile(file); }} />
      </div> : <button type="button" onClick={back} className="btn-ghost btn-sm min-h-8">
        {state.loading || updating ? '取消' : input ? '返回修改' : '取消'}
      </button>}
    </div>
    {state.error && <p role="alert" className="text-sm text-warning break-words">{state.error}</p>}
    {state.loading ? <div role="status" className="flex min-h-14 items-center gap-2 text-sm text-muted">
      <Icon name="refresh" className="size-4 motion-safe:animate-spin text-accent" /> 正在读取源配置…
    </div> : state.review ? <VodImportReview review={state.review} state={state} onConfirm={finish} />
      : !updating && <form onSubmit={submit} className="space-y-2.5">
        <label className="sr-only" htmlFor="vod-import-value">API、订阅或 JSON</label>
        <textarea id="vod-import-value" ref={addressInput} className="input block min-h-[4.25rem] w-full resize-y placeholder:text-muted"
          rows={2} value={input} onChange={event => setInput(event.target.value)} onPaste={onPaste}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} placeholder="输入采集 API、订阅链接，或粘贴 JSON" />
        <button type="submit" className="btn-primary min-h-10 w-full" disabled={!input.trim()}>读取并测活</button>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted">也可拖入 JSON 文件</span>
          <button type="button" className="btn-sm text-muted hover:text-content" aria-expanded={advanced} aria-controls="vod-import-options"
            onClick={() => setAdvanced(value => !value)}>
            <Icon name={advanced ? 'chevronDown' : 'chevronRight'} className="size-3.5" /> 手动选项
          </button>
        </div>
        {advanced && <div id="vod-import-options" className="space-y-2 border-t border-line pt-2.5">
          <SelectRow label="链接类型" value={mode} onChange={value => setMode(value as LinkMode)}
            options={[{ value: 'auto', label: '自动识别' }, { value: 'api', label: '采集 API' }, { value: 'subscription', label: '在线订阅' }]} />
          <input className="input w-full" value={name} onChange={event => setName(event.target.value)} aria-label="自定义名称" placeholder="名称（可选）" />
          {mode !== 'subscription' && <input className="input w-full" value={detail}
            onChange={event => setDetail(event.target.value)} aria-label="详情页地址" placeholder="详情页地址（可选）" />}
        </div>}
      </form>}
  </div>;
}

export function VodSourceFileReview({ state, onImported }: {
  state: ReturnType<typeof useVodSourceImport>;
  onImported: (sources: SourceConfig[]) => void;
}) {
  const { review } = state;
  return <>
    {state.loading && <p role="status" className="text-sm text-muted">正在读取点播源…</p>}
    {state.error && <p role="alert" className="text-sm text-warning break-words">{state.error}</p>}
    {review && <VodImportReview review={review} state={state} onConfirm={(selected, includeLive) => {
      const added = state.commit(selected, includeLive);
      if (added) onImported(added);
    }} />}
  </>;
}

function VodImportReview({ review, state, onConfirm }: {
  review: Review; state: ReturnType<typeof useVodSourceImport>;
  onConfirm: (selected: Candidate[], includeLive: boolean) => void;
}) {
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [includeLive, setIncludeLive] = useState(true);
  const [onlyPassed, setOnlyPassed] = useState(false);
  const [query, setQuery] = useState('');
  const custom = useAppStore(current => current.customAPIs);
  const environment = useAppStore(current => current.envSources);
  const installedReports = useAppStore(current => current.sourceChecks);
  const returnedAddresses = new Set(review.payload.sources.map(row => sourceIdentity(row.url)));
  const removedKeys = new Set(review.removed ? [...review.installed.values()].filter(source =>
    !returnedAddresses.has(sourceIdentity(source.url))).map(source => source.key) : []);
  const existing = [...custom, ...environment].filter(source => !removedKeys.has(source.key));
  const mirrors = findSourceMirrors(review.candidates.filter(row => !review.excluded.has(row.key)), state.results, existing, installedReports);
  const passed = review.candidates.filter(row => sourceCheckPassed(state.results[row.key]) && !mirrors.has(row.key));
  const passedKeys = new Set(passed.map(row => row.key));
  const selected = review.candidates.filter(row => picks[row.key] ?? (!review.excluded.has(row.key) && passedKeys.has(row.key)));
  const selectedKeys = new Set(selected.map(row => row.key));
  const term = query.trim().toLowerCase();
  const collectionNames = new Map(review.payload.vodCollections?.flatMap(collection => collection.urls.map(address => [address, collection.name] as const)));
  const visible = (onlyPassed ? passed : review.candidates).filter(row =>
    !term || [row.name, row.vodGroup, collectionNames.get(row.key), row.url].some(value => value?.toLowerCase().includes(term)));
  const disabled = selected.filter(row => row.enabled === false || !sourceCheckPassed(state.results[row.key])).length;
  const stats = describeParseStats(review.payload.stats);
  return <div className="space-y-3">
    <div>
      <p className="break-words text-sm font-medium text-content">{review.title}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        {review.candidates.length} 个新源{review.retained > 0 && ` · 保留 ${review.retained} 个`}
        {review.changed.length > 0 && ` · ${review.changed.length} 个源配置有变更`}
        {review.removed > 0 && ` · 远端移除 ${review.removed} 个`}
        {review.duplicates > 0 && ` · 跳过 ${review.duplicates} 个重复源`}
        {mirrors.size > 0 && ` · 检出 ${mirrors.size} 个镜像源`}
      </p>
      {stats && <p className="mt-1 text-xs text-muted">{stats}</p>}
    </div>
    <VodCheckProgress {...state} />
    {!!review.changed.length && <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted">配置变更通过测活后生效。</p>
        {!state.progress && !review.candidates.length && <button type="button" className="btn-ghost btn-sm"
          onClick={() => void state.check(review.changed)}>重新测活</button>}
      </div>
      <ul className="max-h-36 divide-y divide-line overflow-y-auto rounded-lg border border-line">
        {review.changed.map(row => <li key={row.key} className="grid gap-1 px-2.5 py-2 text-xs text-muted">
          <span className="truncate text-content" title={row.url}>{row.name}</span>
          <span><VodCheckStatus result={state.results[row.key]} checking={state.checking.has(row.key)} />
            {state.results[row.key] && state.results[row.key].status !== 'playable' && !state.checking.has(row.key) && ' · 保留原配置'}</span>
        </li>)}
      </ul>
    </div>}
    {!review.candidates.length && !review.updating && !review.payload.liveSources.length &&
      <p className="text-sm text-muted">没有可导入的新源，列表中的源已存在。</p>}
    {review.candidates.length > 6 && <SearchInput value={query} onChange={setQuery} placeholder="搜索候选源或分组" />}
    {!!review.candidates.length && <>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-xs text-muted">已选 {selected.length} 个{disabled > 0 && ` · ${disabled} 个以停用状态导入`}</span>
        {!state.progress && <div className="flex flex-wrap gap-1">
          {passed.length > 0 && <>
            <button type="button" className="btn-ghost btn-sm" aria-pressed={onlyPassed} onClick={() => setOnlyPassed(value => !value)}>{onlyPassed ? '显示全部' : '仅看通过'}</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => {
              setPicks(Object.fromEntries(review.candidates.map(row => [row.key, passedKeys.has(row.key) && !review.excluded.has(row.key)])));
            }}>选中通过</button>
          </>}
          <button type="button" className="btn-ghost btn-sm" onClick={() => { setOnlyPassed(false); void state.check([...review.candidates, ...review.changed]); }}>重新测活</button>
        </div>}
      </div>
      <ul className="max-h-[17rem] overflow-y-auto rounded-lg border border-line divide-y divide-line">
        {!visible.length && <li className="px-2.5 py-3 text-sm text-muted">没有符合条件的源</li>}
        {visible.map(row => <li key={row.key}>
          <label className="flex items-start gap-2 px-2.5 py-2 cursor-pointer hover:bg-hover/50">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-accent" checked={selectedKeys.has(row.key)}
              onChange={event => setPicks(current => ({ ...current, [row.key]: event.target.checked }))} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-content">{row.name}{(collectionNames.has(row.key) || row.vodGroup) &&
                <span className="ml-2 text-xs text-muted">{[collectionNames.get(row.key), row.vodGroup].filter(Boolean).join(' / ')}</span>}</span>
              <span className="block truncate text-xs text-muted" title={row.url}>{row.url}</span>
              <span className="block text-xs text-muted"><VodCheckStatus result={state.results[row.key]} checking={state.checking.has(row.key)} /></span>
              {mirrors.has(row.key) && <span className="block break-words text-xs text-warning">镜像源 · 与「{mirrors.get(row.key)}」的抽查片目及播放地址一致</span>}
              {review.excluded.has(row.key) && <span className="text-xs text-muted">此前已移除</span>}
            </span>
          </label>
        </li>)}
      </ul>
    </>}
    {(review.payload.liveSources.length > 0 || review.updating) && <label className="flex items-center gap-2 text-sm text-muted">
      <input type="checkbox" className="h-4 w-4 accent-accent" checked={includeLive} onChange={event => setIncludeLive(event.target.checked)} />
      {review.updating ? '同步直播源' : '同时导入直播源'}（{review.payload.liveSources.length} 个）
    </label>}
    <div className="flex justify-end">
      <button type="button" className="btn-primary btn-sm"
        disabled={!!state.progress || (!review.updating && !selected.length && !(includeLive && review.payload.liveSources.length))}
        onClick={() => onConfirm(selected, includeLive)}>
        {review.updating ? '应用订阅更新' : '导入所选'}
      </button>
    </div>
  </div>;
}
