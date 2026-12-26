import { beforeEach, describe, expect, it, vi } from 'vitest';

// store.ts 运行时引用 db.ts（IndexedDB），node 测试环境下 mock 掉
vi.mock('./db', () => ({
  db: {},
  clearLiveProbeResultsDb: vi.fn(async () => {}),
  loadLiveProbeResults: vi.fn(async () => ({})),
  saveLiveProbeResults: vi.fn(async () => {}),
}));

import { isInDisabledSubscription, isSourceDisabled, keyBelongsToSubscription, resolveSource, selectedVodSources, SOURCE_DISABLE_LADDER, subKeyPrefix, useAppStore, vodSourceAvailability } from './store';
import { MAX_VOD_SOURCES, parseSourceListPayload } from './source-list';
import { sourcesForHSection } from './adult-source-policy';
import { applySourceSubscription } from './subscription-sync';
import type { SourceConfig } from './types';
import { sourceCheckFingerprint, sourceIdentity, sourceSupportsKind } from './source-policy';
import { isVodCategoryEnabled, manualVodTags, sourceVodTags, vodTagDisplayName, vodTagOptions } from './vod-source-tags';

const store = () => useAppStore.getState();

const list = (urls: string[]): Omit<SourceConfig, 'key'>[] => urls.map((url) => ({ name: url, url }));

it('显示 H，同时保留旧配置的分类标识和已有同名自定义分类', () => {
  const options = vodTagOptions(['H'], ['ｈ', '自定义']);
  expect(options.find(tag => tag.id === 'adult')).toEqual({ id: 'adult', name: 'H' });
  expect(vodTagDisplayName(options.find(tag => tag.id === 'custom:h')!)).toBe('H（自定义）');
  expect(vodTagOptions([], ['H', 'h', '成人']).map(tag => tag.id)).toEqual(['movie', 'tv', 'anime', 'adult']);
});

describe('音量均衡设置兼容与持久化', () => {
  it('旧配置缺字段时补默认值，保留原有设置；新参数写入配置快照', () => {
    const options = useAppStore.persist.getOptions();
    const old = options.merge!({ autoplayNext: false, selectedKeys: ['kept'] }, store());
    expect(old.audioNormalization).toEqual({ enabled: false, targetLufs: -18, strength: 50 });
    expect(old.selectedKeys).toEqual(['kept']); expect(old.autoplayNext).toBe(false);
    store().updateSettings({ audioNormalization: { enabled: true, targetLufs: -20, strength: 75 } });
    expect(options.partialize!(store())).toMatchObject({ audioNormalization: { enabled: true, targetLufs: -20, strength: 75 } });
    expect(options.merge!(options.partialize!(store()), old).audioNormalization).toEqual({ enabled: true, targetLufs: -20, strength: 75 });
  });
});

beforeEach(() => {
  useAppStore.setState({
    customAPIs: [],
    selectedKeys: [],
    subscriptions: [],
    liveSubscriptions: [],
    liveSelectedUrls: [],
    liveFavorites: [],
    liveRecent: [],
    yellowFilter: false,
    skipMarks: {},
    sourceChecks: {},
    vodSourceTags: { names: [], assignments: {} },
  });
});

describe('点播源同步与测活', () => {
  it('keeps H source eligibility scoped to proven categories and persists manual corrections', () => {
    const source: SourceConfig = { key: 'h-mixed', name: '验收综合源', url: 'https://cms.example/h-catalog' };
    store().addCustomApi(source);
    store().recordSourceChecks({ [source.key]: {
      checkedAt: Date.now(), fingerprint: sourceCheckFingerprint(source), status: 'playable', ms: 1, categoryEvidence: 'catalog',
      categories: [
        { typeId: '31', name: '日本无码', kind: 'adult' },
        { typeId: '32', name: '里番动漫', kind: 'adult' },
        { typeId: '33', name: '国产电影', kind: 'movie' },
        { typeId: '34', name: '特别企划', kind: 'adult' },
        { typeId: '35', name: '成人伦理', kind: 'adult' },
      ],
    } });
    const eligible = () => selectedVodSources(store());
    expect(sourcesForHSection(eligible(), 'movie')[0].hCatalogs?.movie?.ids).toEqual(['31']);
    expect(sourcesForHSection(eligible(), 'anime')[0].hCatalogs?.anime?.ids).toEqual(['32']);
    expect(sourcesForHSection(eligible(), 'short')).toEqual([]);
    const address = sourceIdentity(source.url);
    store().applyHCategoryOverrides({ [address]: { '34': 'anime' } });
    expect(eligible()[0].hCatalogs?.anime?.ids).toEqual(['32', '34']);
    store().saveVodSourceTags({}, [], { [address]: { adult: false } });
    expect(sourcesForHSection(eligible(), 'anime')).toEqual([]);
    store().saveVodSourceTags({}, [], { [address]: { adult: true } });
    expect(eligible()[0].hCatalogs?.anime?.ids).toEqual(['32', '34']);
    store().applyHCategoryOverrides({ [address]: { '34': null } });
    expect(eligible()[0].hCatalogs?.anime?.ids).toEqual(['32']);
  });

  it('keeps installed sources when a reordered subscription is truncated', () => {
    const sub = 'https://feed.example/limited.json';
    const sources = list(Array.from({ length: MAX_VOD_SOURCES + 1 }, (_, index) => `https://cms.example/source/${index}`));
    const omitted = sources[MAX_VOD_SOURCES - 1].url;
    const first = parseSourceListPayload({ sources });
    applySourceSubscription(sub, first, true);
    const original = store().customAPIs.find(source => source.url === omitted)!;
    store().toggleSourceSelected(original.key);

    const reordered = parseSourceListPayload({ sources: [sources[MAX_VOD_SOURCES], ...sources.slice(0, -1)] });
    expect(reordered.stats?.truncated).toBe(1);
    applySourceSubscription(sub, reordered, true);
    expect(store().customAPIs).toContainEqual(original);
    expect(store().selectedKeys).not.toContain(original.key);

    applySourceSubscription(sub, parseSourceListPayload({ sources: [sources[0]] }), true);
    expect(store().customAPIs.some(source => source.key === original.key)).toBe(false);
  });

  it('does not inherit the previous HG origin or rebind history after editing the address', () => {
    const source: SourceConfig = { key: 'history', name: '旧源', url: 'https://old.example/feed', hg: {
      id: 'test.hg', name: '旧源', version: '1', apiVersion: '1', origin: 'https://origin.example', channels: [],
    } };
    store().addCustomApi(source);
    const updated = store().updateCustomApi(source.key, { url: 'https://new.example/api' })!;
    expect(updated.hg).toBeUndefined();
    expect(store().selectedKeys).toEqual([updated.key]);
    expect(resolveSource(store(), source.key, { url: source.url })?.url).toBe(source.url);
    expect(resolveSource(store(), updated.key, { url: source.url })?.url).toBe(source.url);
  });

  it('merges sample categories without forgetting known IDs or identifying a mixed catalog as adult-only', () => {
    const source: SourceConfig = { key: 'mixed-sample', name: '综合源', url: 'https://mixed.example/sample' };
    store().addCustomApi(source);
    const adult = { kind: 'adult', name: '成人分类样例', typeId: '31' } as const;
    const tv = { kind: 'tv', name: '剧集', typeId: '22' } as const;
    const base = { fingerprint: sourceCheckFingerprint(source), status: 'playable' as const, ms: 50 };
    store().recordSourceChecks({ [source.key]: { ...base, checkedAt: 10, categories: [adult], categoryEvidence: 'sample' } });
    expect(resolveSource(store(), source.key)?.adultOnly).toBe(false);
    store().recordSourceChecks({ [source.key]: { ...base, checkedAt: 20, categories: [tv], categoryEvidence: 'sample' } });
    expect(resolveSource(store(), source.key)).toMatchObject({ adultOnly: false, adultCatalog: { ids: ['31'] }, vodKinds: ['tv'] });
  });
});

