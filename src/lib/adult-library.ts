import Dexie, { type EntityTable } from 'dexie';
import type { AdultMediaSection, AdultSection } from './adult-catalog';
import { uniqueAdultTags } from './adult-catalog';
import { adultMetadataProviders, hasCurrentAdultMetadataOutcome, H_ANIME_METADATA_RULES, H_MOVIE_METADATA_RULES, type AdultMetadataBinding, type AdultMetadataCandidate, type AdultMetadataProvider, type AdultMetadataRecord, type AdultMetadataReplaceRequest } from './adult-metadata';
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

export async function saveAutoAdultMetadata(section: AdultMediaSection, record: AdultMetadataRecord, signal?: AbortSignal, force = false) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(record.id);
    signal?.throwIfAborted();
    if (force ? current?.state === 'bound' || current?.state === 'unbound' : !canAutoBindAdultMetadata(section, current, Date.now())) return false;
    const rules = section === 'movie' ? { movieRules: H_MOVIE_METADATA_RULES } : { animeRules: H_ANIME_METADATA_RULES };
    await adultLibrary.metadata.put(record.state === 'pending' && record.reason === 'unmatched' ? { ...record, ...rules } : record);
    return true;
  });
}

export function adultMetadataBinding(section: AdultMediaSection, item: SearchResultItem, match: AdultMetadataBinding['match'], method: AdultMetadataBinding['method']) {
  return { id: adultItemId(section, item), state: 'bound', item, match, method, updatedAt: Date.now() } as const;
}

export type BoundAdultMetadata = AdultMetadataBinding & { id: string };

export function adultRankBindingId(entry: Pick<ProfessionalRankEntry, 'sourcePath' | 'number' | 'id'>, section: AdultMediaSection = 'movie') {
  return JSON.stringify([section, 'javdb:rank', entry.sourcePath || entry.number || entry.id]);
}

export function saveAdultRankMetadata(id: string, match: AdultMetadataCandidate | undefined, signal: AbortSignal, force: boolean, section: AdultMediaSection = 'movie') {
  const record: AdultMetadataRecord = match?.provider === 'javdb' && (section === 'anime' || match.number)
    ? { id, state: 'bound', match, method: 'auto', rankOnly: true, updatedAt: Date.now() }
    : { id, state: 'pending', reason: 'unmatched' };
  return saveAutoAdultMetadata(section, record, signal, force);
}

function sameMetadataBinding(current: AdultMetadataRecord | undefined, expected: BoundAdultMetadata): current is BoundAdultMetadata {
  return current?.state === 'bound' && current.updatedAt === expected.updatedAt && current.method === expected.method &&
    current.match.id === expected.match.id && current.match.provider === expected.match.provider;
}

export function saveRankPlaybackSources(anchor: BoundAdultMetadata, items: SearchResultItem[], signal: AbortSignal, section: AdultMediaSection = 'movie') {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(anchor.id);
    signal.throwIfAborted();
    if (!sameMetadataBinding(current, anchor)) return [];
    const records = items.map(item => adultMetadataBinding(section, item, current.match, 'auto'));
    const existing = await adultLibrary.metadata.bulkGet(records.map(record => record.id));
    signal.throwIfAborted();
    const writes = records.filter((_, index) => existing[index]?.state !== 'bound' && existing[index]?.state !== 'unbound');
    if (writes.length) await adultLibrary.metadata.bulkPut(writes);
    return items;
  });
}

function bindingNumber(row: BoundAdultMetadata) {
  return row.match.number ? movieNumber(movieNumberQuery(row.match.number)) : undefined;
}

export type AdultMetadataReplacementJob = { request: AdultMetadataReplaceRequest; rows: BoundAdultMetadata[] };

export function adultMetadataReplacementJobs(section: AdultMediaSection, rows: BoundAdultMetadata[],
  from: AdultMetadataProvider, to: AdultMetadataProvider): AdultMetadataReplacementJob[] {
  if (from === to || !(adultMetadataProviders[section] as readonly AdultMetadataProvider[]).includes(from)) return [];
  const jobs = new Map<string, AdultMetadataReplacementJob>();
  for (const row of rows) {
    if (row.match.provider !== from) continue;
    let request: AdultMetadataReplaceRequest | undefined;
    if (section === 'movie' && (to === 'jav321' || to === 'javdb')) {
      const number = bindingNumber(row);
      if (number) request = { section, mode: 'replace', provider: to, number };
    }
    if (!request) continue;
    const key = request.number;
    const job = jobs.get(key);
    if (job) job.rows.push(row);
    else jobs.set(key, { request, rows: [row] });
  }
  return [...jobs.values()];
}

export function countAdultMetadataTitles(section: AdultMediaSection, rows: BoundAdultMetadata[]) {
  return new Set(rows.map(row => (section === 'movie' ? bindingNumber(row) : undefined) ?? row.match.id)).size;
}

export function replaceAdultMetadata({ request, rows }: AdultMetadataReplacementJob, match: AdultMetadataCandidate, signal?: AbortSignal) {
  const matchesIdentity = match.number === request.number;
  if (!matchesIdentity || match.provider !== request.provider) return Promise.resolve(false);
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.bulkGet(rows.map(row => row.id));
    signal?.throwIfAborted();
    const updated = current.flatMap((row, index) => sameMetadataBinding(row, rows[index]) ? [{
      ...row, match, updatedAt: Math.max(Date.now(), (row.updatedAt ?? 0) + 1), tagLookup: undefined,
    }] : []);
    if (updated.length) await adultLibrary.metadata.bulkPut(updated);
    return updated.length > 0;
  });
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

export function adultItemSource(sources: SourceConfig[], item: SearchResultItem) {
  const url = item.sourceUrl && sourceIdentity(item.sourceUrl);
  return sources.find(source => url ? sourceIdentity(source.url) === url : source.key === item.sourceKey);
}

export async function findAdultFavorite(ids: string[]) {
  return (await adultLibrary.favorites.bulkGet(ids)).find(Boolean);
}

export async function toggleAdultFavorite(item: SearchResultItem, section: AdultSection, ids: string[]) {
  return adultLibrary.transaction('rw', adultLibrary.favorites, async () => {
    const matches = (await adultLibrary.favorites.bulkGet(ids)).flatMap(row => row ? [row.id] : []);
    if (matches.length) {
      await adultLibrary.favorites.bulkDelete(matches);
      return false;
    }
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
