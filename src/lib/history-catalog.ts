import { catalogYear, sameTitle, titleIdentity } from './catalog';
import type { HistoryEntry } from './db';
import { followEpisodeNumber, followProgressMatches, inferFollowKind, type FollowEntry, type FollowKind } from './following';
import type { RecommendKind } from './recommend-catalog';

export function knownMediaKind(value: unknown): RecommendKind | undefined {
  return value === 'movie' || value === 'tv' || value === 'anime' ? value : undefined;
}

/** Prefer a confirmed recommendation identity; episode counts cannot identify a category. */
export function historyKind(row: Partial<HistoryEntry>, follows: FollowEntry[] = []): FollowKind {
  const kind = knownMediaKind(row.kind) || inferFollowKind(row.typeName);
  if (kind !== 'unknown') return kind;
  if (!row.title || !row.sourceKey || !row.vodId) return 'unknown';
  const identity = { title: row.title, year: row.year, sourceKey: row.sourceKey, vodId: row.vodId };
  const matches = follows.filter((follow) => knownMediaKind(follow.kind) && followProgressMatches(follow, identity));
  const kinds = new Set(matches.map((follow) => follow.kind));
  return kinds.size === 1 ? matches[0].kind! : 'unknown';
}

export function historyDetailMatches(row: Pick<HistoryEntry, 'title' | 'year'>, detail: { title?: string; year?: string }): boolean {
  return !!detail.title && sameTitle(row.title, detail.title) && (!catalogYear(row.year) || !catalogYear(detail.year) || catalogYear(row.year) === catalogYear(detail.year));
}

export function historyEpisodeNumber(row: HistoryEntry) {
  return followEpisodeNumber(row.episodeLabel || '') || row.episodeIndex + 1;
}

export function historyIdentity(row: HistoryEntry, follows: FollowEntry[] = []) {
  return JSON.stringify([historyKind(row, follows), titleIdentity(row.title), catalogYear(row.year) || '']);
}

/** Scope before deduplication and the display limit, so other categories cannot displace matches. */
export function continueWatchingItems(rows: HistoryEntry[], kind?: RecommendKind, follows: FollowEntry[] = [], limit = 12): HistoryEntry[] {
  const seen = new Set<string>();
  return [...rows].sort((a, b) => b.timestamp - a.timestamp).filter((row) => {
    if (row.continueWatchingDismissedAt && row.continueWatchingDismissedAt >= row.timestamp) return false;
    if (kind && historyKind(row, follows) !== kind) return false;
    if (row.duration > 0 && row.playbackPosition >= row.duration - 5 && row.episodeIndex >= row.totalEpisodes - 1) return false;
    const identity = historyIdentity(row, follows);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).slice(0, limit);
}