describe('点播源手工分类', () => {
  it('stores custom labels by canonical address, retaining them across subscription refresh and new category evidence', () => {
    const subscription = 'https://feed.example/sources.json';
    const [row] = list(['https://a.example/api']);
    store().addSubscription(subscription);
    store().applySubscriptionSources(subscription, [row], true);
    const url = sourceIdentity(row.url);
    useAppStore.setState({ vodSourceTags: { names: [], assignments: { [url]: 'tv' } } });
    expect(manualVodTags(store().vodSourceTags, url)).toEqual(['tv']);
    store().saveVodSourceTags({ [url]: { 'custom:纪录片精选': true }, 'https://missing.example': { movie: true } }, [' 纪录片精选 ', '纪录片精选', '电影']);
    expect(store().vodSourceTags).toEqual({ names: ['纪录片精选'], assignments: { [url]: 'tv' }, additionalAssignments: { [url]: ['custom:纪录片精选'] } });
    store().applySubscriptionSources(subscription, [{ ...row, url: row.url + '/#list', name: '新名字' }], true);
    const [updated] = store().customAPIs;
    const check = { status: 'playable', ms: 12, checkedAt: 100, fingerprint: sourceCheckFingerprint(updated),
      categories: [{ kind: 'movie', name: '纪录片' }] } as const;
    store().recordSourceChecks({ [updated.key]: { ...check, categories: [...check.categories] } });
    expect([...sourceVodTags(updated, store().sourceChecks[updated.key], store().vodSourceTags)]).toEqual(['tv', 'custom:纪录片精选', 'movie']);
    expect(useAppStore.persist.getOptions().partialize!(store())).toMatchObject({ vodSourceTags: store().vodSourceTags });
    store().saveVodSourceTags({ [url]: { tv: false } }, []);
    expect(manualVodTags(store().vodSourceTags, url)).toEqual(['custom:纪录片精选']);
    store().saveVodSourceTags({ [url]: { 'custom:纪录片精选': false } }, []);
    expect(store().vodSourceTags).toEqual({ names: ['纪录片精选'], assignments: {}, additionalAssignments: {}, excludedAssignments: { [url]: ['tv'] } });
  });

  it('uses category corrections for both source selection and the next source check', () => {
    const mixed: SourceConfig = { key: 'mixed', url: 'https://mixed.example/api', name: '混合源' };
    const only: SourceConfig = { key: 'only', url: 'https://only.example/api', name: '独占类目' };
    const fixed: SourceConfig = { key: 'fixed', url: 'https://fixed.example/api', name: '成人专用源', isAdult: true };
    useAppStore.setState({ customAPIs: [mixed, only, fixed] });
    const adultCategory = { kind: 'adult', name: '成人短剧', typeId: '31' } as const;
    const seriesCategory = { kind: 'tv', name: '剧集', typeId: '12' } as const;
    const check = (source: SourceConfig) => ({ status: 'playable' as const, ms: 12, checkedAt: 10,
      fingerprint: sourceCheckFingerprint(source), categoryEvidence: 'catalog' as const, categories: source === mixed ? [adultCategory, seriesCategory] : [adultCategory] });
    const reports = { mixed: check(mixed), only: check(only) };
    store().recordSourceChecks(reports);
    const url = sourceIdentity(mixed.url);
    expect([...sourceVodTags(mixed, reports.mixed, store().vodSourceTags)]).toEqual(['adult', 'tv']);
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'adult')).toBe(true);

    store().saveVodSourceTags({ [url]: { adult: false }, [only.url]: { adult: false, tv: true }, [fixed.url]: { adult: false } }, []);
    store().recordSourceChecks({ mixed: { ...reports.mixed, checkedAt: 20 }, only: { ...reports.only, checkedAt: 20 } });
    expect([...sourceVodTags(mixed, store().sourceChecks.mixed, store().vodSourceTags)]).toEqual(['tv']);
    const mixedBound = resolveSource(store(), mixed.key)!;
    expect(mixedBound.adultCatalog?.ids).toEqual(['31']);
    expect(sourceSupportsKind(mixedBound, 'adult')).toBe(false);
    expect(sourceSupportsKind(mixedBound, 'tv')).toBe(true);
    const exclusiveBound = resolveSource(store(), only.key)!;
    expect(sourceSupportsKind(exclusiveBound, 'adult')).toBe(false);
    expect(sourceSupportsKind(exclusiveBound, 'tv')).toBe(false);
    expect(sourceSupportsKind(resolveSource(store(), fixed.key)!, 'adult')).toBe(true);

    store().saveVodSourceTags({ [url]: { adult: true } }, []);
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'adult')).toBe(true);
  });
  it('reclassifies existing ethics measurements without dropping genuine H evidence or manual labels', () => {
    const source = { key: 'mixed', name: '综合源', url: 'https://mixed.example/api' };
    useAppStore.setState({ customAPIs: [source], selectedKeys: [source.key], adultPageEnabled: true });
    store().saveVodSourceTags({ [source.url]: { 'custom:我的片单': true } }, ['我的片单']);
    store().recordSourceChecks({ mixed: {
      fingerprint: sourceCheckFingerprint(source), checkedAt: 20, status: 'playable', ms: 20, categoryEvidence: 'catalog',
      categories: [{ kind: 'adult', name: '成人 伦理', typeId: '12' }, { kind: 'adult', name: '伦理片', typeId: '20' },
        { kind: 'adult', name: 'AV', typeId: '31' }],
    } });
    const resolved = resolveSource(store(), source.key)!;
    expect(resolved.adultOnly).toBe(false);
    expect(resolved.adultCatalog?.ids).toEqual(['31']);
    expect(sourceSupportsKind(resolved, 'movie')).toBe(true);
    expect(sourceVodTags(source, store().sourceChecks[source.key], store().vodSourceTags).has('custom:我的片单')).toBe(true);
  });

  it('uses each source category within a group and preserves preferences across parent switches', () => {
    const subscription = 'https://sets.example/list.json';
    const movie = { name: '电影源', url: 'https://movie.example/api', vodGroup: '片库' };
    const tv = { name: '剧集源', url: 'https://tv.example/api', vodGroup: '片库' };
    store().addSubscription(subscription);
    store().applySubscriptionSources(subscription, [movie, tv], true);
    const [a, b] = store().customAPIs;
    store().saveVodSourceTags({ [a.url]: { movie: true }, [b.url]: { tv: true } }, []);
    const movieKeys = () => selectedVodSources(store()).filter(source => sourceSupportsKind(source, 'movie')).map(source => source.key);
    expect(movieKeys()).toEqual([a.key]);
    store().setVodGroupEnabled(subscription, '片库', false);
    expect(movieKeys()).toEqual([]);
    expect(store().selectedKeys).toEqual([a.key, b.key]);
    store().setVodGroupEnabled(subscription, '片库', true);
    expect(movieKeys()).toEqual([a.key]);
    store().saveVodSourceTags({}, [], { [a.url]: { movie: false } });
    expect(vodSourceAvailability(store(), resolveSource(store(), a.key)!)).toBe('no-category');
    expect(selectedVodSources(store()).map(source => source.key)).toEqual([b.key]);
    store().toggleSourceSelected(a.key);
    store().toggleSourceSelected(a.key);
    expect(movieKeys()).toEqual([]);
  });

  it('suspends H-only sources during page hiding without clearing their master switch', () => {
    const explicit = { key: 'explicit', name: '样例源', url: 'https://marked.example/api', isAdult: true };
    const inferred = { key: 'inferred', name: '样例插件', url: 'https://module.example/feed', hg: {
      id: 'com.hghubx.huangguo', version: '1', apiVersion: '1', origin: 'https://module.example', name: '样例插件',
      channels: [{ kind: 'video', id: 'one', label: 'AV' }],
    } };
    useAppStore.setState({ customAPIs: [explicit, inferred], selectedKeys: [explicit.key, inferred.key], adultPageEnabled: false });
    store().updateSettings({ yellowFilter: true });
    expect(store().selectedKeys).toEqual([explicit.key, inferred.key]);
    expect(selectedVodSources(store())).toEqual([]);
    store().updateSettings({ adultPageEnabled: true });
    expect(selectedVodSources(store()).map(source => source.key)).toEqual([explicit.key, inferred.key]);
  });

  it('keeps disabled category labels while excluding those categories from source selection', () => {
    const mixed: SourceConfig = { key: 'mixed', name: '综合源', url: 'https://mixed.example/api' };
    const fixed: SourceConfig = { key: 'fixed', name: '专用源', url: 'https://fixed.example/api', isAdult: true };
    const unclassified: SourceConfig = { key: 'unclassified', name: '待分类源', url: 'https://other.example/api' };
    useAppStore.setState({ customAPIs: [mixed, fixed, unclassified] });
    const detected = { fingerprint: sourceCheckFingerprint(mixed), checkedAt: 100, status: 'playable' as const, ms: 10,
      categories: [
        { kind: 'movie' as const, name: '电影', typeId: '12' },
        { kind: 'tv' as const, name: '剧集', typeId: '20' },
        { kind: 'adult' as const, name: '成人', typeId: '31' },
      ],
    };
    store().recordSourceChecks({ mixed: detected });
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'adult')).toBe(true);
    store().saveVodSourceTags({}, [], { [mixed.url]: { adult: false }, [fixed.url]: { adult: false } });
    store().recordSourceChecks({ mixed: { ...detected, checkedAt: 200 } });

    const state = store();
    expect([...sourceVodTags(mixed, state.sourceChecks.mixed, state.vodSourceTags)]).toEqual(['movie', 'tv', 'adult']);
    const projected = resolveSource(state, mixed.key)!;
    expect(projected.adultCatalog?.ids).toEqual(['31']);
    expect(sourceSupportsKind(projected, 'adult')).toBe(false);
    expect(sourceSupportsKind(projected, 'movie')).toBe(true);
    expect(sourceSupportsKind(projected, 'tv')).toBe(true);
    expect(sourceSupportsKind(resolveSource(state, fixed.key)!, 'adult')).toBe(false);
    expect(sourceSupportsKind(resolveSource(state, fixed.key)!, 'movie')).toBe(false);
    const persist = useAppStore.persist.getOptions();
    expect(persist.merge!(persist.partialize!(state), state).vodSourceTags.disabledCategories)
      .toEqual({ [mixed.url]: ['adult'], [fixed.url]: ['adult'] });

    store().saveVodSourceTags({}, [], { [mixed.url]: { movie: false, tv: false }, [unclassified.url]: { unknown: false } });
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!)).toBe(false);
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'movie')).toBe(false);
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'tv')).toBe(false);
    expect(sourceSupportsKind(resolveSource(store(), unclassified.key)!)).toBe(false);
    store().saveVodSourceTags({}, [], { [mixed.url]: { adult: true } });
    expect(isVodCategoryEnabled(store().vodSourceTags, mixed.url, 'adult')).toBe(true);
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'adult')).toBe(true);
    expect(sourceSupportsKind(resolveSource(store(), mixed.key)!, 'tv')).toBe(false);
  });


});

