import { animeSearchAliases } from './season-title';
import type { AdultSection } from './adult-catalog';
import { adultItemSource } from './adult-library';
import { belongsToHSection, sourceSupportsHSection, sourcesForHSection } from './adult-source-policy';
import { api, ApiError } from './client-api';
import { catalogYear, sameTitle, matchingCandidates } from './catalog';
import { sourceSupportsKind, sourcesForKind, type SourceMediaKind } from './source-policy';
import { qualityKey } from './quality';
import { resolveSource, selectedVodSources, useAppStore } from './store';
import type { PlaybackProbe, SearchResultItem, SourceConfig, VideoDetail } from './types';
import { isExtraLabel, isPreviewLabel } from './following';

export interface EpisodeTarget { index: number; label?: string; count: number }
export interface PlaybackChoice { item: SearchResultItem; source: SourceConfig; detail: VideoDetail; index: number; url: string; probe: PlaybackProbe }
const keyOf = (item: SearchResultItem) => `${item.sourceKey}:${item.vodId}`;
export const playbackCandidateKey = keyOf;

export class NoPlayableEpisodeError extends Error {
  constructor() {
    super('暂未找到可播放的对应剧集，请重试或手动选源');
  }
}

/** 范围集/预告/上下集保留差异，不能把分段或全集误当第 1 集。 */
export function episodeIdentity(label?: string): string | undefined {
  const text = label?.normalize('NFKC').trim();
  if (!text || isPreviewLabel(text) || /花絮|解说|全集|\d+\s*[-~至]\s*\d+/.test(text)) return undefined;
  const chinese = text.match(/^第?([零〇一二两三四五六七八九十百千]+)(?:集|话|期)(.*)$/);
  if (chinese) {
    const digits = '零一二三四五六七八九';
    let value = 0; let number = 0;
    for (const char of chinese[1].replace(/两/g, '二').replace(/〇/g, '零')) {
      const unit = char === '十' ? 10 : char === '百' ? 100 : char === '千' ? 1000 : 0;
      if (unit) { value += (number || 1) * unit; number = 0; } else number = digits.indexOf(char);
    }
    return `${value + number}:${chinese[2].replace(/\s+/g, '')}`;
  }
  const match = text.match(/^(?:第\s*|ep\s*)?0*(\d+)\s*(?:集|话|期)?\s*(.*)$/i);
  return match ? `${Number(match[1])}:${match[2].replace(/\s+/g, '')}` : undefined;
}

const featureLabel = (label: string) => /^(?:正片|高清|超清|蓝光|全片|电影|完整版|HD|FHD|UHD|[248]K|(?:480|540|576|720|1080|1440|2160)P)*$/i
  .test(label.normalize('NFKC').replace(/[\s._-]/g, ''));

export function matchEpisode(target: EpisodeTarget, detail: VideoDetail, kind?: SourceMediaKind): number | undefined {
  const labels = detail.episodeLabels;
  if (target.label && isPreviewLabel(target.label)) {
    const exact = labels?.findIndex((label) => label === target.label);
    return exact !== undefined && exact >= 0 ? exact : detail.episodes.length === 1 && isPreviewLabel(`${labels?.[0] || ''} ${detail.videoInfo.remarks || ''}`) ? 0 : undefined;
  }
  if (target.count === 1 && target.index === 0 && detail.episodes.length === 1) {
    const label = labels?.[0] || '';
    if (isPreviewLabel(`${label} ${detail.videoInfo.remarks || ''}`) || isExtraLabel(label)) return undefined;
    if (kind === 'movie' || ((!target.label || featureLabel(target.label)) && featureLabel(label))) return 0;
    if (episodeIdentity(target.label) && !label.trim()) return undefined;
  }
  if (kind === 'movie' && (!target.label || featureLabel(target.label))) {
    const full = labels?.flatMap((label, index) => featureLabel(label) && detail.episodes[index] ? [index] : []);
    if (full?.length === 1) return full[0];
  }
  const expected = episodeIdentity(target.label) ?? (!target.label ? `${target.index + 1}:` : undefined);
  if (labels?.length) {
    // 剧集编号和特别篇都必须唯一匹配，避免换源后播错集。
    const matches = labels.flatMap((label, index) => detail.episodes[index] &&
      (expected ? episodeIdentity(label) === expected : label.trim() === target.label?.trim()) ? [index] : []);
    return matches.length === 1 ? matches[0] : undefined;
  }
  // 缺少集名时仅接受相同长度的目录，禁止「第 N 集不存在就退回第 1 集」。
  return !labels?.length && detail.episodes.length === target.count && target.index < detail.episodes.length ? target.index : undefined;
}

