import { animeSearchAliases, parseSeasonSuffix } from './season-title';
import { catalogYear, titleIdentity } from './catalog';
import type { RecommendKind } from './recommend-catalog';
import type { SearchResultItem, VideoDetail } from './types';

export type FollowKind = RecommendKind | 'unknown';
export interface FollowIdentity { titleAliases?: readonly string[]; title: string; year?: string; kind?: FollowKind; cover?: string; doubanId?: string; bangumiId?: string }
export interface FollowProgress { kind?: FollowKind; sourceKey: string; sourceUrl?: string; vodId: string; title: string; year?: string; episodeIndex: number; episodeLabel?: string; totalEpisodes: number; playbackPosition: number; duration: number; timestamp: number }
export interface FollowAvailability { state: 'waiting' | 'pv' | 'feature' | 'episodes' | 'unknown'; latestEpisode?: number; latestLabel?: string; episodeCount: number; previewLabels: string[]; reference?: SearchResultItem; completed?: boolean; totalEpisodes?: number; totalSource?: 'douban' | 'imdb' | 'source' }
export interface FollowEntry extends FollowIdentity { id: string; titleKey: string; addedAt: number; availability: FollowAvailability; newUpdate: boolean; checkedAt?: number; checkError?: string; progress?: FollowProgress }
export const waitingAvailability = (): FollowAvailability => ({ state: 'waiting', episodeCount: 0, previewLabels: [] });
// Strip only explicit preview suffixes, preserving seasons and actual titles such as 预告犯.
export const followTitleKey = (title: string) => titleIdentity(title.replace(/(?:[\s·:：-]+(?:预告(?:片)?|PV\d*|trailer)|[（(【\[]\s*(?:预告(?:片)?|PV\d*|trailer)\s*[）)】\]])\s*$/i, ''));
export const legacyFollowId = (item: FollowIdentity) => `${followTitleKey(item.title)}|${catalogYear(item.year) || ''}`;
export function followId(item: FollowIdentity): string {
  if (item.doubanId) return 'douban:' + item.doubanId;
  if (item.bangumiId) return 'bangumi:' + item.bangumiId;
  return item.kind && item.kind !== 'unknown' ? item.kind + ':' + legacyFollowId(item) : legacyFollowId(item);
}

// Existing keys can have pending edits and tombstones on other devices. Keep them in place.
export function validFollowId(item: FollowIdentity, key: string) {
  return key === followId(item) || key === legacyFollowId(item) ||
    (!!item.bangumiId && key === 'bangumi:' + item.bangumiId) ||
    (!!item.kind && key === item.kind + ':' + legacyFollowId(item));
}

// Earlier anime follows stored only the name returned by the confirmed source.
export function followNames(item: FollowIdentity & { availability?: FollowAvailability }) {
  if (item.kind !== 'anime' && !item.bangumiId) return [item.title];
  const source = item.availability?.reference?.name;
  const aliases = Array.isArray(item.titleAliases) ? item.titleAliases.filter(name => typeof name === 'string') : [];
  const season = parseSeasonSuffix(item.title, true)?.season;
  const names = (source ? [source, ...aliases] : aliases).filter(name => {
    const other = season && parseSeasonSuffix(name, true)?.season;
    return name.length <= 512 && (!other || other === season);
  });
  return [item.title, ...animeSearchAliases(item.title, names)];
}