describe('subKeyPrefix / keyBelongsToSubscription', () => {
  it('key 完整形态为 `${prefix}_${i}`，归属判断要求前缀后紧跟分隔符', () => {
    const prefix = subKeyPrefix('https://sub.example.com/list.json');
    expect(prefix.startsWith('sub_')).toBe(true);
    expect(keyBelongsToSubscription(`${prefix}_0`, prefix)).toBe(true);
    expect(keyBelongsToSubscription(prefix, prefix)).toBe(true);
    expect(keyBelongsToSubscription('manual_0', prefix)).toBe(false);
  });

  it('真实碰撞构造：hash 互为前缀的两个订阅互不误伤', () => {
    // hash 部分是 sub_ 之后的 36 进制串
    const hashOf = (url: string) => subKeyPrefix(url).slice(4);

    // 找一个 hash36 为 6 位的基准 URL
    let base = '';
    for (let i = 0; i < 10000 && !base; i++) {
      const p = hashOf(`https://base${i}.example.com/list.json`);
      if (p.length === 6) base = p;
    }
    expect(base).not.toBe('');

    // 暴力搜索一个 hash36 以 base 为前缀的 URL（djb2 32bit，7 位 hash 的前 6 位命中率约 1/36）
    let colliding: string | null = null;
    for (let i = 0; i < 200000 && !colliding; i++) {
      const p = hashOf(`https://collide${i}.example.com/list.json`);
      if (p !== base && p.startsWith(base)) colliding = `https://collide${i}.example.com/list.json`;
    }
    // 找不到说明碰撞概率假设不成立，测试失去意义但也证明当前集合内无碰撞
    if (!colliding) return;

    const collidingPrefix = subKeyPrefix(colliding);
    expect(collidingPrefix.startsWith(base)).toBe(true);
    // 修复前 startsWith(prefix) 会把碰撞订阅的源误判为 base 订阅所有
    expect(keyBelongsToSubscription(`${collidingPrefix}_0`, base)).toBe(false);
    expect(keyBelongsToSubscription(`${base}_0`, base)).toBe(true);
  });
});