/** A legacy unlabeled directory is usable by index only when its size is unchanged. */
export function resumeEpisode(target: EpisodeTarget, detail: VideoDetail, kind?: SourceMediaKind) {
  const labels = detail.episodeLabels;
  if (target.index < 0 || !Number.isSafeInteger(target.index)) return undefined;
  if (!labels?.some(label => label.trim())) {
    if (!detail.episodes[target.index]) return undefined;
    return matchEpisode(target, { ...detail, episodeLabels: undefined }, kind);
  }
  const index = matchEpisode(target, detail, kind);
  if (index !== undefined) return index;
  // Old histories may lack an episode label even though the directory has named chapters.
  if (!target.label && target.count === detail.episodes.length && detail.episodes[target.index] &&
      !labels.some(label => episodeIdentity(label) || isPreviewLabel(label) || isExtraLabel(label))) return target.index;
  return undefined;
}

export function canResume(duration: number | undefined, previous: number, position: number): boolean {
  if (position <= 10 || previous <= 0) return true;
  return Boolean(duration && position < duration - 2 && Math.abs(duration - previous) <= Math.max(90, previous * 0.08));
}

/** 流畅优先；能承载当前码率时比较画质，同档比较真实分片吞吐与响应。 */
export function comparePlayback(a: PlaybackProbe, b: PlaybackProbe): number {
  const sustainable = (p: PlaybackProbe) => p.bandwidth && p.kbps ? Number(p.kbps * 1000 >= p.bandwidth * 1.3) : 1;
  const tier = (p: PlaybackProbe) => Math.round((p.height || 0) / 120);
  return Number(b.playable) - Number(a.playable) || sustainable(b) - sustainable(a) || tier(b) - tier(a) || (b.kbps || 0) - (a.kbps || 0) || (a.latencyMs || 0) - (b.latencyMs || 0);
}

const metrics = new Map<string, { probe: PlaybackProbe; time: number }>();
const PLAYBACK_SEARCH_TIMEOUT = 12_000;

type PlaybackOptions = {
  signal?: AbortSignal; exclude?: Set<string>; position?: number; duration?: number;
  budgetMs?: number; graceMs?: number; kind?: SourceMediaKind; hSection?: AdultSection; title?: string; year?: string;
  sources?: SourceConfig[];
  titleAliases?: string[];
};

function resolvePlaybackSource(item: SearchResultItem, sources?: SourceConfig[]) {
  return sources ? adultItemSource(sources, item)
    : resolveSource(useAppStore.getState(), item.sourceKey, { url: item.sourceUrl, name: item.sourceName });
}

export function enabledPlaybackSources(kind?: SourceMediaKind, hSection?: AdultSection) {
  const enabled = selectedVodSources({ ...useAppStore.getState(), sourceHealth: undefined });
  return hSection ? sourcesForHSection(enabled, hSection) : sourcesForKind(enabled, kind);
}

export async function searchPlaybackMatches(title: string, year: string | undefined, sources: SourceConfig[],
  options: Pick<PlaybackOptions, 'signal' | 'kind' | 'hSection'>) {
  if (!title || !sources.length) return [];
  const { list } = await api.search(title, sources, useAppStore.getState().yellowFilter, { ...options, includeBackups: true });
  return matchingCandidates(list, title, year);
}

/** Each title gets its own network timeout. Probing a result never spends another title's search time. */
export async function tryAnimeSourceSearch<T>(request: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(PLAYBACK_SEARCH_TIMEOUT);
  const attempt = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const result = await request(attempt);
    attempt.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    const retryableResponse = error instanceof ApiError && (error.status === 0 || error.status === 408 || error.status >= 500);
    if (!attempt.aborted && !retryableResponse && !(error instanceof TypeError || error instanceof SyntaxError)) throw error;
  }
}

