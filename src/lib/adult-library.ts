import Dexie, { type EntityTable } from 'dexie';
import type { AdultMediaSection, AdultSection } from './adult-catalog';
import { uniqueAdultTags } from './adult-catalog';
import { hasCurrentAdultMetadataOutcome, H_ANIME_METADATA_RULES, H_MOVIE_METADATA_RULES, numberedMovieMetadata, type AdultManualPlayback, type AdultMetadataBinding, type AdultMetadataCandidate, type AdultMetadataRecord } from './adult-metadata';
import { movieNumber, movieNumberQuery } from './adult-movie-number';
import { sourceIdentity } from './source-policy';
import type { SearchResultItem, SourceConfig } from './types';
import type { ProfessionalRankEntry } from './adult-professional-rankings';

export interface AdultFavorite {
  id: string;
  section: AdultSection;
  item: SearchResultItem;
  addedAt: number;
  checkedEpisodes?: number;
  newEpisodes?: number;
}

export interface AdultViewing {
  id: string;
  section: AdultSection;
  item: SearchResultItem;
  origin: SearchResultItem;
  index: number;
  episodeLabel?: string;
  episodeCount: number;
  position: number;
  duration: number;
  completed: boolean;
  watchedAt: number;
}

export const adultLibrary = new Dexie('yytv-h-library') as Dexie & {
  favorites: EntityTable<AdultFavorite, 'id'>;
  history: EntityTable<AdultViewing, 'id'>;
  metadata: EntityTable<AdultMetadataRecord, 'id'>;
};
adultLibrary.version(1).stores({ favorites: 'id, addedAt', history: 'id, watchedAt' });
adultLibrary.version(2).stores({ metadata: 'id, retryAt' });
adultLibrary.version(3).stores({ metadata: 'id, retryAt' }).upgrade(transaction =>
  transaction.table<AdultMetadataRecord, string>('metadata').where('id').startsWith('["anime",')
    .and(row => row.state !== 'bound' || row.match.provider !== 'javdb').delete());

export function adultItemId(section: AdultSection, item: Pick<SearchResultItem, 'sourceUrl' | 'sourceKey' | 'vodId'>) {
  return JSON.stringify([section, item.sourceUrl ? sourceIdentity(item.sourceUrl) : item.sourceKey, item.vodId]);
}

export function canAutoBindAdultMetadata(section: AdultMediaSection, record: AdultMetadataRecord | undefined, now: number) {
  if (!record) return true;
  if (record.state !== 'pending') return false;
  return record.reason === 'unavailable' ? (record.retryAt ?? 0) <= now : !hasCurrentAdultMetadataOutcome(section, record);
}

export function canQueueAdultMetadata(section: AdultMediaSection, record: AdultMetadataRecord | undefined, force: boolean, restoreRevision?: string) {
  if (restoreRevision !== undefined) return record?.state === 'removed' && record.revision === restoreRevision;
  return force ? !record || record.state === 'pending' : canAutoBindAdultMetadata(section, record, Date.now());
}

export async function saveAutoAdultMetadata(section: AdultMediaSection, record: AdultMetadataRecord, signal?: AbortSignal,
  force = false, restoreRevision?: string) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(record.id);
    signal?.throwIfAborted();
    if (!canQueueAdultMetadata(section, current, force, restoreRevision)) return false;
    if (restoreRevision !== undefined) {
      if (record.state !== 'bound' || !(await reopenAdultCatalogWork(section, record.match, restoreRevision, signal))) return false;
    } else if (record.state === 'bound') {
      const removed = await hasRemovedAdultCatalogWork(section, record.match);
      signal?.throwIfAborted();
      if (removed) return false;
    }
    const rules = section === 'movie' ? { movieRules: H_MOVIE_METADATA_RULES } : { animeRules: H_ANIME_METADATA_RULES };
    await adultLibrary.metadata.put(record.state === 'pending' && record.reason === 'unmatched' ? { ...record, ...rules } : record);
    return true;
  });
}

export function adultMetadataBinding(section: AdultMediaSection, item: SearchResultItem, match: AdultMetadataBinding['match'], method: AdultMetadataBinding['method']) {
  return { id: adultItemId(section, item), state: 'bound', item, match, method, updatedAt: Date.now() } as const;
}

export type BoundAdultMetadata = AdultMetadataBinding & { id: string };

export function saveManualAdultMetadata(section: AdultMediaSection, binding: BoundAdultMetadata, signal: AbortSignal) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const removed = await hasRemovedAdultCatalogWork(section, binding.match);
    signal.throwIfAborted();
    if (removed) return false;
    await adultLibrary.metadata.put(binding);
    return true;
  });
}