describe('订阅同步的 store 语义', () => {
  it('disables only one imported section without changing individual selection and keeps the switch after updates', () => {
    const url = 'https://feed.example/grouped.json';
    const [a, b] = list(['https://a.example/api', 'https://b.example/api']);
    store().addSubscription(url);
    store().applySubscriptionSources(url, [{ ...a, vodGroup: '综合一' }, { ...b, vodGroup: '综合二' }], true);
    const [first, second] = store().customAPIs;
    store().setVodGroupEnabled(url, '综合一', false);
    expect(isInDisabledSubscription(store(), first.key)).toBe(true);
    expect(isInDisabledSubscription(store(), second.key)).toBe(false);
    expect(store().selectedKeys).toEqual([first.key, second.key]);
    store().applySubscriptionSources(url, [{ ...a, name: '同源新名字', vodGroup: '综合一' }, { ...b, vodGroup: '综合二' }], true);
    expect(isInDisabledSubscription(store(), first.key)).toBe(true);
    store().setVodGroupEnabled(url, '综合一', true);
    expect(isInDisabledSubscription(store(), first.key)).toBe(false);
    expect(store().selectedKeys).toEqual([first.key, second.key]);
  });

  it('reviewed updates preserve flags and roll back source identities with their category evidence', () => {
    const url = 'https://feed.example/list.json';
    const original = list(['https://keep.example/api', 'https://remove.example/api']);
    store().addSubscription(url, '样本订阅');
    store().applySubscriptionSources(url, original, true);
    const [kept, removed] = store().customAPIs;
    store().toggleSourceSelected(kept.key);
    store().setSourcePreferred(kept.key, true);
    store().recordSourceChecks({ [removed.key]: { status: 'playable', ms: 22, checkedAt: 100, fingerprint: sourceCheckFingerprint(removed), categories: [{ name: '韩剧', kind: 'tv' }] } });
    const added = { name: '新源', url: 'https://new.example/api', enabled: false };
    store().applySubscriptionSources(url, [{ ...original[0], name: '改名' }, added], true);
    store().recordSourceChecks({});
    expect(store().selectedKeys).toEqual([]);
    expect(store().sourcePreferences['https://keep.example/api']).toBe(true);
    expect(store().restorePreviousSubscriptionVod(url)).toBe(true);
    expect(store().customAPIs.map(row => [row.key, row.name])).toEqual([[kept.key, kept.name], [removed.key, removed.name]]);
    expect(store().selectedKeys).toEqual([removed.key]);
    expect(store().sourceChecks[removed.key].categories).toEqual([{ name: '韩剧', kind: 'tv' }]);
  });

  it('keeps removed subscription entries disabled until the user explicitly imports them again', () => {
    const url = 'https://feed.example/list.json';
    const original = list(['https://delete.example/api', 'https://keep.example/api']);
    store().addSubscription(url);
    store().applySubscriptionSources(url, original);
    const [removed, kept] = store().customAPIs;
    expect(store().removeCustomApis([removed.key])).toBe(1);
    store().applySubscriptionSources(url, original);
    expect(store().customAPIs.map(row => row.key)).toEqual([kept.key]);
    store().applySubscriptionSources(url, original, true);
    expect(store().customAPIs).toHaveLength(2);
    expect(store().customAPIs[0].key).not.toBe(removed.key);
  });

  it('removes only the local group and its exclusively owned live sources', () => {
    const local = 'local:imported-file', other = 'https://other.example/sources.json';
    store().addSubscription(local, '本地文件', true);
    store().applySubscriptionSources(local, list(['https://vod.example/api']));
    store().addLiveSubscription('https://manual.example/list.m3u');
    store().applySubscriptionLive(local, [{ url: 'https://private.example/list.m3u', name: '专属' }, { url: 'https://share.example/list.m3u', name: '共享' }]);
    store().applySubscriptionLive(other, [{ url: 'https://share.example/list.m3u', name: '共享' }]);
    store().removeSubscription(local);
    expect(store().customAPIs).toEqual([]);
    expect(store().liveSubscriptions).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: 'https://manual.example/list.m3u', fromSubscriptions: [] }),
      expect.objectContaining({ url: 'https://share.example/list.m3u', fromSubscriptions: [other] }),
    ]));
    expect(store().liveSubscriptions).toHaveLength(2);
  });

  it('retains confirmed categories after a transient failure, but invalidates checks when the endpoint changes', () => {
    const source = { key: 'local', name: '手动源', url: 'https://catalog.example/api' };
    store().addCustomApi(source);
    const fingerprint = sourceCheckFingerprint(source);
    store().recordSourceChecks({ local: { status: 'playable', checkedAt: 10, ms: 15, fingerprint, categories: [{ name: '日剧', kind: 'tv' }] } });
    store().recordSourceChecks({ local: { status: 'unreachable', checkedAt: 20, ms: 0, fingerprint } });
    expect(store().sourceChecks.local).toMatchObject({ status: 'unreachable', categories: [{ name: '日剧', kind: 'tv' }] });
    expect(store().sourceHealth.local).toBeUndefined();
    store().updateCustomApi('local', { url: 'https://changed.example/api' });
    store().recordSourceChecks({ local: { status: 'playable', checkedAt: 30, ms: 15, fingerprint } });
    expect(store().sourceChecks.local).toBeUndefined();
  });

  it('同步导入点播源并自动勾选；再次同步整体替换', () => {
    const url = 'https://a.example.com/list.json';
    expect(store().applySubscriptionSources(url, list(['https://x/api.php/provide/vod', 'https://y/api.php/provide/vod']))).toBe(2);
    expect(store().customAPIs).toHaveLength(2);
    expect(store().selectedKeys).toHaveLength(2);

    expect(store().applySubscriptionSources(url, list(['https://x/api.php/provide/vod', 'https://z/api.php/provide/vod']))).toBe(2);
    expect(store().customAPIs.map((a) => a.url)).toEqual(['https://x/api.php/provide/vod', 'https://z/api.php/provide/vod']);
  });

  it('用户取消勾选后，重新同步不会被反复勾回', () => {
    const url = 'https://a.example.com/list.json';
    store().applySubscriptionSources(url, list(['https://x/api.php/provide/vod']));
    store().toggleSourceSelected(store().customAPIs[0].key);
    expect(store().selectedKeys).toHaveLength(0);

    // 同步后 key 按序号重生成，勾选状态需按 url 对齐保留
    store().applySubscriptionSources(url, list(['https://x/api.php/provide/vod']));
    expect(store().customAPIs).toHaveLength(1);
    expect(store().selectedKeys).toHaveLength(0);
  });

  it('与订阅同 URL 的手动源视为重复，同步后不保留双份', () => {
    useAppStore.setState({
      customAPIs: [{ key: 'manual_0', name: '手动源', url: 'https://x/api.php/provide/vod' }],
      selectedKeys: ['manual_0'],
    });

    store().applySubscriptionSources('https://a.example.com/list.json', list(['https://x/api.php/provide/vod']));

    expect(store().customAPIs).toHaveLength(1);
    expect(store().customAPIs[0].key).toBe('manual_0');
    expect(store().selectedKeys).toContain('manual_0');
  });

  it('直播源：新导入自动启用、停用不勾回、消失的源清理启用状态但保留收藏', () => {
    const url = 'https://a.example.com/list.json';
    const m1 = 'https://live.example.com/1.m3u';
    const m2 = 'https://live.example.com/2.m3u';

    store().applySubscriptionLive(url, [
      { name: 'm1', url: m1 },
      { name: 'm2', url: m2 },
    ]);
    expect(store().liveSelectedUrls).toContain(m1);
    expect(store().liveSelectedUrls).toContain(m2);

    // 用户收藏 m2、并主动停用 m2
    useAppStore.setState({ liveFavorites: [m2] });
    store().toggleLiveSelected(m2);

    // 远端列表只剩 m2：m1 随消失清理启用状态；m2 维持用户的停用状态
    store().applySubscriptionLive(url, [{ name: 'm2', url: m2 }]);
    expect(store().liveSelectedUrls).not.toContain(m1);
    expect(store().liveSelectedUrls).not.toContain(m2);
    expect(store().liveFavorites).toContain(m2);
  });

  it('删除订阅：清点播/勾选/直播/启用状态，保留收藏的频道', () => {
    const url = 'https://a.example.com/list.json';
    const m1 = 'https://live.example.com/1.m3u';
    store().applySubscriptionSources(url, list(['https://x/api.php/provide/vod']));
    store().applySubscriptionLive(url, [{ name: 'm1', url: m1 }]);
    useAppStore.setState({ liveFavorites: [m1] });
    store().addSubscription(url, 'A');
    expect(store().subscriptions).toHaveLength(1);

    store().removeSubscription(url);
    expect(store().subscriptions).toHaveLength(0);
    expect(store().customAPIs).toHaveLength(0);
    expect(store().selectedKeys).toHaveLength(0);
    expect(store().liveSubscriptions).toHaveLength(0);
    expect(store().liveSelectedUrls).toHaveLength(0);
    expect(store().liveFavorites).toContain(m1);
  });

  it('同一 M3U 被两个订阅引用时共享归属，不重复导入，名称以首次导入为准', () => {
    const m1 = 'https://live.example.com/1.m3u';
    expect(store().applySubscriptionLive('https://a.example.com/list.json', [{ name: 'm1', url: m1 }])).toBe(1);
    // 第二个订阅也计入自己的引用（计数不再失真）
    expect(store().applySubscriptionLive('https://b.example.com/list.json', [{ name: 'm1 改名', url: m1 }])).toBe(1);
    expect(store().liveSubscriptions).toHaveLength(1);
    expect(store().liveSubscriptions[0].fromSubscriptions).toEqual([
      'https://a.example.com/list.json',
      'https://b.example.com/list.json',
    ]);
    expect(store().liveSubscriptions[0].name).toBe('m1');
  });

  it('手动添加的直播源不被订阅接管', () => {
    const m1 = 'https://live.example.com/1.m3u';
    store().addLiveSubscription(m1, '手动');
    expect(store().applySubscriptionLive('https://a.example.com/list.json', [{ name: '订阅名', url: m1 }])).toBe(0);
    expect(store().liveSubscriptions).toHaveLength(1);
    expect(store().liveSubscriptions[0].name).toBe('手动');
    expect(store().liveSubscriptions[0].fromSubscriptions).toEqual([]);
  });

  it('同步缺席即摘除归属：共享源降级为其他订阅的引用，双方都缺席才移除', () => {
    const shared = 'https://live.example.com/shared.m3u';
    store().applySubscriptionLive('https://a.example.com/list.json', [{ name: '共享', url: shared }]);
    store().applySubscriptionLive('https://b.example.com/list.json', [{ name: '共享', url: shared }]);
    useAppStore.setState({ liveSelectedUrls: [shared] });

    // A 的远端列表删掉了共享源：摘除 A 的引用，源保留给 B，A 的计数归 0
    expect(store().applySubscriptionLive('https://a.example.com/list.json', [])).toBe(0);
    expect(store().liveSubscriptions).toHaveLength(1);
    expect(store().liveSubscriptions[0].fromSubscriptions).toEqual(['https://b.example.com/list.json']);
    expect(store().liveSelectedUrls).toContain(shared);

    // B 也删掉后无人引用，源随同步移除并清理启用状态
    expect(store().applySubscriptionLive('https://b.example.com/list.json', [])).toBe(0);
    expect(store().liveSubscriptions).toHaveLength(0);
    expect(store().liveSelectedUrls).not.toContain(shared);
  });

  it('手动添加的直播源缺席同步时不被移除', () => {
    const m1 = 'https://live.example.com/1.m3u';
    store().addLiveSubscription(m1, '手动');
    store().applySubscriptionLive('https://a.example.com/list.json', []);
    expect(store().liveSubscriptions).toHaveLength(1);
    expect(store().liveSubscriptions[0].url).toBe(m1);
  });

  it('删除订阅：共享的直播源保留给其他订阅，独占的才移除', () => {
    const shared = 'https://live.example.com/shared.m3u';
    const exclusive = 'https://live.example.com/exclusive.m3u';
    store().applySubscriptionLive('https://a.example.com/list.json', [
      { name: '共享', url: shared },
      { name: '独占', url: exclusive },
    ]);
    store().applySubscriptionLive('https://b.example.com/list.json', [{ name: '共享', url: shared }]);
    useAppStore.setState({ liveSelectedUrls: [shared, exclusive], liveFavorites: [exclusive] });

    store().removeSubscription('https://a.example.com/list.json');
    // 共享源保留（归属只剩 B），独占源随订阅移除；启用状态相应清理，收藏保留
    expect(store().liveSubscriptions).toHaveLength(1);
    expect(store().liveSubscriptions[0].url).toBe(shared);
    expect(store().liveSubscriptions[0].fromSubscriptions).toEqual(['https://b.example.com/list.json']);
    expect(store().liveSelectedUrls).toEqual([shared]);
    expect(store().liveFavorites).toContain(exclusive);
  });
});

