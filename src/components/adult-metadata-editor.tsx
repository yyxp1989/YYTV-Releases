'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { bindAnimeMetadataEpisode, type animeUnboundEpisodes } from '@/lib/adult-anime-links';
import { adultMetadataCover, adultMetadataLabel, H_METADATA_QUERY_LIMIT, type AdultMetadataCandidate } from '@/lib/adult-metadata';
import { adultLibrary, adultMetadataBinding, saveManualAdultMetadata } from '@/lib/adult-library';
import type { AdultMetadataRecord } from '@/lib/adult-metadata';
import type { AdultMediaSection } from '@/lib/adult-catalog';
import type { SearchResultItem } from '@/lib/types';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { SmartImage } from './smart-image';
import { Icon } from './icon';
import { useFocusTrap } from './use-focus-trap';

export function AdultMetadataEditor({ id, section, item, record, animeEpisodes, onClose }: {
  id: string;
  section: AdultMediaSection;
  item: SearchResultItem;
  record?: AdultMetadataRecord;
  animeEpisodes?: ReturnType<typeof animeUnboundEpisodes>;
  onClose?: () => void;
}) {
  const [query, setQuery] = useState(item.name.slice(0, H_METADATA_QUERY_LIMIT));
  const [selectedEpisode, setSelectedEpisode] = useState<number>();
  const episode = animeEpisodes?.find(row => row.index === selectedEpisode) ?? animeEpisodes?.[0];
  const panel = useRef<HTMLElement>(null);
  useFocusTrap(!!onClose, panel);
  const [results, setResults] = useState<AdultMetadataCandidate[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const imageMode = useAppStore(state => state.imageProxyMode);
  const customImageProxy = useAppStore(state => state.customImageProxy);
  const chain = useAppStore(state => state.adultMetadataChain);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const bound = record?.state === 'bound' ? record.match : undefined;
  const run = async (job: (signal: AbortSignal) => Promise<void>, error: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    try { await job(controller.signal); }
    catch { if (!controller.signal.aborted) setMessage(error); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    setResults(undefined);
    void run(async signal => {
      const { candidates } = await api.adultMetadata({ section, mode: 'manual', title: query.trim() }, signal, section === 'anime' ? chain : 'web');
      if (!signal.aborted) setResults(candidates);
    }, '资料源暂未响应，请重试。');
  };
  const bind = (candidate: AdultMetadataCandidate) => void run(async signal => {
    signal.throwIfAborted();
    if (animeEpisodes) {
      if (!episode || !await bindAnimeMetadataEpisode(item, candidate, episode.episode, signal)) {
        if (!signal.aborted) setMessage('这条资料的集数不符，或该片目已有绑定。');
        return;
      }
      if (!signal.aborted) onClose?.();
      return;
    }
    const saved = await saveManualAdultMetadata(section, adultMetadataBinding(section, item, candidate, 'manual'), signal);
    if (!saved) {
      setMessage('这部片目已移除，请从榜单或源库重新收录。');
      return;
    }
    if (!signal.aborted) { setResults(undefined); setMessage('已保存匹配'); }
  }, '暂时无法保存匹配，请重试。');
  const unbind = () => void run(async () => {
    await adultLibrary.metadata.put({ id, state: 'unbound' });
    setResults(undefined);
    setMessage('已解除绑定');
  }, '暂时无法解除绑定，请重试。');

  const fields = <div className="p-4 space-y-3 overflow-y-auto">
      {!!animeEpisodes?.length && <label className="flex flex-wrap items-center gap-2">
        <span>待匹配集数</span>
        <select className="input" value={episode?.index} disabled={busy}
          onChange={event => setSelectedEpisode(Number(event.target.value))}>
          {animeEpisodes.map(entry => <option key={entry.index} value={entry.index}>{entry.label}</option>)}
        </select>
      </label>}
      {!animeEpisodes && bound && <div className="flex items-center gap-3 justify-between">
        <p className="text-sm text-muted">{[bound.title, bound.number, bound.date || bound.year].filter(Boolean).join(' · ')}</p>
        <button type="button" className="detail-secondary shrink-0" disabled={busy} onClick={unbind}>解除绑定</button>
      </div>}
      <form onSubmit={search} className="flex flex-wrap gap-2">
        <input className="input flex-1 min-w-36" aria-label="原片名或番号" placeholder="输入原片名或番号"
          value={query} maxLength={H_METADATA_QUERY_LIMIT} onChange={event => setQuery(event.target.value)} />
        <button type="submit" className="detail-secondary" disabled={busy || !query.trim()}>搜索资料</button>
      </form>
      {busy && <p className="text-sm text-muted" role="status">正在处理…</p>}
      {message && <p className="text-sm text-muted" role="status">{message}</p>}
      {results?.length === 0 && <p className="text-sm text-muted" role="status">未找到资料，可换原片名或番号再搜。</p>}
      {!!results?.length && <ul className="space-y-2">
        {results.map(candidate => <li key={candidate.id}>
          <button type="button" className="w-full flex gap-3 items-center text-left rounded-lg border border-line p-2 hover:bg-chip focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            disabled={busy || !!animeEpisodes && !episode} onClick={() => bind(candidate)}>
            {candidate.cover && <SmartImage url={adultMetadataCover(section, candidate.cover)} mode={imageMode} customProxy={customImageProxy}
              alt="" className="w-10 h-14 object-contain rounded shrink-0" />}
            <span className="min-w-0 grow"><strong className="block text-sm text-content">{candidate.title}</strong>
              <span className="block text-sm text-muted">{[candidate.number, candidate.date || candidate.year, candidate.studio, candidate.format]
                .filter(Boolean).join(' · ') || adultMetadataLabel(candidate.provider)}</span>
            </span>
            <span className="text-primary text-sm shrink-0">绑定</span>
          </button>
        </li>)}
      </ul>}
    </div>;

  if (onClose) return createPortal(<div className="cache-modal-backdrop" onClick={event => {
    if (!busy && event.target === event.currentTarget) onClose();
  }}>
    <section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="匹配片库"
      className="cache-modal" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
      }}>
      <header className="cache-modal-header">
        <h2>匹配片库</h2><button type="button" aria-label="关闭匹配片库" onClick={onClose}><Icon name="close" /></button>
      </header>
      {fields}
    </section>
  </div>, document.body);

  return <details className="detail-disclosure">
    <summary><span className="detail-disclosure-heading">{bound ? '资料匹配' : '补全资料'}
      {bound && <small className="detail-synopsis-source">{adultMetadataLabel(bound.provider)}</small>}
    </span></summary>
    {fields}
  </details>;
}
