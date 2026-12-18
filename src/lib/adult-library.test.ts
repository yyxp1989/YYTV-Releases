import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { adultCatalogRemovalId, adultItemId, adultItemSource, adultLibrary, adultMetadataBinding, listAdultMetadataBindings, recordAdultEpisodeCheck, removeAdultSavedCatalogEntry, restoreAdultSavedCatalogEntry, saveAdultManualPlayback, saveAutoAdultMetadata, indexedAnimeRankReference, saveIndexedAnimePlayback, saveAdultRankMetadata, saveRankPlaybackSources, sortAdultFavorites, toggleAdultFavorite, updateAdultPersonalCover, type BoundAdultMetadata } from './adult-library';
import type { SearchResultItem } from './types';

const short: SearchResultItem = { vodId: '182', sourceKey: 'old', sourceName: '测试源',
  sourceUrl: 'https://example.com/source/', name: '同名作品', hgMetadata: { tags: [], availableEpisodes: 5 } };

afterEach(async () => { await adultLibrary.favorites.clear(); await adultLibrary.metadata.clear(); });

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

it('移除片库条目会清除同一作品的补全和片源绑定，且阻止迟到的自动补全', async () => {
  const match = { id: 'javdb:XY-123', provider: 'javdb' as const, title: '核对过的影片', number: 'XY-123' };
  const item = { ...short, hSection: 'movie' as const, typeId: '31', typeName: '影片' };
  const rankId = JSON.stringify(['movie', 'javdb:rank', '/v/xy-123']);
  const rank: BoundAdultMetadata = { id: rankId, state: 'bound', method: 'auto', rankOnly: true, updatedAt: 10, match };
  const firstSource: BoundAdultMetadata = {
    id: adultItemId('movie', item), state: 'bound', method: 'auto', updatedAt: 11, item, match,
  };
  const secondItem = { ...item, sourceKey: 'other', sourceName: '另一来源',
    sourceUrl: 'https://other.test/api', vodId: '456' };
  const secondSource: BoundAdultMetadata = {
    id: adultItemId('movie', secondItem), state: 'bound', method: 'auto', updatedAt: 12,
    item: secondItem, match: { ...match, id: 'javdb:XY-123-alt' },
  };
  const unrelated: BoundAdultMetadata = {
    id: adultItemId('movie', { ...item, vodId: 'other-film' }), state: 'bound', method: 'auto', updatedAt: 13,
    item: { ...item, vodId: 'other-film' }, match: { ...match, id: 'javdb:XY-456', title: '另一影片', number: 'XY-456' },
  };
  const ids = [rank.id, firstSource.id, secondSource.id, unrelated.id];
  await adultLibrary.metadata.bulkPut([rank, firstSource, secondSource, unrelated]);
  try {
    const removed = await removeAdultSavedCatalogEntry('movie', rank);
    if (!removed) throw new Error('片目未移除');
    expect(removed.rows.map(row => row.id).sort()).toEqual([rank.id, firstSource.id, secondSource.id].sort());
    for (const row of removed.rows) expect(await adultLibrary.metadata.get(row.id)).toEqual({
      id: row.id, state: 'removed', revision: removed.revision,
    });
    expect(await adultLibrary.metadata.get(unrelated.id)).toEqual(unrelated);
    expect(await listAdultMetadataBindings('movie')).toEqual([expect.objectContaining({ id: unrelated.id })]);
    expect(await saveAdultRankMetadata(rank.id, match, new AbortController().signal, true, 'movie')).toBe(false);
    expect(await saveRankPlaybackSources(rank, [item, secondItem], new AbortController().signal, 'movie')).toEqual([]);
    const thirdSource = adultMetadataBinding('movie', { ...item, vodId: 'late' }, { ...match, number: 'XY-0123' }, 'auto');
    expect(await saveAutoAdultMetadata('movie', thirdSource)).toBe(false);

    expect(await restoreAdultSavedCatalogEntry(removed)).toBe(true);
    expect(await listAdultMetadataBindings('movie')).toHaveLength(4);
  } finally {
    await adultLibrary.metadata.bulkDelete(ids);
  }
});