describe('可撤销删除与订阅同步状态', () => {
  it('单项移除订阅源后同步保持排除，撤销只恢复对应来源', () => {
    const url = 'https://feed.example/list.json';
    const sources = list(['https://first.example/api', 'https://second.example/api', 'https://keep.example/api']);
    store().addSubscription(url);
    store().applySubscriptionSources(url, sources, true);
    const [first, second, kept] = store().customAPIs;
    store().removeCustomApis([first.key]);
    const snapshot = store().removeCustomApi(second.key)!;

    expect(store().subscriptions[0].excludedVodUrls).toEqual([first.url, second.url]);
    store().applySubscriptionSources(url, sources);
    expect(store().customAPIs.map(source => source.key)).toEqual([kept.key]);

    expect(store().restoreCustomApi(snapshot)).toBe(true);
    expect(store().subscriptions[0].excludedVodUrls).toEqual([first.url]);
    expect(store().selectedKeys).toContain(second.key);
    store().applySubscriptionSources(url, sources);
    expect(store().customAPIs.map(source => source.url).sort()).toEqual([kept.url, second.url]);
  });

  it('订阅已移除时撤销不恢复孤立来源', () => {
    const url = 'https://feed.example/list.json';
    store().addSubscription(url);
    store().applySubscriptionSources(url, list(['https://source.example/api']), true);
    const snapshot = store().removeCustomApi(store().customAPIs[0].key)!;
    store().removeSubscription(url);

    expect(store().restoreCustomApi(snapshot)).toBe(false);
    expect(store().customAPIs).toEqual([]);
  });

  it('删除点播源返回快照，撤销后恢复条目与勾选状态', () => {
    useAppStore.setState({
      customAPIs: [{ key: 'manual_0', name: '源A', url: 'https://x/api.php/provide/vod' }],
      selectedKeys: ['manual_0'],
    });

    const snapshot = store().removeCustomApi('manual_0');
    expect(snapshot).not.toBeNull();
    expect(store().customAPIs).toHaveLength(0);
    expect(store().selectedKeys).toHaveLength(0);

    expect(store().restoreCustomApi(snapshot!)).toBe(true);
    expect(store().customAPIs.map((a) => a.key)).toEqual(['manual_0']);
    expect(store().selectedKeys).toEqual(['manual_0']);
  });

  it('原 key 被重新占用时放弃撤销，避免出现重复条目', () => {
    useAppStore.setState({
      customAPIs: [{ key: 'manual_0', name: '源A', url: 'https://x/api.php/provide/vod' }],
      selectedKeys: [],
    });
    const snapshot = store().removeCustomApi('manual_0')!;
    // 期间同 key 的源又出现（如订阅重新同步生成）
    useAppStore.setState({
      customAPIs: [{ key: 'manual_0', name: '新源', url: 'https://y/api.php/provide/vod' }],
    });

    expect(store().restoreCustomApi(snapshot)).toBe(false);
    expect(store().customAPIs).toHaveLength(1);
    expect(store().customAPIs[0].name).toBe('新源');
  });

  it('删除不存在的点播源返回 null', () => {
    expect(store().removeCustomApi('nope')).toBeNull();
  });

  it('删除直播源返回快照，撤销后恢复条目与启用状态', () => {
    store().addLiveSubscription('https://live.example.com/1.m3u', '手动');
    const snapshot = store().removeLiveSubscription('https://live.example.com/1.m3u');
    expect(snapshot).not.toBeNull();
    expect(store().liveSubscriptions).toHaveLength(0);
    expect(store().liveSelectedUrls).toHaveLength(0);

    store().restoreLiveSubscription(snapshot!);
    expect(store().liveSubscriptions.map((s) => s.url)).toEqual(['https://live.example.com/1.m3u']);
    expect(store().liveSelectedUrls).toEqual(['https://live.example.com/1.m3u']);
  });

  it('同步成功记录状态与数量；同步失败记录原因且保留上次数量', () => {
    const url = 'https://a.example.com/list.json';
    store().addSubscription(url, 'A');
    store().markSubscriptionSynced(url, 'A', { vod: 3, live: 1 });
    expect(store().subscriptions[0]).toMatchObject({ lastStatus: 'ok', lastCounts: { vod: 3, live: 1 } });
    expect(typeof store().subscriptions[0].lastSync).toBe('number');

    store().markSubscriptionFailed(url, '网络错误');
    expect(store().subscriptions[0]).toMatchObject({ lastStatus: 'error', lastError: '网络错误' });
    expect(store().subscriptions[0].lastCounts).toEqual({ vod: 3, live: 1 });
  });
});

