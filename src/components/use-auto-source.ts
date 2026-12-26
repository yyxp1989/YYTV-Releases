'use client';
import type { AdultSection } from '@/lib/adult-catalog';
import { sourcesForHSection } from '@/lib/adult-source-policy';
import { useCallback, useEffect, useRef, useState } from 'react';
import { sourceSupportsKind, type SourceMediaKind } from '@/lib/source-policy';
import { matchingCandidates, titleIdentity } from '@/lib/catalog';
import { choosePlayback, episodeIdentity, loadPlaybackContext, savePlaybackContext, type EpisodeTarget, type PlaybackChoice } from '@/lib/auto-playback';
import { selectedVodSources, useAppStore } from '@/lib/store';
import type { SearchResultItem, SourceConfig } from '@/lib/types';

interface Options {
  enabled: boolean;
  manualOpen: boolean;
  title: string;
  titleAliases?: string[];
  year?: string;
  kind?: SourceMediaKind;
  hSection?: AdultSection;
  sources?: SourceConfig[];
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
  const targetKey = `${options.kind || "unknown"}|${titleIdentity(options.title)}|${options.year ?? ''}|${options.hSection ?? ''}|${episodeIdentity(options.episode.label) || options.episode.label || options.episode.index}`;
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
        const savedPool = loadPlaybackContext(current.context);
        const state = useAppStore.getState();
        const enabled = current.sources ?? selectedVodSources(state);
        const sources = current.hSection ? sourcesForHSection(enabled, current.hSection) : enabled.filter(source => sourceSupportsKind(source, current.kind));
        const enabledKeys = new Set(sources.map(source => source.key));
        const pool = [current.title, ...(current.titleAliases || [])].flatMap(title =>
          matchingCandidates(savedPool, title, current.year)).filter(item => enabledKeys.has(item.sourceKey));
        const choice = await choosePlayback(pool, current.episode, { signal: abort.signal, kind: current.kind,
          hSection: current.hSection, sources: current.sources ? sources : undefined, title: current.title, titleAliases: current.titleAliases, year: current.year, exclude: attempted.current, ...snapshot });
        if (abort.signal.aborted) return;
        const context = savePlaybackContext([choice.item, ...pool.filter(item => item.sourceKey !== choice.item.sourceKey || item.vodId !== choice.item.vodId)]);
        setMessage(`已切换至 ${choice.source.name}`);
        current.onSwitch(choice, context, snapshot.position, snapshot.duration);
      } catch (error) {
        if (!abort.signal.aborted) { setMessage(error instanceof Error ? error.message : '自动换源失败，请手动选择'); current.onExhausted(); }
      } finally { if (controller.current === abort) busy.current = false; }
    })();
  }, []);
  return { recover, cancel, message };
}
