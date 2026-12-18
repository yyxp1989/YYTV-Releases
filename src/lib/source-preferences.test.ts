import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./db', () => ({ clearLiveProbeResultsDb: vi.fn(), loadLiveProbeResults: vi.fn(async () => ({})), saveLiveProbeResults: vi.fn() }));
import { resolveSource, useAppStore } from './store';
import { getEnvSources } from './env-sources';
import { parseSourceListPayload } from './source-list';
import { sourcePreferenceKey, withSourcePreference } from './source-policy';
import { readConfigBackup } from './config-backup';
import { PERSIST_KEY } from './persist-storage';

beforeEach(() => useAppStore.setState({ envSources: [], customAPIs: [], sourcePreferences: {}, envKeysSeen: [], selectedKeys: [], subscriptions: [] }));
describe('user source preferences', () => {
  it('starts empty and an empty preset refresh preserves all user sources, selections and subscriptions', () => {
    useAppStore.getState().setEnvSources([]);
    expect(useAppStore.getState().customAPIs).toEqual([]);
    expect(useAppStore.getState().selectedKeys).toEqual([]);
    useAppStore.getState().addCustomApi({ key: 'manual', name: '用户源', url: 'https://manual.example/api' });
    useAppStore.getState().addSubscription('https://subscription.example/list.json', '用户订阅');
    useAppStore.getState().applySubscriptionSources('https://subscription.example/list.json', [{ name: '订阅源', url: 'https://sub.example/api' }]);
    useAppStore.getState().setSourcePreferred('manual', true);
    const { customAPIs, selectedKeys, subscriptions, sourcePreferences } = useAppStore.getState();
    useAppStore.getState().setEnvSources([]);
    expect(useAppStore.getState()).toMatchObject({ envSources: [], customAPIs, selectedKeys, subscriptions, sourcePreferences });
    const persisted = useAppStore.persist.getOptions().partialize!(useAppStore.getState());
    expect(persisted).toMatchObject({ customAPIs, selectedKeys, subscriptions, sourcePreferences });
    expect(persisted).not.toHaveProperty('envSources');
  });
  it('overrides a default true with false after status refresh without changing enabled sources', () => {
    const source = { key: 'env_0', name: '源', url: 'https://EXAMPLE.com:443/api/', preferred: true };
    useAppStore.getState().setEnvSources([source]);
    useAppStore.getState().toggleSourceSelected(source.key);
    useAppStore.getState().setSourcePreferred(source.key, false);
    useAppStore.getState().setEnvSources([{ ...source, name: '新名字', url: 'https://example.com/api' }]);
    expect(resolveSource(useAppStore.getState(), source.key)?.preferred).toBe(false);
    expect(useAppStore.getState().selectedKeys).toEqual([]);
    useAppStore.getState().setSourcePreferred(source.key, true);
    expect(useAppStore.getState().selectedKeys).toEqual([]);
    expect(resolveSource(useAppStore.getState(), 'unknown', { url: source.url })?.preferred).toBe(true);
  });
  it('retains per-address overrides when a subscription renames and reorders entries while preserving a manual duplicate', () => {
    const sub = 'https://subscription.example/list.json', a = { name: '甲', url: 'https://a.example/api' }, b = { name: '乙', url: 'https://b.example/api' };
    useAppStore.getState().addCustomApi({ ...a, key: 'manual' });
    useAppStore.getState().setSourcePreferred('manual', true);
    useAppStore.getState().applySubscriptionSources(sub, [a, b]);
    const second = useAppStore.getState().customAPIs.find(source => source.url === b.url)!;
    useAppStore.getState().setSourcePreferred(second.key, false);
    useAppStore.getState().applySubscriptionSources(sub, [{ ...b, name: '乙改名', preferred: true }, { ...a, preferred: false }]);
    const sources = useAppStore.getState().customAPIs.map(source => resolveSource(useAppStore.getState(), source.key)!);
    expect(sources.map(source => [source.url, source.preferred]).sort()).toEqual([[a.url, true], [b.url, false]]);
    expect(sources.find(source => source.url === a.url)?.key).toBe('manual');
  });
  it('keeps a manual source preference on URL edits and remove/undo', () => {
    useAppStore.getState().addCustomApi({ key: 'manual', name: '源', url: 'https://before.example/api' });
    useAppStore.getState().setSourcePreferred('manual', true);
    const updated = useAppStore.getState().updateCustomApi('manual', { url: 'https://after.example/api' })!;
    expect(updated.key).not.toBe('manual');
    const snapshot = useAppStore.getState().removeCustomApi(updated.key)!;
    useAppStore.getState().restoreCustomApi(snapshot);
    expect(resolveSource(useAppStore.getState(), updated.key)?.preferred).toBe(true);
  });
  it('serializes the preference map with settings and keeps explicit false through config parsing', () => {
    const preferences = { [sourcePreferenceKey('https://api.xifanacg.com/')]: false, 'https://other.example/api': true };
    useAppStore.setState({ sourcePreferences: preferences });
    const state = useAppStore.persist.getOptions().partialize!(useAppStore.getState());
    const backup = readConfigBackup(JSON.stringify({ name: 'YYTV-Settings', cfgVer: '3.0.0', data: { [PERSIST_KEY]: JSON.stringify({ state, version: 7 }) } }));
    expect(JSON.parse(backup.settings!).state.sourcePreferences).toEqual(preferences);
    expect(withSourcePreference({ key: 'old', name: '旧配置', url: 'https://other.example/api' }).preferred).toBeUndefined();
  });
  it('reads preference metadata only as a boolean from defaults and subscriptions', () => {
    const sources = [{ name: '甲', url: 'https://a.example', preferred: true }, { name: '乙', url: 'https://b.example', preferred: false }, { name: '丙', url: 'https://c.example', preferred: 'true' }];
    const previous = process.env.DEFAULT_SOURCES;
    try {
      process.env.DEFAULT_SOURCES = JSON.stringify(sources);
      expect(getEnvSources().map(source => source.preferred)).toEqual([true, false, undefined]);
      expect(parseSourceListPayload(sources).sources.map(source => source.preferred)).toEqual([true, false, undefined]);
    } finally { if (previous === undefined) delete process.env.DEFAULT_SOURCES; else process.env.DEFAULT_SOURCES = previous; }
  });
});

it('subscription import preserves manual opt-outs and stable owned keys across reorder; disabled new sources stay disabled', () => {
  const store = () => useAppStore.getState(), url = 'https://feed.example/list.json';
  store().addCustomApi({ key: 'manual', name: '手动源', url: 'https://manual.example/api' });
  store().toggleSourceSelected('manual');
  store().applySubscriptionSources(url, [{ name: '同地址', url: 'https://MANUAL.example:443/api/' }, { name: 'A', url: 'https://a.example/api' }, { name: 'B', url: 'https://b.example/api', enabled: false }]);
  const a = store().customAPIs.find(source => source.name === 'A')!, b = store().customAPIs.find(source => source.name === 'B')!;
  expect(store().selectedKeys).toEqual([a.key]);
  store().applySubscriptionSources(url, [{ name: 'B改名', url: b.url }, { name: 'A改名', url: a.url }]);
  expect(store().customAPIs.find(source => source.url === a.url)?.key).toBe(a.key);
  expect(store().customAPIs.find(source => source.url === b.url)?.key).toBe(b.key);
  expect(store().selectedKeys).toEqual([a.key]);
  expect(store().customAPIs.find(source => source.key === 'manual')?.name).toBe('手动源');
});