export function followMatches(a: FollowIdentity, b: FollowIdentity): boolean {
  if (a.doubanId && b.doubanId) return a.doubanId === b.doubanId;
  if (a.bangumiId && b.bangumiId) return a.bangumiId === b.bangumiId;
  if (a.kind && b.kind && a.kind !== 'unknown' && b.kind !== 'unknown' && a.kind !== b.kind) return false;
  if (catalogYear(a.year) && catalogYear(b.year) && catalogYear(a.year) !== catalogYear(b.year)) return false;
  if (followTitleKey(a.title) === followTitleKey(b.title)) return true;
  if (a.kind !== 'anime' && b.kind !== 'anime' && !a.bangumiId && !b.bangumiId) return false;
  const names = followNames(a).map(followTitleKey);
  return followNames(b).some(title => names.includes(followTitleKey(title)));
}
export function inferFollowKind(typeName?: string): FollowKind {
  const type = typeName || '';
  if (/动漫|动画|番剧|国漫|日漫|韩漫|anime|animation/i.test(type)) return 'anime';
  if (/连续剧|电视剧|剧集|短剧|综艺|真人秀|脱口秀|\b(?:series|serial|tv|variety|reality|talk[ -]?show)\b/i.test(type)) return 'tv';
  if (/电影|片(?:$|[\s/,，、])|movie|film/i.test(type)) return 'movie';
  return /剧(?:$|[\s/,，、])|连续|电视/.test(type) ? 'tv' : 'unknown';
}
export const isPreviewLabel = (label: string) => /预告|先导|片花|宣传|(?:\bPV\s*\d*\b)|trailer|teaser/i.test(label);
export const isExtraLabel = (label: string) => /花絮|特辑|彩蛋|解说|访谈|幕后/.test(label);
export function followEpisodeNumber(label: string): number | undefined {
  if (isPreviewLabel(label) || isExtraLabel(label) || /全集|\d+\s*[-~至]\s*\d+/.test(label)) return undefined;
  const text = label.normalize('NFKC').trim();
  const number = text.match(/^(?:第\s*|EP\s*)?0*(\d{1,4})(?:\s*(?:集|话|期)|\s*$)/i);
  if (number && +number[1] > 0) return +number[1];
  const chinese = text.match(/^第([零〇一二两三四五六七八九十百千]+)[集话期]/);
  if (!chinese) return undefined;
  let total = 0, digit = 0;
  for (const char of chinese[1].replace(/两/g, '二').replace(/〇/g, '零')) {
    const unit = char === '十' ? 10 : char === '百' ? 100 : char === '千' ? 1000 : 0;
    if (unit) { total += (digit || 1) * unit; digit = 0; } else digit = '零一二三四五六七八九'.indexOf(char);
  }
  return total + digit || undefined;
}
export function availabilityFromDetail(detail: VideoDetail, candidate: SearchResultItem, kind: FollowKind): FollowAvailability {
  const labels = detail.episodes.map((_, index) => detail.episodeLabels?.[index]?.trim() || '');
  const remarks = detail.videoInfo.remarks || candidate.remarks || '';
  const previewTitle = titleIdentity(candidate.name) !== followTitleKey(candidate.name);
  const previewLabels = [...new Set(labels.filter(isPreviewLabel))].sort();
  const numbered = labels.map((label) => ({ label, number: followEpisodeNumber(label) })).filter((entry) => entry.number !== undefined);
  const base = { episodeCount: 0, previewLabels, reference: candidate };
  if (!detail.episodes.length) return { ...base, state: 'waiting' };
  if (numbered.length && kind !== 'movie') {
    const latest = numbered.reduce((best, entry) => entry.number! > best.number! ? entry : best);
    if (previewTitle || (isPreviewLabel(remarks) && !previewLabels.length)) return { ...base, state: 'pv' };
    const normalized = remarks.normalize('NFKC'), totalMatch = normalized.match(/(?:^|[\s·,，/])全\s*(\d{1,5})\s*[集话期]/);
    const total = detail.videoInfo.totalEpisodes || candidate.totalEpisodes || (totalMatch ? +totalMatch[1] : undefined);
    const completed = detail.videoInfo.isEnd || candidate.isEnd || !!totalMatch || (!/未完结|尚未完结|未完待续|尚未结束/.test(normalized) && /已完结|完结|大结局|全集(?:$|[\s,，])/.test(normalized));
    return { ...base, state: 'episodes', latestEpisode: latest.number, latestLabel: latest.label, episodeCount: new Set(numbered.map((entry) => entry.number)).size, ...(total && total >= latest.number! ? { totalEpisodes: total, totalSource: 'source' as const } : {}), ...(completed && (!total || latest.number! >= total) ? { completed: true } : {}) };
  }
  const formal = labels.filter((label) => label && !isPreviewLabel(label) && !isExtraLabel(label));
  if (previewTitle || (isPreviewLabel(remarks) && !(previewLabels.length && formal.length)) || (previewLabels.length && !formal.length)) return { ...base, state: 'pv', previewLabels: previewLabels.length ? previewLabels : ['PV / 预告'] };
  if (formal.length && (kind === 'movie' || /正片|HD|BD|1080|2160|高清|蓝光|国语|中字|抢先|TC/i.test(formal.join(' ')))) return { ...base, state: 'feature', latestLabel: formal[0], episodeCount: 1 };
  return { ...base, state: 'unknown' };
}
const availabilityRank = (entry: FollowAvailability) => ({ waiting: 0, unknown: 1, pv: 2, feature: 3, episodes: 3 })[entry.state];
export function bestAvailability(entries: FollowAvailability[]): FollowAvailability {
  const best = [...entries].sort((a, b) => availabilityRank(b) - availabilityRank(a) || (b.latestEpisode || 0) - (a.latestEpisode || 0) || b.episodeCount - a.episodeCount)[0] || waitingAvailability();
  const latest = best.latestEpisode || 0;
  const priority = (entry: FollowAvailability) => entry.totalSource === 'douban' ? 2 : entry.totalSource === 'imdb' ? 1 : 0;
  const total = entries.filter(entry => entry.state === best.state && entry.totalEpisodes && entry.totalEpisodes >= latest).sort((a,b) => priority(b) - priority(a) || b.totalEpisodes! - a.totalEpisodes!)[0];
  const explicitEnd = entries.some(entry => entry.state === 'episodes' && entry.completed && (entry.latestEpisode || 0) >= latest);
  const completed = best.state === 'episodes' && (total ? latest >= total.totalEpisodes! && (total.totalSource !== 'source' || explicitEnd) : explicitEnd);
  return { ...best, previewLabels: [...new Set(entries.flatMap((entry) => entry.previewLabels))].sort(), ...(total ? { totalEpisodes: total.totalEpisodes, totalSource: total.totalSource } : {}), ...(completed ? { completed: true } : { completed: undefined }) };
}
export function hasFollowUpdate(before: FollowAvailability, after: FollowAvailability): boolean {
  return availabilityRank(after) > availabilityRank(before) || (after.state === 'episodes' && (after.latestEpisode || 0) > (before.latestEpisode || 0)) || (!before.completed && !!after.completed) || (before.state === 'pv' && after.state === 'pv' && after.previewLabels.some((label) => !before.previewLabels.includes(label)));
}
export function mergeFollowAvailability(latest: FollowEntry, checked: FollowAvailability): Pick<FollowEntry, 'availability' | 'newUpdate'> {
  return { availability: bestAvailability([checked, latest.availability]), newUpdate: latest.newUpdate || hasFollowUpdate(latest.availability, checked) };
}
export function availabilityText(entry: FollowAvailability): string {
  return entry.state === 'episodes' ? `${entry.completed ? '已完结' : '最近更新至'}${entry.completed ? ' · ' : '第 '}${entry.latestEpisode} 集${entry.totalEpisodes ? ` / 共 ${entry.totalEpisodes} 集` : ''}` : entry.state === 'feature' ? '已有正片资源' : entry.state === 'pv' ? 'PV / 预告已更新' : entry.state === 'unknown' ? '发现资源，类型待确认' : '待更新 · 暂未发现资源';
}