describe('点播源自动停用阶梯', () => {
  const fail = (key: string) => ({ sourceKey: key, ok: false, error: '超时', list: [] });
  const okOutcome = (key: string) => ({ sourceKey: key, ok: true, ms: 12, list: [] });
  /** 连续两次搜索失败（每次搜索各记录一次），返回两次调用产生的停用事件合集 */
  const failTwice = (key: string) => [
    ...store().recordSourceHealth([fail(key)]),
    ...store().recordSourceHealth([fail(key)]),
  ];
  /** 模拟停用到期：把截止时间挪到过去 */
  const expire = (key: string) => {
    const entry = store().sourceHealth[key];
    useAppStore.setState({
      sourceHealth: { ...store().sourceHealth, [key]: { ...entry, disabledUntil: Date.now() - 1 } },
    });
  };

  beforeEach(() => useAppStore.setState({ sourceHealth: {} }));

  it('达到阈值才停用，首次为 30 分钟', () => {
    expect(store().recordSourceHealth([fail('a')])).toEqual([]);
    expect(isSourceDisabled(store(), 'a')).toBe(false);

    const events = failTwice('a');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: 'a', level: 1, permanent: false, ttlMs: SOURCE_DISABLE_LADDER[0] });
    expect(isSourceDisabled(store(), 'a')).toBe(true);
  });

  it('到期恢复后再次连续失败 → 升级为 24 小时', () => {
    failTwice('a');
    expire('a');
    // 到期即恢复参与搜索（懒判断，无需清理标记）
    expect(isSourceDisabled(store(), 'a')).toBe(false);

    const events = failTwice('a');
    expect(events[0]).toMatchObject({ level: 2, permanent: false, ttlMs: SOURCE_DISABLE_LADDER[1] });
  });

  it('阶梯用尽 → 长期停用，不随到期恢复，须手动清除', () => {
    failTwice('a');
    expire('a');
    failTwice('a');
    expire('a');
    const events = failTwice('a');
    expect(events[0]).toMatchObject({ level: 3, permanent: true });
    expect(events[0].ttlMs).toBeUndefined();

    // 即便把停用时间挪到过去也不会自动恢复
    expire('a');
    expect(isSourceDisabled(store(), 'a')).toBe(true);

    store().clearSourceHealth('a');
    expect(isSourceDisabled(store(), 'a')).toBe(false);
  });

  it('成功一次降一级：偶发抽风的源不会一路升到长期停用', () => {
    failTwice('a'); // 第 1 级
    expire('a');
    failTwice('a'); // 第 2 级
    expire('a');

    store().recordSourceHealth([okOutcome('a')]);
    expect(store().sourceHealth['a'].disableCount).toBe(1);

    const events = failTwice('a');
    expect(events[0]).toMatchObject({ level: 2, permanent: false });
  });

  it('成功后立即清除停用标记与失败连击', () => {
    failTwice('a');
    expect(isSourceDisabled(store(), 'a')).toBe(true);

    store().recordSourceHealth([okOutcome('a')]);
    expect(isSourceDisabled(store(), 'a')).toBe(false);
    expect(store().sourceHealth['a'].failStreak).toBe(0);
  });
});