export function adultRankBindingId(entry: Pick<ProfessionalRankEntry, 'sourcePath' | 'number' | 'id'>, section: AdultMediaSection = 'movie') {
  return JSON.stringify([section, 'javdb:rank', entry.sourcePath || entry.number || entry.id]);
}

export function saveAdultRankMetadata(id: string, match: AdultMetadataCandidate | undefined, signal: AbortSignal, force: boolean,
  section: AdultMediaSection = 'movie', restoreRevision?: string) {
  const record: AdultMetadataRecord = match?.provider === 'javdb' && (section === 'anime' || match.number)
    ? { id, state: 'bound', match, method: 'auto', rankOnly: true, updatedAt: Date.now() }
    : { id, state: 'pending', reason: 'unmatched' };
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(id);
    signal.throwIfAborted();
    if (restoreRevision !== undefined || current?.state !== 'bound' || !current.rankIndexOnly) {
      return saveAutoAdultMetadata(section, record, signal, force, restoreRevision);
    }
    if (record.state !== 'bound') return false;
    const reference = { ...current };
    delete reference.rankIndexOnly;
    const enriched = { ...current.match, ...record.match, id: current.match.id };
    const related = await adultLibrary.metadata.where('id').startsWith('["anime",')
      .and(row => row.state === 'bound' && row.match.id === enriched.id).toArray();
    signal.throwIfAborted();
    await adultLibrary.metadata.bulkPut([
      ...related.flatMap(row => row.id !== id && row.state === 'bound' && row.method === 'auto'
        ? [{ ...row, match: enriched }] : []),
      { ...reference, match: enriched },
    ]);
    return true;
  });
}

export function indexedAnimeRankReference(entry: ProfessionalRankEntry): BoundAdultMetadata {
  return { id: adultRankBindingId(entry, 'anime'), state: 'bound', rankOnly: true, rankIndexOnly: true, method: 'auto',
    match: { id: 'javdb:' + (entry.number || entry.appId || entry.sourcePath?.slice(3) || entry.id),
      provider: 'javdb', title: entry.title, number: entry.number, cover: entry.cover, date: entry.date, year: entry.year } };
}

export function saveIndexedAnimePlayback(entry: ProfessionalRankEntry, item: SearchResultItem,
  episode: number | undefined, manual: boolean, signal?: AbortSignal) {
  const reference = indexedAnimeRankReference(entry);
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const id = adultItemId('anime', item);
    const [saved, source] = await adultLibrary.metadata.bulkGet([reference.id, id]);
    signal?.throwIfAborted();
    if (saved?.state === 'unbound' || saved?.state === 'removed' || saved?.state === 'bound' && saved.manualPlayback ||
        source?.state === 'unbound' || source?.state === 'removed' ||
        source?.state === 'bound' && source.match.id !== (saved?.state === 'bound' ? saved.match.id : reference.match.id)) return false;
    const current = saved?.state === 'bound' ? saved : { ...reference, updatedAt: Date.now() };
    const removed = await hasRemovedAdultCatalogWork('anime', current.match);
    signal?.throwIfAborted();
    if (removed) return false;
    if (manual) {
      const updated: BoundAdultMetadata = { ...current, manualPlayback: { item, episode, updatedAt: Date.now() } };
      await adultLibrary.metadata.put(updated);
    } else {
      if (source?.state === 'bound') return false;
      await adultLibrary.metadata.bulkPut([current, adultMetadataBinding('anime', item, current.match, 'auto')]);
    }
    return true;
  });
}

function sameMetadataBinding(current: AdultMetadataRecord | undefined, expected: BoundAdultMetadata): current is BoundAdultMetadata {
  return current?.state === 'bound' && current.updatedAt === expected.updatedAt && current.method === expected.method &&
    current.match.id === expected.match.id && current.match.provider === expected.match.provider;
}

export function saveAdultManualPlayback(anchor: BoundAdultMetadata, item: Omit<AdultManualPlayback, 'updatedAt'> | undefined) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(anchor.id);
    if (!sameMetadataBinding(current, anchor) || current.manualPlayback?.updatedAt !== anchor.manualPlayback?.updatedAt) return false;
    const manualPlayback = item && { ...item, updatedAt: Math.max(Date.now(), (current.manualPlayback?.updatedAt ?? 0) + 1) };
    const updated: BoundAdultMetadata = { ...current, manualPlayback };
    await adultLibrary.metadata.put(updated);
    return true;
  });
}

export async function recentAdultCoverFavorites(section: AdultMediaSection, limit: number) {
  const rows = await adultLibrary.favorites.orderBy('addedAt').reverse().filter(row => row.section === section).limit(limit).toArray();
  return rows.map(row => row.item);
}