export type FollowTab = 'updating' | 'completed';
export function followCategory(entry: FollowEntry): FollowKind {
  if (entry.kind === 'movie' || entry.kind === 'tv' || entry.kind === 'anime') return entry.kind;
  if (entry.bangumiId) return 'anime';
  return inferFollowKind(entry.availability.reference?.typeName);
}
export const followTab = (entry: FollowEntry): FollowTab => (entry.availability.state === 'episodes' && entry.availability.completed) || (followCategory(entry) === 'movie' && entry.availability.state === 'feature') ? 'completed' : 'updating';
export function filterFollowingEntries(entries: FollowEntry[], { category, query = '', onlyUpdates = false }: { category: FollowKind; query?: string; onlyUpdates?: boolean }): FollowEntry[] {
  const keyword = query.trim().toLowerCase();
  return entries.filter(entry => followCategory(entry) === category && (!onlyUpdates || entry.newUpdate) && entry.title.toLowerCase().includes(keyword))
    .sort((a, b) => Number(b.newUpdate) - Number(a.newUpdate) || b.addedAt - a.addedAt);
}
export function followWatchText(entry: FollowEntry): string {
  const progress = entry.progress;
  if (!progress) return '尚未观看';
  if (isPreviewLabel(progress.episodeLabel || '')) return '已看 PV / 预告';
  if (entry.kind === 'movie' || entry.availability.state === 'feature') return '已看正片';
  const number = followEpisodeNumber(progress.episodeLabel || '');
  return number ? `看到第 ${number} 集` : progress.episodeLabel ? `看到${progress.episodeLabel}` : `看到第 ${progress.episodeIndex + 1} 集`;
}
export function followUpdateText(entry: FollowEntry): string {
  const a = entry.availability;
  return a.state === 'episodes' ? `${a.completed ? '已完结' : '更新至'}第 ${a.latestEpisode} 集${a.totalEpisodes ? ` · 共 ${a.totalEpisodes} 集` : ''}` : availabilityText(a);
}
export function followProgressMatches(follow: FollowEntry, progress: Pick<FollowProgress, 'sourceKey' | 'vodId' | 'title' | 'year' | 'kind'>): boolean {
  const sameSource = follow.availability.reference?.sourceKey === progress.sourceKey && follow.availability.reference?.vodId === progress.vodId;
  return followMatches(follow, progress) && (!follow.year || !!progress.year || sameSource);
}

// A title alone cannot choose between two provider records for the same year.
export function followProgressLookup(entries: FollowEntry[]) {
  const byTitle = new Map<string, Set<FollowEntry>>();
  for (const entry of entries) {
    for (const title of followNames(entry)) {
      const key = followTitleKey(title);
      if (!byTitle.has(key)) byTitle.set(key, new Set());
      byTitle.get(key)!.add(entry);
    }
  }
  return (progress: FollowProgress) => {
    const candidates = new Set<FollowEntry>();
    for (const name of followNames(progress)) {
      for (const entry of byTitle.get(followTitleKey(name)) ?? []) {
        if (followProgressMatches(entry, progress)) candidates.add(entry);
      }
    }
    if (candidates.size === 1) return [...candidates][0];
    const exact = [...candidates].filter(({ availability: { reference } }) =>
      reference?.sourceKey === progress.sourceKey && reference.vodId === progress.vodId);
    return exact.length === 1 ? exact[0] : undefined;
  };
}
