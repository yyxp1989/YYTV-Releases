import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAllSources } from './clear-sources';
import { libraryDB } from './books/storage';
import { db } from './db';
import { useAppStore } from './store';
import { flushPendingPersistStrict, PERSIST_KEY } from './persist-storage';
import { pendingLegacySourceKeys } from './legacy-source-migration';

const source = { key: 'custom', name: '测试点播', url: 'https://vod.example/api' };
const stream = { name: '测试直播', url: 'https://live.example/index.m3u', fromSubscriptions: [] };
const book = { id: 'text', bookSourceName: '测试书源', bookSourceUrl: 'https://book.example/', enabled: false, ruleSearch: { bookList: '.item' } };
const comic = { ...book, id: 'comic', bookSourceType: 2 as const, bookSourceName: '测试漫画源' };
const progress = { key: 'custom_1_0', position: 12, duration: 30, updatedAt: 1 };
const shelf = { id: 'shelf', name: '书架资料', author: '作者', sourceId: book.id, sourceName: book.bookSourceName, bookUrl: 'https://book.example/one',
  cover: '', intro: '', kind: '', wordCount: '', latestChapter: '', followed: true, onShelf: true, addedAt: 1, updatedAt: 1 };

let saved: string;
let failNextClear: boolean;
beforeEach(async () => {
  saved = '';
  failNextClear = false;
  vi.stubGlobal('localStorage', {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      if (failNextClear && JSON.parse(value).state.sourcePresetsSuppressed === true) throw Error('写盘失败');
      saved = value;
    },
    removeItem: () => { saved = ''; },
  });
  await libraryDB.open();
  await db.open();
  useAppStore.setState({ customAPIs: [source], envSources: [], envKeysSeen: ['env_0'], selectedKeys: [source.key],
    subscriptions: [{ url: 'https://feeds.example/list.json', name: '测试集合' }], sourcePresetsSuppressed: false,
    liveSubscriptions: [stream], liveSelectedUrls: [stream.url], liveFavorites: ['https://live.example/channel'],
    vodSourceTags: { names: ['自定义'], assignments: { [source.url]: 'custom:自定义' } } });
  await libraryDB.sources.bulkPut([book, comic]);
  await libraryDB.sourceGroups.put({ id: 'group', kind: 'subscription', name: '测试分组', sourceIds: [book.id, comic.id], createdAt: 1, updatedAt: 1 });
  await libraryDB.books.put(shelf);
  await db.progress.put(progress);
  flushPendingPersistStrict();
});
afterEach(async () => {
  await Promise.all([db.delete(), libraryDB.delete()]);
  vi.unstubAllGlobals();
});

it('removes all four types and their groups while preserving book, progress and favorite records', async () => {
  await clearAllSources();
  const state = useAppStore.getState();
  expect(state).toMatchObject({ customAPIs: [], selectedKeys: [], subscriptions: [], sourcePresetsSuppressed: true,
    liveSubscriptions: [], liveSelectedUrls: [], liveFavorites: ['https://live.example/channel'],
    vodSourceTags: { names: ['自定义'], assignments: {} } });
  expect(JSON.parse(localStorage.getItem(PERSIST_KEY)!).state).toMatchObject({ customAPIs: [], liveSubscriptions: [], sourcePresetsSuppressed: true });
  expect(await libraryDB.sources.count()).toBe(0);
  expect(await libraryDB.sourceGroups.count()).toBe(0);
  expect(await libraryDB.books.get(shelf.id)).toEqual(shelf);
  expect(await db.progress.get(progress.key)).toEqual(progress);
  expect(pendingLegacySourceKeys(state)).toEqual([]);
  state.setEnvSources([{ ...source, key: 'env_1' }]);
  state.setLiveEnvSources([{ ...stream, key: 'env_live' }]);
  expect(useAppStore.getState().envSources).toEqual([]);
  expect(useAppStore.getState().liveEnvSources).toEqual([]);
});

it('rolls back library and media sources together when settings cannot be written', async () => {
  failNextClear = true;
  await expect(clearAllSources()).rejects.toThrow('写盘失败');
  expect(useAppStore.getState()).toMatchObject({ customAPIs: [source], liveSubscriptions: [stream], sourcePresetsSuppressed: false });
  expect(JSON.parse(saved).state.customAPIs).toEqual([source]);
  expect(await libraryDB.sources.count()).toBe(2);
  expect(await libraryDB.sourceGroups.count()).toBe(1);
});
