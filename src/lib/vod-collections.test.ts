import { expect, it } from 'vitest';
import { readVodCollections, VOD_COLLECTION_FORMAT, writeVodCollections } from './vod-collection-format';
import { enabledVodCollections, listVodCollections } from './vod-collections';
import { subKeyPrefix } from './store';
import type { SourceConfig } from './types';
import { parseSourceListText } from './source-list-input';

it('round-trips distinct collections, inner groups, priority and independently adapted HG sources', async () => {
  const sub = { url: 'https://subscriptions.example/config.json', name: '电影合集' };
  const prefix = subKeyPrefix(sub.url);
  const sources: SourceConfig[] = [
    { key: 'solo', name: '单条 API', url: 'https://solo.example/api', preferred: true },
    { key: `${prefix}_films`, name: '电影甲', url: 'https://films.example/api', vodGroup: '电影', detail: 'https://films.example' },
    { key: `${prefix}_anime`, name: '动画乙', url: 'https://anime.example/api', vodGroup: '动漫', scope: 'anime' },
    { key: `${prefix}_hg`, name: '黄果短剧', url: 'https://hg.example/hg.json', hg: { id: 'sample.huangguo', version: '1', apiVersion: '1',
      origin: 'https://hg.example', name: '黄果短剧', channels: [{ id: 'short', label: '短剧' }] } },
  ];
  const file = writeVodCollections(listVodCollections(sources, [sub]));
  expect(file).toMatchObject({ format: VOD_COLLECTION_FORMAT, version: 1, collections: [
    { kind: 'standalone', name: '单源', groups: [{ sources: [{ preferred: true }] }] },
    { kind: 'hg', name: '黄果短剧', groups: [{ sources: [{ hg: { id: 'sample.huangguo' } }] }] },
    { kind: 'collection', name: '电影合集', groups: [{ name: '电影' }, { name: '动漫' }] },
  ] });
  const serialized = JSON.stringify(file);
  expect(serialized).not.toContain(sub.url);
  const parsed = await parseSourceListText(serialized);
  expect(parsed.sources.map(source => [source.name, source.vodGroup])).toEqual([
    ['单条 API', undefined], ['黄果短剧', undefined], ['电影甲', '电影'], ['动画乙', '动漫'],
  ]);
  expect(parsed.vodCollections?.at(-1)?.urls).toEqual(['https://films.example/api', 'https://anime.example/api']);
  expect(parsed.liveSources).toEqual([]);
});

it('rejects unknown versions and keeps the first source owner across duplicate collection entries', () => {
  const source = { name: '同一个源', url: 'https://solo.example/api' };
  const payload = { format: VOD_COLLECTION_FORMAT, version: 1, collections: [
    { kind: 'collection', name: '甲', groups: [{ sources: [source] }] },
    { kind: 'collection', name: '乙', groups: [{ sources: [{ ...source, url: source.url + '/' }] }] },
  ] };
  expect(readVodCollections(payload)).toMatchObject({ duplicates: 1, vodCollections: [{ name: '甲' }] });
  expect(() => readVodCollections({ ...payload, version: 7 })).toThrow('不支持此 YYTV 点播源文件版本');
});

it('only lists enabled, deduplicated sources from active groups for export', () => {
  const subscription = { url: 'https://feeds.example/list.json', name: '集合', disabledVodGroups: ['停用组'] };
  const source = (key: string, url: string, vodGroup?: string) => ({ key, url, vodGroup, name: key });
  const collections = enabledVodCollections({
    envSources: [],
    customAPIs: [
      source('manual', 'https://vod.example/api'),
      source('duplicate', 'https://VOD.example:443/api/'),
      source('disabled', 'https://off.example/api'),
      source(subKeyPrefix(subscription.url) + '_0', 'https://group.example/api', '停用组'),
    ],
    selectedKeys: ['manual', 'duplicate', subKeyPrefix(subscription.url) + '_0'],
    subscriptions: [subscription], sourcePreferences: {},
  });
  expect(collections.flatMap(collection => collection.rows.map(row => row.key))).toEqual(['manual']);
});
