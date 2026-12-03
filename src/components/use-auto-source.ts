'use client';
import type { AdultSection } from '@/lib/adult-catalog';
import { sourcesForHSection } from '@/lib/adult-source-policy';
import { useCallback, useEffect, useRef, useState } from 'react';
import { sourceSupportsKind, type SourceMediaKind } from '@/lib/source-policy';
import { api } from '@/lib/client-api';
import { matchingCandidates, titleIdentity } from '@/lib/catalog';
import { choosePlayback, episodeIdentity, loadPlaybackContext, savePlaybackContext, type EpisodeTarget, type PlaybackChoice } from '@/lib/auto-playback';
import { selectedVodSources, useAppStore } from '@/lib/store';
import type { SearchResultItem } from '@/lib/types';

interface Options {
  enabled: boolean;
  manualOpen: boolean;
  title: string;
  year?: string;
  kind?: SourceMediaKind;
  hSection?: AdultSection;
  context: string;
  current: SearchResultItem;
  episode: EpisodeTarget;
  snapshot: () => { position: number; duration: number };
  onSwitch: (choice: PlaybackChoice, context: string, position: number, duration: number) => void;
  onExhausted: () => void;
}

export function useAutoSource(options: Options) {
  const latest = useRef(options); latest.current = options;
  const attempted = useRef(new Set<string>());
  const controller = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const [message, setMessage] = useState('');
  const targetKey = `${options.kind || "unknown"}|${titleIdentity(options.title)}|${options.hSection ?? ''}|${episodeIdentity(options.episode.label) || options.episode.index}`;
  useEffect(() => {
    attempted.current.clear(); controller.current?.abort(); busy.current = false; setMessage('');
    return () => controller.current?.abort();
  }, [targetKey]);

  const cancel = useCallback(() => { controller.current?.abort(); busy.current = false; setMessage(''); }, []);
  const recover = useCallback((reason: string) => {
    const current = latest.current;
    if (!current.enabled || current.manualOpen || busy.current || (current.kind === 'adult' && !current.hSection)) return;
    attempted.current.add(current.current.sourceKey);
    if (attempted.current.size >= 3) {
      setMessage('已尝试 3 个播放源，可手动选择其他来源'); current.onExhausted(); return;
    }
    const abort = new AbortController(); controller.current = abort; busy.current = true;
    const snapshot = current.snapshot();
    setMessage(`${reason}，正在自动切换播放源…`);
    void (async () => {
      try {
        let pool = loadPlaybackContext(current.context);
        const state = useAppStore.getState();
        const enabled = selectedVodSources(state);
        const sources = current.hSection ? sourcesForHSection(enabled, current.hSection) : enabled.filter(source => sourceSupportsKind(source, current.kind));
        const enabledKeys = new Set(sources.map(source => source.key));
        pool = matchingCandidates(pool, current.title, current.year).filter(item => enabledKeys.has(item.sourceKey));
        if (current.hSection !== 'short' && !pool.some(item => !attempted.current.has(item.sourceKey))) {
          const results = await api.search(current.title, sources, state.yellowFilter, { signal: abort.signal, kind: current.kind, hSection: current.hSection, includeBackups: true });
          pool = matchingCandidates(results.list, current.title, current.year);
        }
        const choice = await choosePlayback(pool, current.episode, { signal: abort.signal, kind: current.kind, hSection: current.hSection, year: current.year, exclude: attempted.current, ...snapshot });
        if (abort.signal.aborted) return;
        const context = savePlaybackContext(pool);
        setMessage(`已切换至 ${choice.source.name}`);
        current.onSwitch(choice, context, snapshot.position, snapshot.duration);
      } catch (error) {
        if (!abort.signal.aborted) { setMessage(error instanceof Error ? error.message : '自动换源失败，请手动选择'); current.onExhausted(); }
      } finally { if (controller.current === abort) busy.current = false; }
    })();
  }, []);
  return { recover, cancel, message };
}