export async function inspectPlaybackCandidate(item: SearchResultItem, source: SourceConfig, target: EpisodeTarget,
  options: Pick<PlaybackOptions, 'signal' | 'kind' | 'hSection' | 'year' | 'position'>) {
  const { kind, hSection, signal } = options;
  const detail = await api.detail(item.vodId, source, signal, kind, false, hSection);
  const year = catalogYear(options.year || item.year), actualYear = catalogYear(detail.videoInfo.year);
  if (!sameTitle(detail.videoInfo.title || item.name, item.name) || (year && actualYear && year !== actualYear)) {
    throw new Error('片源详情的片名或年份不一致');
  }
  const index = matchEpisode(target, detail, kind);
  if (index === undefined || !detail.episodes[index]) return { detail };
  const url = await api.resolvePlayback(detail.episodes[index], signal, kind);
  const probe = await api.playbackProbe(url, signal, (options.position || 0) > 10);
  return { detail, index, url, probe };
}

export async function choosePlayback(items: SearchResultItem[], target: EpisodeTarget, options: PlaybackOptions = {}): Promise<PlaybackChoice> {
  const excluded = (item: SearchResultItem) => options.exclude?.has(item.sourceKey) || options.exclude?.has(keyOf(item));
  const known = items.filter(item => !excluded(item));
  const checked = new Set<string>();
  try { return await chooseInPriorityOrder(known, target, options, checked); }
  catch (error) {
    options.signal?.throwIfAborted();
    if (!(error instanceof NoPlayableEpisodeError)) throw error;
  }
  // An early search result may only contain preferred sources or a partially completed search.
  // Make the same enabled sources as the manual picker available after the current pool fails.
  if (options.kind === 'adult' && (!options.hSection || options.hSection === 'short')) throw new NoPlayableEpisodeError();
  const sources = options.sources ?? enabledPlaybackSources(options.kind, options.hSection);
  const title = options.title || items[0]?.name || '';
  const year = options.year || items[0]?.year;
  const available = sources.filter(source => !options.exclude?.has(source.key));
  const aliases = options.kind === 'anime' && !options.hSection ? animeSearchAliases(title, options.titleAliases) : [];
  for (const query of [title, ...aliases]) {
    const search = (signal: AbortSignal) => searchPlaybackMatches(query, year, available, { kind: options.kind, hSection: options.hSection, signal });
    const found = aliases.length ? await tryAnimeSourceSearch(search, options.signal) : await search(
      options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(PLAYBACK_SEARCH_TIMEOUT)]) : AbortSignal.timeout(PLAYBACK_SEARCH_TIMEOUT),
    );
    options.signal?.throwIfAborted();
    if (!found) continue;
    const extra = found.filter(item => !excluded(item) && !checked.has(keyOf(item)));
    if (!extra.length) continue;
    try { return await chooseInPriorityOrder(extra, target, options, checked); }
    catch (error) {
      options.signal?.throwIfAborted();
      if (!(error instanceof NoPlayableEpisodeError)) throw error;
    }
  }
  throw new NoPlayableEpisodeError();
}

async function chooseInPriorityOrder(items: SearchResultItem[], target: EpisodeTarget, options: PlaybackOptions, checked: Set<string>): Promise<PlaybackChoice> {
  const preferred = new Set(items.filter(item => {
    const source = resolvePlaybackSource(item, options.sources);
    return source?.preferred === true && sourceSupportsKind(source, options.kind);
  }));
  if (preferred.size) {
    try { return await chooseCandidates([...preferred], target, { ...options, budgetMs: Math.min(options.budgetMs ?? 8500, 6500) }, checked); }
    catch (error) {
      options.signal?.throwIfAborted();
      if (!(error instanceof NoPlayableEpisodeError)) throw error;
    }
  }
  return chooseCandidates(items.filter(item => !preferred.has(item)), target, options, checked);
}

