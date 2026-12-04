import Dexie, { type EntityTable } from 'dexie';
import type { AdultMediaSection, AdultSection } from './adult-catalog';
import { hasCurrentAdultMetadataOutcome, H_ANIME_METADATA_RULES, H_MOVIE_METADATA_RULES, type AdultMetadataBinding, type AdultMetadataRecord } from './adult-metadata';
import { sourceIdentity } from './source-policy';
import type { SearchResultItem, SourceConfig } from './types';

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

export function adultItemId(section: AdultSection, item: Pick<SearchResultItem, 'sourceUrl' | 'sourceKey' | 'vodId'>) {
  return JSON.stringify([section, item.sourceUrl ? sourceIdentity(item.sourceUrl) : item.sourceKey, item.vodId]);
}

export function canAutoBindAdultMetadata(section: AdultMediaSection, record: AdultMetadataRecord | undefined, now: number) {
  if (!record) return true;
  if (record.state !== 'pending') return false;
  return record.reason === 'unavailable' ? (record.retryAt ?? 0) <= now : !hasCurrentAdultMetadataOutcome(section, record);
}

export async function saveAutoAdultMetadata(section: AdultMediaSection, record: AdultMetadataRecord) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const current = await adultLibrary.metadata.get(record.id);
    if (!canAutoBindAdultMetadata(section, current, Date.now())) return;
    const rules = section === 'movie' ? { movieRules: H_MOVIE_METADATA_RULES } : { animeRules: H_ANIME_METADATA_RULES };
    await adultLibrary.metadata.put(record.state === 'pending' && record.reason === 'unmatched' ? { ...record, ...rules } : record);
  });
}

export function adultMetadataBinding(section: AdultMediaSection, item: SearchResultItem, match: AdultMetadataBinding['match'], method: AdultMetadataBinding['method']) {
  return { id: adultItemId(section, item), state: 'bound', item, match, method, updatedAt: Date.now() } as const;
}

export async function listAdultMetadataBindings(section: AdultMediaSection) {
  const rows = await adultLibrary.metadata.where('id').startsWith(`[${JSON.stringify(section)},`).toArray();
  return rows.flatMap(row => {
    if (row.state !== 'bound') return [];
    if (row.item) return [{ ...row, item: row.item }];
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