it('移除动漫片目只清除该集的片库和来源绑定，其他系列集数保留', async () => {
  const series = 'OVA 样本系列';
  const match = { id: 'javdb:OVA-5', provider: 'javdb' as const, title: 'OVA 样本 #5', series };
  const rankId = JSON.stringify(['anime', 'javdb:rank', 'OVA-5']);
  const rank: BoundAdultMetadata = {
    id: rankId, state: 'bound', method: 'auto', rankOnly: true, updatedAt: 20, match,
  };
  const sourceItem = { ...short, hSection: 'anime' as const, typeId: '32', typeName: '里番动漫' };
  const sourceBinding: BoundAdultMetadata = {
    id: adultItemId('anime', sourceItem), state: 'bound', method: 'auto', updatedAt: 21,
    item: sourceItem, match,
  };
  const otherEpisode: BoundAdultMetadata = {
    id: JSON.stringify(['anime', 'javdb:rank', 'OVA-6']), state: 'bound', method: 'auto', rankOnly: true,
    updatedAt: 22, match: { id: 'javdb:OVA-6', provider: 'javdb', title: 'OVA 样本 #6', series },
  };
  const ids = [rank.id, sourceBinding.id, otherEpisode.id];
  await adultLibrary.metadata.bulkPut([rank, sourceBinding, otherEpisode]);
  try {
    const removed = await removeAdultSavedCatalogEntry('anime', rank);
    if (!removed) throw new Error('片目未移除');
    expect(removed.rows.map(row => row.id).sort()).toEqual([rank.id, sourceBinding.id].sort());
    expect(await adultLibrary.metadata.get(rank.id)).toEqual({ id: rank.id, state: 'removed', revision: removed.revision });
    expect(await adultLibrary.metadata.get(sourceBinding.id)).toEqual({ id: sourceBinding.id, state: 'removed', revision: removed.revision });
    expect(await listAdultMetadataBindings('anime')).toEqual([expect.objectContaining({ id: otherEpisode.id })]);
    expect(await saveIndexedAnimePlayback({ id: 'OVA-5', title: 'OVA 样本 #5', number: 'OVA-5' }, sourceItem, 5, false)).toBe(false);
    expect(await restoreAdultSavedCatalogEntry(removed)).toBe(true);
    expect(await listAdultMetadataBindings('anime')).toHaveLength(3);
  } finally {
    await adultLibrary.metadata.bulkDelete(ids);
  }
});

it('只有明确重新收录并完成补全才解除移除标记，先前的撤销不会恢复旧版本', async () => {
  const match = { id: 'javdb:XY-120', provider: 'javdb' as const, title: '旧片名', number: 'XY-120' };
  const id = JSON.stringify(['movie', 'javdb:rank', 'XY-120']);
  const marker = adultCatalogRemovalId('movie', match);
  const signal = new AbortController().signal;
  await saveAdultRankMetadata(id, match, signal, true);
  const [original] = await listAdultMetadataBindings('movie');
  const first = await removeAdultSavedCatalogEntry('movie', original);
  if (!first) throw new Error('片目未移除');
  expect(await saveAdultRankMetadata(id, undefined, signal, true, 'movie', first.revision)).toBe(false);
  expect(await saveAdultRankMetadata(id, { ...match, number: 'XY-222' }, signal, true, 'movie', first.revision)).toBe(false);
  expect(await adultLibrary.metadata.get(marker)).toMatchObject({ revision: first.revision });
  expect(await saveAdultRankMetadata(id, { ...match, title: '新片名' }, signal, true, 'movie', first.revision)).toBe(true);
  expect(await adultLibrary.metadata.get(marker)).toBeUndefined();
  const [reopened] = await listAdultMetadataBindings('movie');
  const second = await removeAdultSavedCatalogEntry('movie', reopened);
  if (!second) throw new Error('片目未再次移除');
  expect(await restoreAdultSavedCatalogEntry(first)).toBe(false);
  expect(await restoreAdultSavedCatalogEntry(second)).toBe(true);
  expect((await listAdultMetadataBindings('movie'))[0]?.match.title).toBe('新片名');
});