async function chooseCandidates(items: SearchResultItem[], target: EpisodeTarget, options: PlaybackOptions, checked: Set<string>): Promise<PlaybackChoice> {
  const state = useAppStore.getState();
  const candidates = [...new Map(items.map(item => [keyOf(item), item])).values()]
    .sort((a, b) => {
      const recent = (item: SearchResultItem) => { const value = metrics.get(keyOf(item)); return value && Date.now() - value.time < 60_000 ? value.probe : undefined; };
      const pa = recent(a); const pb = recent(b);
      const qa = state.qualityMap[qualityKey(a.sourceKey, a.vodId)]?.height || 0;
      const qb = state.qualityMap[qualityKey(b.sourceKey, b.vodId)]?.height || 0;
      return (pa && pb ? comparePlayback(pa, pb) : Number(Boolean(pb?.playable)) - Number(Boolean(pa?.playable))) || qb - qa;
    }).slice(0, 30);
  if (!candidates.length) throw new NoPlayableEpisodeError();
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  return new Promise((resolve, reject) => {
    const ready: PlaybackChoice[] = [];
    let cursor = 0; let finished = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true; clearTimeout(deadline); if (grace) clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
      const best = ready.sort((a, b) => comparePlayback(a.probe, b.probe))[0];
      controller.abort();
      if (error) reject(error); else if (best) resolve(best); else reject(new NoPlayableEpisodeError());
    };
    const onAbort = () => finish(new DOMException('已取消', 'AbortError'));
    const deadline = setTimeout(() => finish(), options.budgetMs ?? 8500);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    const worker = async () => {
      while (!finished && cursor < candidates.length) {
        const item = candidates[cursor++];
        const source = resolvePlaybackSource(item, options.sources);
        if (!source || !sourceSupportsKind(source, options.kind) || (options.hSection &&
          (!sourceSupportsHSection(source, options.hSection) || !belongsToHSection(item, source, options.hSection)))) continue;
        checked.add(keyOf(item));
        try {
          const { detail, index, url, probe } = await inspectPlaybackCandidate(item, source, target, { ...options, signal });
          if (index === undefined || !url || !probe) continue;
          if (finished || signal.aborted) return;
          metrics.set(keyOf(item), { probe, time: Date.now() });
          if (metrics.size > 200) metrics.delete(metrics.keys().next().value!);
          if (!probe.playable || !canResume(probe.duration, options.duration || 0, options.position || 0)) continue;
          if (probe.height) useAppStore.getState().setQuality({ [qualityKey(item.sourceKey, item.vodId)]: { height: probe.height, from: 'probe', timestamp: Date.now() } });
          ready.push({ item, source, detail, index, url, probe });
          // 第一条可播后只留短窗口比较并发候选，不等最慢的十几家全部返回。
          grace ??= setTimeout(() => finish(), options.graceMs ?? 800);
        } catch { if (signal.aborted) return; }
      }
    };
    void Promise.all(Array.from({ length: Math.min(3, candidates.length) }, worker)).then(() => finish()).catch(() => finish());
  });
}

const CONTEXT_PREFIX = 'libretv-playback:';
export function savePlaybackContext(items: SearchResultItem[]): string {
  // getRandomValues remains available on LAN HTTP, unlike randomUUID.
  const id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  try {
    const keys = Object.keys(sessionStorage).filter((key) => key.startsWith(CONTEXT_PREFIX));
    for (const key of keys.slice(0, Math.max(0, keys.length - 7))) sessionStorage.removeItem(key);
    sessionStorage.setItem(CONTEXT_PREFIX + id, JSON.stringify(items.slice(0, 50)));
  } catch { /* 重启/存储不可用时按片名重新发现，播放链接仍可独立打开。 */ }
  return id;
}
export function loadPlaybackContext(id: string): SearchResultItem[] {
  try {
    const items = JSON.parse(sessionStorage.getItem(CONTEXT_PREFIX + id) || '[]');
    return Array.isArray(items) ? items.filter((item) => typeof item.sourceKey === 'string' && typeof item.vodId === 'string' && typeof item.name === 'string').slice(0, 50) : [];
  } catch { return []; }
}