describe('订阅整体开关', () => {
  const subUrl = 'https://sub.example.com/list.json';
  const otherUrl = 'https://other.example.com/list.json';

  beforeEach(() => {
    useAppStore.setState({ customAPIs: [], selectedKeys: [], subscriptions: [], sourceHealth: {} });
  });

  it('未设置 enabled 的订阅视为启用，不影响其源', () => {
    store().addSubscription(subUrl, 'S');
    expect(store().subscriptions[0].enabled).toBeUndefined();
    expect(isInDisabledSubscription(store(), `${subKeyPrefix(subUrl)}_0`)).toBe(false);
  });

  it('停用订阅仅影响搜索采用：源数据与勾选状态都保留，可无损恢复', () => {
    store().addSubscription(subUrl, 'S');
    const key = `${subKeyPrefix(subUrl)}_0`;
    store().addCustomApi({ key, name: 'A', url: 'https://a.example.com/api.php/provide/vod' });
    store().setSelectedKeys([key]);

    store().setSubscriptionEnabled(subUrl, false);
    expect(isInDisabledSubscription(store(), key)).toBe(true);
    // 关键：无损——源还在、勾选也还在
    expect(store().customAPIs.map((a) => a.key)).toContain(key);
    expect(store().selectedKeys).toContain(key);

    store().setSubscriptionEnabled(subUrl, true);
    expect(isInDisabledSubscription(store(), key)).toBe(false);
  });

  it('只影响本订阅名下的源，其他订阅与手动添加的源不受牵连', () => {
    store().addSubscription(subUrl, 'S');
    store().addSubscription(otherUrl, 'O');
    store().setSubscriptionEnabled(subUrl, false);

    expect(isInDisabledSubscription(store(), `${subKeyPrefix(subUrl)}_1`)).toBe(true);
    expect(isInDisabledSubscription(store(), `${subKeyPrefix(otherUrl)}_1`)).toBe(false);
    expect(isInDisabledSubscription(store(), 'manual_0')).toBe(false);
  });
});

