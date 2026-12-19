import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { db, findManualWatch, setManualWatch, type HistoryEntry } from './db';
import { indexManualWatches, manualWatchEpisodeNumbers, sameManualWatch } from './manual-watched';

beforeEach(async () => { await db.open(); });
afterEach(async () => { await db.delete(); });

it.each(['movie', 'tv', 'anime'] as const)('persists and cancels a manual %s mark independently of playback progress', async kind => {
  const identity = { title: '作品：第一季', year: '2026', kind, doubanId: '12345' };
  const history: HistoryEntry = { id: 'source_1', sourceKey: 'source', vodId: '1', title: identity.title, year: identity.year, kind,
    episodeIndex: 0, totalEpisodes: 2, playbackPosition: 42, duration: 100, timestamp: 123 };
  const position = { key: 'source_1_0', position: 42, duration: 100, updatedAt: 123 };
  await db.history.put(history);
  await db.progress.put(position);
  await setManualWatch(identity, true, [1, 2, 2]);
  db.close();
  await db.open();
  const sourceIdentity = { title: '作品第一季', year: '2026', kind, sourceKey: 'source', vodId: '1' };
  expect(await findManualWatch(sourceIdentity)).toMatchObject({ ...identity, episodes: [1, 2] });
  expect(await findManualWatch({ ...identity, doubanId: '98765' })).toBeNull();
  expect(await findManualWatch({ ...sourceIdentity, year: '2025' })).toBeNull();
  await setManualWatch(sourceIdentity, false);
  expect(await findManualWatch(identity)).toBeNull();
  expect(await db.history.toArray()).toEqual([history]);
  expect(await db.progress.toArray()).toEqual([position]);
  expect(await db.syncOutbox.count()).toBe(0);
});

it('isolates yearless versions by their source identifier when available', () => {
  const base = { title: '同名作品', kind: 'tv' as const, sourceKey: 'source', vodId: '1' };
  expect(sameManualWatch(base, { ...base, year: '2026' })).toBe(true);
  expect(sameManualWatch(base, { ...base, vodId: '2' })).toBe(false);
  expect(sameManualWatch(base, { ...base, kind: 'anime' })).toBe(false);
});

it('finds marks across poster titles and catalogs without matching remakes or another season', () => {
  const mark = { title: '机甲少女Ⅱ', titleAliases: ['机甲少女 第二季'], kind: 'anime' as const, year: '2026', bangumiId: '123' };
  const isWatched = indexManualWatches([mark]);
  expect(isWatched({ ...mark, title: '另一译名', titleAliases: undefined })).toBe(true);
  expect(isWatched({ title: '机甲少女第二季', kind: 'anime', year: '2026', sourceKey: 'cms', vodId: '10' })).toBe(true);
  expect(isWatched({ title: '另一个译名', titleAliases: ['机甲少女Ⅱ'], kind: 'anime', year: '2026' })).toBe(true);
  expect(isWatched({ ...mark, bangumiId: '999' })).toBe(false);
  expect(isWatched({ title: '机甲少女第二季', kind: 'anime', year: '2016' })).toBe(false);
  expect(isWatched({ title: '机甲少女第二季', kind: 'tv', year: '2026' })).toBe(false);
  expect(isWatched({ title: '机甲少女第三季', kind: 'anime', year: '2026' })).toBe(false);
});

it('uses stable episode numbers across sources and omits trailers and extras', () => {
  expect(manualWatchEpisodeNumbers({
    episodes: ['trailer', 'one', 'bonus', 'three', 'unnamed'],
    episodeLabels: ['PV', 'EP01', '花絮', '第三集', ''],
    videoInfo: { sourceKey: 'source', sourceName: 'Test' },
  })).toEqual([undefined, 1, undefined, 3, 5]);
});
