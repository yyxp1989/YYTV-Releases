import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { adultItemId, adultItemSource, adultLibrary, listAdultMetadataBindings, recordAdultEpisodeCheck, saveAdultManualPlayback, indexedAnimeRankReference, saveIndexedAnimePlayback, saveAdultRankMetadata, sortAdultFavorites, toggleAdultFavorite, updateAdultPersonalCover, type BoundAdultMetadata } from './adult-library';
import type { SearchResultItem } from './types';

const short: SearchResultItem = { vodId: '182', sourceKey: 'old', sourceName: '测试源',
  sourceUrl: 'https://example.com/source/', name: '同名作品', hgMetadata: { tags: [], availableEpisodes: 5 } };

afterEach(async () => { await adultLibrary.favorites.clear(); });

it('更换和解绑手动片源保留原片库资料，并拒绝陈旧修改', async () => {
  const row: BoundAdultMetadata = { id: JSON.stringify(['anime', 'javdb:rank', '84']), state: 'bound', method: 'auto', updatedAt: 1,
    match: { id: 'javdb:84', provider: 'javdb', title: '作品 #2' }, rankOnly: true };
  const item = { vodId: 'series', name: '作品合集', isAdult: true, sourceKey: 'one', sourceName: '样例源' };
  try {
    await adultLibrary.metadata.put(row);
    expect(await saveAdultManualPlayback(row, { item, episode: 2 })).toBe(true);
    expect(await saveAdultManualPlayback(row, undefined)).toBe(false);
    const [bound] = await listAdultMetadataBindings('anime');
    expect(bound.manualPlayback).toMatchObject({ item, episode: 2 });
    expect(await saveAdultManualPlayback(bound, { item: { ...item, vodId: 'replacement' }, episode: 2 })).toBe(true);
    const [updated] = await listAdultMetadataBindings('anime');
    expect(updated.manualPlayback?.item.vodId).toBe('replacement');
    expect(await saveAdultManualPlayback(updated, undefined)).toBe(true);
    const [unbound] = await listAdultMetadataBindings('anime');
    expect(unbound.match).toEqual(row.match);
    expect(unbound.manualPlayback).toBeUndefined();
  } finally {
    await adultLibrary.metadata.delete(row.id);
  }
});

describe('H 收藏', () => {
  it('封面补回只更新当前条目的封面，迟到的结果不会覆盖更新过的地址', async () => {
    const id = adultItemId('short', short);
    await toggleAdultFavorite(short, 'short', [id]);
    const saved = (await adultLibrary.favorites.get(id))!;
    await recordAdultEpisodeCheck(saved, 6);
    await updateAdultPersonalCover(saved, 'https://images.example/current.png');
    await updateAdultPersonalCover(saved, 'https://images.example/stale.png');
    expect(await adultLibrary.favorites.get(id)).toMatchObject({
      addedAt: saved.addedAt, newEpisodes: 6, item: { pic: 'https://images.example/current.png' },
    });
    await adultLibrary.favorites.delete(id);
    await updateAdultPersonalCover(saved, 'https://images.example/late.png');
    expect(await adultLibrary.favorites.get(id)).toBeUndefined();
  });

  it('按分类与片源身份保存，源重导入后仍可识别', async () => {
    const source = { url: 'https://example.com/source', key: 'new', name: '测试源' };
    const imported = { ...short, sourceKey: source.key, sourceUrl: source.url };
    const id = adultItemId('short', short);
    expect(adultItemId('short', imported)).toBe(id);
    expect(adultItemSource([source], short)).toEqual(source);
    expect(adultItemId('movie', short)).not.toBe(id);
    expect(adultItemId('short', { ...short, vodId: '183' })).not.toBe(id);
    expect(await toggleAdultFavorite(short, 'short', [id])).toBe(true);
    expect(await toggleAdultFavorite(imported, 'short', [id])).toBe(false);
    expect(await adultLibrary.favorites.count()).toBe(0);
  });

  it('短剧真实可播新增时置顶，不因缺少样本、请求延迟或集数回落误报', async () => {
    const id = adultItemId('short', short);
    await toggleAdultFavorite(short, 'short', [id]);
    const saved = (await adultLibrary.favorites.get(id))!;
    const future = { ...saved, id: 'newer', addedAt: saved.addedAt + 10, checkedEpisodes: undefined };
    await adultLibrary.favorites.put(future);
    expect(await recordAdultEpisodeCheck(future, 8)).toBe(false);
    expect(await recordAdultEpisodeCheck(saved, 0)).toBe(false);
    expect(await recordAdultEpisodeCheck(saved, 6)).toBe(true);
    expect(await recordAdultEpisodeCheck(saved, 4)).toBe(false);
    expect(sortAdultFavorites(await adultLibrary.favorites.toArray()).map(row => [row.id, row.newEpisodes]))
      .toEqual([[id, 6], ['newer', undefined]]);
    await adultLibrary.favorites.delete(id);
    expect(await recordAdultEpisodeCheck(saved, 12)).toBe(false);
    expect(await adultLibrary.favorites.get(id)).toBeUndefined();
  });
});

it('从封面索引绑定的片目补齐正式资料时保留集数、片源和片库标识', async () => {
  const entry = { id: 'remote42', title: '跨页动漫 #2', number: 'AN-242' };
  const reference = indexedAnimeRankReference(entry);
  const item = { vodId: 'translation', name: '作品合集', sourceKey: 'anime-index', sourceName: '样例源' };
  const other = { ...item, vodId: 'verified' };
  const signal = new AbortController().signal;
  try {
    expect(await saveIndexedAnimePlayback(entry, other, 2, false, signal)).toBe(true);
    expect(await saveIndexedAnimePlayback(entry, item, 2, true)).toBe(true);
    expect(await saveIndexedAnimePlayback(entry, other, 2, false, signal)).toBe(false);
    expect(await saveAdultRankMetadata(reference.id, { ...reference.match, id: 'javdb:other-key', studio: '样例片商' }, signal, true, 'anime')).toBe(true);
    const stored = await adultLibrary.metadata.get(reference.id);
    expect(stored).toMatchObject({ manualPlayback: { item, episode: 2 }, match: { id: reference.match.id, studio: '样例片商' } });
    expect(stored).not.toHaveProperty('rankIndexOnly');
    expect(await adultLibrary.metadata.get(adultItemId('anime', other))).toMatchObject({ match: { studio: '样例片商' } });
  } finally {
    await adultLibrary.metadata.bulkDelete([reference.id, adultItemId('anime', item), adultItemId('anime', other)]);
  }
});