export function saveRankPlaybackSources(anchor: BoundAdultMetadata, items: SearchResultItem[], signal: AbortSignal, section: AdultMediaSection = 'movie') {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(anchor.id);
    signal.throwIfAborted();
    if (!sameMetadataBinding(current, anchor) || current.manualPlayback?.updatedAt !== anchor.manualPlayback?.updatedAt) return [];
    const records = items.map(item => adultMetadataBinding(section, item, current.match, 'auto'));
    const existing = await adultLibrary.metadata.bulkGet(records.map(record => record.id));
    signal.throwIfAborted();
    const writes = records.filter((_, index) => !existing[index] || existing[index]?.state === 'pending');
    if (writes.length) await adultLibrary.metadata.bulkPut(writes);
    return items.filter((_, index) => {
      const row = existing[index];
      if (row?.state === 'unbound' || row?.state === 'removed') return false;
      if (row?.state !== 'bound') return true;
      return row.match.id === current.match.id || (section === 'movie' && !!current.match.number && row.match.number === current.match.number);
    });
  });
}

function bindingNumber(row: BoundAdultMetadata) {
  return row.match.number ? movieNumber(movieNumberQuery(row.match.number)) : undefined;
}

export function countAdultMetadataTitles(section: AdultMediaSection, rows: BoundAdultMetadata[]) {
  return new Set(rows.map(row => adultCatalogWorkKey(section, row.match))).size;
}

export function filmTagLookupNumber(row: BoundAdultMetadata, now: number): string | undefined {
  if (row.match.provider !== 'jav321' || !row.match.number || row.match.tags?.length) return;
  if (row.tagLookup && ('checked' in row.tagLookup || row.tagLookup.retryAt > now)) return;
  return bindingNumber(row);
}

export async function saveFilmTags(rows: readonly BoundAdultMetadata[], number: string, tags: string[] | null, now: number, javDbTagKeys?: string[], signal?: AbortSignal) {
  const verifiedTags = tags && uniqueAdultTags(tags);
  await adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.bulkGet(rows.map(row => row.id));
    signal?.throwIfAborted();
    const updated = current.flatMap((record, index) => {
      const expected = rows[index];
      if (!sameMetadataBinding(record, expected) || filmTagLookupNumber(record, now) !== number) return [];
      const match = verifiedTags?.length ? {
        ...record.match, tags: verifiedTags, tagSource: 'JavDB' as const, ...(javDbTagKeys?.length && { javDbTagKeys }),
      } : record.match;
      const tagLookup = verifiedTags ? { checked: true as const } : { retryAt: now + 60 * 60_000 };
      return [{ ...record, match, tagLookup }];
    });
    if (updated.length) await adultLibrary.metadata.bulkPut(updated);
  });
}

export function clearAdultMetadataBindings(section: AdultMediaSection) {
  return adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},`).delete();
}

export async function adultMetadataStorage(section: AdultMediaSection) {
  const records = await adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},`).toArray();
  const rows = records.filter((row): row is BoundAdultMetadata => row.state === 'bound');
  const encoder = new TextEncoder();
  const bytes = records.reduce((sum, row) => sum + encoder.encode(JSON.stringify(row)).length, 0);
  return { count: countAdultMetadataTitles(section, rows), bytes };
}

export async function listAdultMetadataBindings(section: AdultMediaSection) {
  const rows = await adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},`).toArray();
  return rows.flatMap(row => {
    if (row.state !== 'bound') return [];
    if (row.item) return [{ ...row, item: row.item }];
    if (row.rankOnly) {
      const item: SearchResultItem = { vodId: row.match.id, name: row.match.title, sourceKey: '', sourceName: '',
        hSection: section, isAdult: true };
      return [{ ...row, item }];
    }
    // Older bindings retained the metadata and source identity, but no catalogue snapshot.
    try {
      const [kind, source, vodId] = JSON.parse(row.id) as [unknown, unknown, unknown];
      if (kind !== section || typeof source !== 'string' || typeof vodId !== 'string' || !vodId) return [];
      const sourceUrl = /^https?:\/\//i.test(source) ? source : undefined;
      const item: SearchResultItem = { name: row.match.title, sourceKey: sourceUrl ? '' : source, sourceUrl, sourceName: '',
        vodId, isAdult: true, hSection: section };
      return [{ ...row, item }];
    } catch { return []; }
  });
}

export function adultCatalogWorkKey(section: AdultMediaSection, match: AdultMetadataCandidate) {
  const number = (section === 'movie' ? numberedMovieMetadata(match) : match.provider === 'javdb' ? match : undefined)?.number;
  return number ? `${section}:${movieNumber(number) || number.normalize('NFKC').trim().toUpperCase()}` : match.id;
}

export function adultCatalogRemovalId(section: AdultMediaSection, match: AdultMetadataCandidate) {
  return JSON.stringify([section, 'catalog-removal', adultCatalogWorkKey(section, match)]);
}

export async function hasRemovedAdultCatalogWork(section: AdultMediaSection, match: AdultMetadataCandidate) {
  return (await adultLibrary.metadata.get(adultCatalogRemovalId(section, match)))?.state === 'removed';
}

async function reopenAdultCatalogWork(section: AdultMediaSection, match: AdultMetadataCandidate, revision: string, signal?: AbortSignal) {
  const marker = await adultLibrary.metadata.get(adultCatalogRemovalId(section, match));
  signal?.throwIfAborted();
  if (marker?.state !== 'removed' || marker.revision !== revision) return false;
  await adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},`)
    .and(row => row.state === 'removed' && row.revision === revision).delete();
  return true;
}

