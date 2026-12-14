'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { adultItemId, adultItemSource, recentAdultCoverFavorites, saveAdultManualPlayback, type BoundAdultMetadata } from '@/lib/adult-library';
import { splitAdultAnimeTitle } from '@/lib/adult-anime-episode';
import { confirmedAdultAnimeEpisodes, manualAdultPlaybackIndex } from '@/lib/adult-manual-playback';
import { pruneAdultCoverIndex, type AdultCoverCandidate } from '@/lib/adult-cover-match';
import type { AdultCoverScanProgress } from '@/lib/adult-cover-scan';
import { adultPlaybackCoverScan, eligibleAdultPlaybackItems } from '@/lib/adult-playback-lookup';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import { cachedAdultCatalogItems, searchAdultSources } from '@/lib/adult-catalog-queries';
import { lockBodyScroll } from '@/lib/body-scroll-lock';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { Icon } from './icon';
import { AdultSourcePoster } from './adult-source-poster';
import { useFocusTrap } from './use-focus-trap';

export function AdultPlaybackBindingDialog({ anchor, initial, sources, section, episode, cover, libraryCover, reviewPicker, autoCompare, onBind, onClose, onSaved }: {
  anchor: BoundAdultMetadata;
  initial: AdultCoverCandidate[];
  sources: SourceConfig[];
  section: AdultMediaSection;
  episode?: number;
  cover?: string;
  libraryCover?: string;
  reviewPicker?: ReactNode;
  autoCompare?: boolean;
  onBind?: (item: SearchResultItem) => Promise<boolean>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<SearchResultItem>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [coverProgress, setCoverProgress] = useState<AdultCoverScanProgress>();
  const [coverRunning, setCoverRunning] = useState(false);
  const [coverPaused, setCoverPaused] = useState(false);
  const [coverError, setCoverError] = useState(false);
  const client = useQueryClient();
  const [scan] = useState(() => {
    if (!cover || !sources.length) return;
    const scanner = adultPlaybackCoverScan(client, section, sources, anchor, cover);
    scanner.add(initial.map(candidate => candidate.item));
    return { scanner, sources, section };
  });
  const scanAbort = useRef<AbortController>(null);
  const coverSeeded = useRef(false);
  const panel = useRef<HTMLElement>(null);
  useFocusTrap(true, panel);
  useEffect(() => lockBodyScroll(), []);
  const startCoverScan = useCallback(() => {
    if (!scan || scanAbort.current) return;
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(18_000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    scanAbort.current = controller;
    setCoverRunning(true);
    setCoverPaused(false);
    setCoverError(false);
    const run = async () => {
      if (!coverSeeded.current) {
        void pruneAdultCoverIndex();
        const favorites = await recentAdultCoverFavorites(scan.section, 30).catch(() => []);
        signal.throwIfAborted();
        scan.scanner.add([...favorites, ...cachedAdultCatalogItems(client, scan.sources, scan.section)]);
        coverSeeded.current = true;
      }
      await scan.scanner.scan(signal, progress => {
        if (scanAbort.current === controller) setCoverProgress(progress);
      });
    };
    void run().catch(() => {
      if (scanAbort.current !== controller) return;
      if (timeout.aborted && !controller.signal.aborted) setCoverPaused(true);
      else if (!signal.aborted) setCoverError(true);
    }).finally(() => {
      if (scanAbort.current === controller) {
        scanAbort.current = null;
        setCoverRunning(false);
        setCoverProgress(scan.scanner.progress());
      }
    });
  }, [client, scan]);
  useEffect(() => {
    if (autoCompare) startCoverScan();
    return () => { scanAbort.current?.abort(); scanAbort.current = null; };
  }, [autoCompare, startCoverScan]);

  const stopCoverScan = () => {
    if (!scanAbort.current) return;
    scanAbort.current.abort();
    setCoverPaused(true);
  };

  const search = useQuery({
    queryKey: ['h-manual-playback-search', section, sources, keyword],
    queryFn: ({ signal }) => searchAdultSources(keyword, sources, section, signal),
    enabled: !!keyword && !!sources.length,
    retry: false,
    staleTime: 60_000,
  });
  const candidateSource = selected && adultItemSource(sources, selected);
  const detail = useQuery({
    queryKey: ['h-manual-playback-directory', section, candidateSource, selected?.vodId],
    queryFn: ({ signal }) => candidateSource && selected
      ? api.detail(selected.vodId, candidateSource, signal, 'adult', true, section) : null,
    enabled: !!selected && !!candidateSource,
    retry: false,
  });
  const collection = section === 'anime' ? splitAdultAnimeTitle(anchor.match.title).collection : undefined;
  const verified = detail.data && selected && (collection
    ? confirmedAdultAnimeEpisodes(detail.data, collection, selected.name).length === collection.length
    : manualAdultPlaybackIndex(detail.data, episode, selected.name) !== undefined);
  const episodeLabel = collection ? '合集集数' : episode === undefined ? undefined : `第 ${episode} 集`;
  const suggestions = [...(coverProgress?.candidates ?? []), ...initial];
  const coverMatches = new Set(suggestions.filter(candidate => candidate.similar).map(({ item }) => adultItemId(section, item)));
  const items = eligibleAdultPlaybackItems(keyword ? search.data?.list ?? [] : suggestions.map(candidate => candidate.item), sources, section).slice(0, 16);
  const save = async (remove = false) => {
    if (saving || (!remove && (!selected || !candidateSource || !verified))) return;
    stopCoverScan();
    setSaving(true);
    setError('');
    try {
      const saved = onBind && selected && !remove ? await onBind(selected)
        : await saveAdultManualPlayback(anchor, remove || !selected ? undefined : { item: selected, episode: collection ? undefined : episode });
      if (!saved) {
        setError('片目已更新，请关闭后重新打开。');
        return;
      }
      onSaved();
    } catch {
      setError('暂时无法保存，请重试。');
    } finally {
      setSaving(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    stopCoverScan();
    const text = draft.trim();
    if (text && text === keyword) void search.refetch();
    setKeyword(text);
    setSelected(undefined);
    setError('');
  };

  const lookupTools = <>
    {scan && !keyword && <section className="grid gap-1 rounded-lg border border-line p-2.5" aria-label="封面对比">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="min-w-0 text-sm text-muted">
          {coverPaused ? '封面对比已暂停' : coverRunning ? '正在比对封面…' :
            coverProgress?.noReference ? '参考封面暂不可用' : coverProgress?.more === false
              ? coverProgress.sources.some(source => source.issue) ? '部分目录未能检查完' : '已检查到源库末尾'
              : '按封面查找'}
          {coverProgress && !coverProgress.noReference && ` · 已检查 ${coverProgress.checked} 个片目`}
          {!!coverProgress?.failed && ` · ${coverProgress.failed} 张封面未读到`}
        </p>
        {coverRunning ? <button type="button" className="btn-ghost btn-sm" onClick={stopCoverScan}>暂停</button> :
          <button type="button" className="btn-ghost btn-sm" disabled={saving || (coverProgress?.more === false && !coverProgress.noReference)}
            onClick={startCoverScan}>{coverProgress?.noReference ? '重试封面' : coverProgress || coverPaused ? '继续查找' : '比对封面'}</button>}
      </div>
      {!!coverProgress?.sources.length && <ul className="flex flex-wrap gap-x-3 text-sm text-muted">
        {coverProgress.sources.map(source => <li key={source.key}>
          {source.name} · {source.pages} 页{source.issue === 'failed' ? '（待重试）' : source.issue === 'repeated' ? '（目录重复）' : ''}
        </li>)}
      </ul>}
      {coverError && <p role="alert" className="text-sm text-muted">封面对比中断，可以继续查找。</p>}
    </section>}
    <form onSubmit={submit} className="flex gap-2">
      <input className="input min-w-0 flex-1" type="search" aria-label="搜索候选片源" placeholder="输入片名或番号…" maxLength={100}
        value={draft} onChange={event => setDraft(event.target.value)} />
      <button type="submit" className="btn-ghost shrink-0" disabled={saving || search.isFetching || !sources.length}>搜索</button>
    </form>
  </>;
  return createPortal(<div className="cache-modal-backdrop" onClick={event => {
    if (!saving && event.target === event.currentTarget) onClose();
  }}>
    <section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="h-playback-bind-title"
      className="cache-modal adult-binding-modal" onKeyDown={event => {
        if (event.key === 'Escape' && !saving) { event.stopPropagation(); onClose(); }
      }}>
      <header className="cache-modal-header">
        <h2 id="h-playback-bind-title">绑定片源</h2>
        <button type="button" aria-label="关闭绑定片源" disabled={saving} onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="adult-settings-content adult-binding-body">
        <section className="adult-binding-reference" aria-label={onBind ? 'JavDB 动漫' : '片库片目'}>
          <h3>{onBind ? 'JavDB 动漫' : '片库片目'}</h3>
          {reviewPicker}
          <div className="adult-binding-reference-item">
            <AdultSourcePoster url={libraryCover || cover} title={anchor.match.title} />
            <div className="min-w-0">
              <h4 className="break-words font-semibold">{anchor.match.title}</h4>
              {(anchor.match.number || anchor.match.year || anchor.match.date) && <p className="mt-1">
                {[anchor.match.number, anchor.match.date || anchor.match.year].filter(Boolean).join(' · ')}
              </p>}
              {anchor.manualPlayback && <p className="mt-2">当前绑定 · {anchor.manualPlayback.item.sourceName} · {anchor.manualPlayback.item.name}</p>}
            </div>
          </div>
        </section>
        <section className="adult-binding-candidates">
          <h3>候选片源</h3>
          {!reviewPicker && lookupTools}
          {coverMatches.size > 0 && !keyword && <p>封面相似的片源可能是同一作品。</p>}
          {search.isFetching ? <p role="status">正在搜索点播源…</p> : (
            <div className="adult-binding-candidate-grid" role="group" aria-label="候选片源">
              {items.map(item => {
                const id = adultItemId(section, item);
                const active = !!selected && adultItemId(section, selected) === id;
                return <button type="button" key={id} disabled={saving} aria-pressed={active}
                  className="adult-binding-candidate" onClick={() => { setSelected(item); setError(''); }}>
                  <AdultSourcePoster url={item.pic || item.cmsMetadata?.alternateCover} title={item.name} />
                  <span className="adult-binding-candidate-title">{item.name}</span>
                  <span className="text-sm text-muted break-words">{[item.sourceName, item.year, coverMatches.has(id) ? '封面相似' : ''].filter(Boolean).join(' · ')}</span>
                  {active && <span className="adult-binding-selected" aria-hidden="true"><Icon name="check" className="h-4 w-4" /></span>}
                </button>;
              })}
            </div>
          )}
          {!items.length && !search.isFetching && !coverRunning && <p className="text-muted">
            {!keyword && coverProgress?.more ? '当前范围暂无相似候选，可以继续查找。' : '暂无候选片源，可用其他片名或番号搜索。'}
          </p>}
          {reviewPicker && <details className="adult-binding-lookup">
            <summary>手动查找</summary>
            <div className="mt-2 grid gap-2">{lookupTools}</div>
          </details>}
        </section>
      </div>
      <footer className="cache-modal-footer adult-binding-footer">
        {selected && <p role="status" className="text-sm text-muted">
          {detail.isFetching ? '正在核对播放目录…' : detail.isError ? '暂时无法读取播放目录' :
            !verified ? (episodeLabel ? `目录中无法确认${episodeLabel}` : '未找到可播放的正片') :
              (episodeLabel ? `已核对${episodeLabel}` : '已确认有可用播放目录')}
        </p>}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {anchor.manualPlayback && <button type="button" className="btn-ghost" disabled={saving}
            onClick={() => void save(true)}>解除绑定</button>}
          <button type="button" className="btn-primary" disabled={saving || detail.isFetching || !verified}
            onClick={() => void save()}>确认绑定</button>
        </div>
      </footer>
    </section>
  </div>, document.body);
}