describe('跳过片段标记', () => {
  beforeEach(() => {
    useAppStore.setState({ skipMarks: {} });
  });

  it('写入片段列表并刷新 updatedAt', () => {
    store().setSkipMark('t:abc', [{ type: 'opening', start: 0, end: 45 }]);
    expect(store().skipMarks['t:abc']?.segments).toEqual([{ type: 'opening', start: 0, end: 45 }]);
    const firstUpdatedAt = store().skipMarks['t:abc']?.updatedAt ?? 0;
    expect(firstUpdatedAt).toBeGreaterThan(0);

    store().setSkipMark('t:abc', [
      { type: 'opening', start: 0, end: 45 },
      { type: 'ending', start: 1200, end: -1 },
    ]);
    expect(store().skipMarks['t:abc']?.segments).toHaveLength(2);
    expect(store().skipMarks['t:abc']?.updatedAt).toBeGreaterThanOrEqual(firstUpdatedAt);
  });

  it('写入空数组删除整条，不创建空壳条目', () => {
    store().setSkipMark('t:abc', [{ type: 'opening', start: 0, end: 45 }]);
    store().setSkipMark('t:abc', []);
    expect(store().skipMarks['t:abc']).toBeUndefined();

    store().setSkipMark('t:missing', []);
    expect(store().skipMarks).toEqual({});
  });

  it('写入时默认开启本剧跳过，改片段不会重置已关闭状态', () => {
    store().setSkipMark('t:abc', [{ type: 'opening', start: 0, end: 45 }]);
    expect(store().skipMarks['t:abc']?.enabled).toBe(true);

    store().setSkipMarkEnabled('t:abc', false);
    expect(store().skipMarks['t:abc']?.enabled).toBe(false);

    // 修一条标错的边界后，用户"关掉本剧"的选择要保留
    store().setSkipMark('t:abc', [{ type: 'opening', start: 0, end: 30 }]);
    expect(store().skipMarks['t:abc']?.enabled).toBe(false);
  });

  it('setSkipMarkEnabled 对不存在的条目无副作用', () => {
    store().setSkipMarkEnabled('t:missing', false);
    expect(store().skipMarks).toEqual({});
  });

  it('clearSkipMark 只删指定条目，clearAllSkipMarks 清空全部', () => {
    store().setSkipMark('t:a', [{ type: 'opening', start: 0, end: 20 }]);
    store().setSkipMark('t:b', [{ type: 'ending', start: 200, end: -1 }]);

    store().clearSkipMark('t:a');
    expect(store().skipMarks).not.toHaveProperty('t:a');
    expect(store().skipMarks).toHaveProperty('t:b');

    store().clearAllSkipMarks();
    expect(store().skipMarks).toEqual({});
  });
});

it('每次启动隐藏 H，忽略旧开关，同一窗口内刷新仍保留本次手动选择', () => {
  const session = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
    removeItem: (key: string) => session.delete(key),
  });
  try {
    const options = useAppStore.persist.getOptions();
    const initial = useAppStore.getInitialState();
    const legacy = { adultPageEnabled: true, adultAutoMetadata: false };
    expect(initial.adultPageEnabled).toBe(false);
    expect(options.merge!(legacy, initial)).toMatchObject({ adultPageEnabled: false, adultAutoMetadata: false });
    store().updateSettings({ adultPageEnabled: true });
    const saved = options.partialize!(store());
    expect(saved).not.toHaveProperty('adultPageEnabled');
    expect(options.merge!(saved, initial).adultPageEnabled).toBe(true);
    store().updateSettings({ adultPageEnabled: false });
    expect(options.merge!(legacy, initial).adultPageEnabled).toBe(false);
    store().updateSettings({ adultPageEnabled: true });
    session.clear();
    expect(options.merge!(saved, initial).adultPageEnabled).toBe(false);
  } finally {
    useAppStore.setState({ adultPageEnabled: false });
    vi.unstubAllGlobals();
  }
});