export async function removeAdultSavedCatalogEntry(section: AdultMediaSection, anchor: BoundAdultMetadata) {
  const key = adultCatalogWorkKey(section, anchor.match);
  const markerId = adultCatalogRemovalId(section, anchor.match);
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const rows = await adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},`).toArray();
    const removed = rows.filter((row): row is BoundAdultMetadata =>
      row.state === 'bound' && adultCatalogWorkKey(section, row.match) === key);
    if (!removed.some(row => row.id === anchor.id && sameMetadataBinding(row, anchor))) return;
    const revision = crypto.getRandomValues(new Uint32Array(4)).join('-');
    await adultLibrary.metadata.bulkPut([markerId, ...removed.map(row => row.id)].map(id => ({ id, state: 'removed' as const, revision })));
    return { markerId, revision, rows: removed };
  });
}

export async function restoreAdultSavedCatalogEntry({ markerId, revision, rows }: NonNullable<Awaited<ReturnType<typeof removeAdultSavedCatalogEntry>>>) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.bulkGet([markerId, ...rows.map(row => row.id)]);
    if (current.some(row => row?.state !== 'removed' || row.revision !== revision)) return false;
    await adultLibrary.metadata.delete(markerId);
    await adultLibrary.metadata.bulkPut(rows);
    return true;
  });
}

export function adultItemSource(sources: readonly SourceConfig[], item: Pick<SearchResultItem, 'sourceUrl' | 'sourceKey'>) {
  const url = item.sourceUrl && sourceIdentity(item.sourceUrl);
  return sources.find(source => url ? sourceIdentity(source.url) === url : source.key === item.sourceKey);
}

export async function findAdultFavorite(ids: string[]) {
  return (await adultLibrary.favorites.bulkGet(ids)).find(Boolean);
}

export async function toggleAdultFavorite(item: SearchResultItem, section: AdultSection, ids: string[], selected?: boolean) {
  return adultLibrary.transaction('rw', adultLibrary.favorites, async () => {
    const matches = (await adultLibrary.favorites.bulkGet(ids)).flatMap(row => row ? [row.id] : []);
    if (!(selected ?? !matches.length)) {
      if (matches.length) await adultLibrary.favorites.bulkDelete(matches);
      return false;
    }
    if (matches.length) return true;
    const episodes = item.hgMetadata?.availableEpisodes;
    await adultLibrary.favorites.put({
      id: adultItemId(section, item), section, item, addedAt: Date.now(),
      checkedEpisodes: section === 'short' && episodes && episodes > 0 ? episodes : undefined,
    });
    return true;
  });
}

export function sortAdultFavorites(rows: AdultFavorite[]) {
  return [...rows].sort((a, b) => Number(Boolean(b.newEpisodes)) - Number(Boolean(a.newEpisodes)) || b.addedAt - a.addedAt);
}

export async function updateAdultPersonalCover(row: AdultFavorite | AdultViewing, cover: string) {
  const table = 'watchedAt' in row ? adultLibrary.history : adultLibrary.favorites;
  await adultLibrary.transaction('rw', table, async () => {
    const current = await table.get(row.id);
    if (!current || current.item.pic !== row.item.pic || current.item.pic === cover) return;
    if ('addedAt' in row && (!('addedAt' in current) || current.addedAt !== row.addedAt)) return;
    await table.update(row.id, { 'item.pic': cover });
  });
}

export async function recordAdultEpisodeCheck(favorite: AdultFavorite, count: number) {
  if (favorite.section !== 'short' || !Number.isSafeInteger(count) || count <= 0) return false;
  return adultLibrary.transaction('rw', adultLibrary.favorites, async () => {
    const latest = await adultLibrary.favorites.get(favorite.id);
    if (!latest || latest.addedAt !== favorite.addedAt) return false;
    const before = latest.checkedEpisodes;
    if (before !== undefined && count <= before) return false;
    await adultLibrary.favorites.update(latest.id, {
      checkedEpisodes: count,
      ...(before !== undefined ? { newEpisodes: count } : {}),
    });
    return before !== undefined;
  });
}
