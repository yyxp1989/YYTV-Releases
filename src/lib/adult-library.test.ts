import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { adultItemId, adultItemSource, adultLibrary, recordAdultEpisodeCheck, sortAdultFavorites, toggleAdultFavorite, updateAdultPersonalCover } from './adult-library';
import type { SearchResultItem } from './types';

const short: SearchResultItem = { vodId: '182', sourceKey: 'old', sourceName: '测试源',
  sourceUrl: 'https://example.com/source/', name: '同名作品', hgMetadata: { tags: [], availableEpisodes: 5 } };

afterEach(async () => { await adultLibrary.favorites.clear(); });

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
