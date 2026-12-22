import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pendingLegacySourceKeys, planLegacySourceMigration, recoverLegacyPresetSources } from './legacy-source-migration';
import { useAppStore } from './store';
import { flushPendingPersistStrict, PERSIST_KEY } from './persist-storage';
const old = [{ key: 'env_0', name: '原影视源', url: 'https://film.example/api', preferred: true }, { key: 'env_1', name: '原动漫源', url: 'https://anime.example/api', scope: 'anime' as const, preferred: true }];
const state = () => ({ customAPIs: [], envKeysSeen: ['env_0', 'env_1'], selectedKeys: ['env_1'], legacySourceKeysMigrated: [], sourcePreferences: { 'https://film.example/api': false }, history: [{ sourceKey: 'env_1', position: 123 }] });
let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) });
  useAppStore.setState(useAppStore.getInitialState(), true);
});
afterEach(() => { flushPendingPersistStrict(); vi.unstubAllGlobals(); });
it('does not treat a fresh profile or ordinary custom source IDs as an upgrade', () => {
  expect(pendingLegacySourceKeys({ ...state(), envKeysSeen: [], selectedKeys: ['custom_a'] })).toEqual([]);
});
it('recovers old stable IDs without touching enable opt-outs, priority overrides or viewing data', () => {
  const before = state(), snapshot = JSON.stringify(before), patch = planLegacySourceMigration(before, old);
  expect(patch.customAPIs).toEqual(old); expect(patch.legacySourceKeysMigrated).toEqual(['env_0', 'env_1']);
  expect(patch).not.toHaveProperty('selectedKeys'); expect(patch).not.toHaveProperty('sourcePreferences'); expect(patch).not.toHaveProperty('history');
  expect(JSON.stringify(before)).toBe(snapshot);
});
it('deduplicates previously imported URLs without replacing manual choices', () => {
  const before = { ...state(), customAPIs: [{ ...old[0], key: 'manual', name: '我的名称', preferred: false }] };
  const patch = planLegacySourceMigration(before, old);
  expect(patch.customAPIs).toHaveLength(2); expect(patch.customAPIs[0]).toEqual(before.customAPIs[0]);
});
it('does not resurrect deliberately deleted migrated sources or overwrite occupied identities', () => {
  expect(planLegacySourceMigration({ ...state(), legacySourceKeysMigrated: ['env_0', 'env_1'] }, old).customAPIs).toEqual([]);
  const patch = planLegacySourceMigration({ ...state(), customAPIs: [{ ...old[0], url: 'https://other.example/api' }] }, old);
  expect(patch.customAPIs[0].url).toBe('https://other.example/api'); expect(patch.legacySourceKeysMigrated).not.toContain('env_0');
});
it('coalesces native recovery and persists sources before acknowledging success, and then leaves deletions alone', async () => {
  const legacySources = vi.fn(async () => ({ sources: old }));
  vi.stubGlobal('window', { libreTVDesktop: { legacySources } }); useAppStore.setState(state());
  await Promise.all([recoverLegacyPresetSources(), recoverLegacyPresetSources()]);
  expect(legacySources).toHaveBeenCalledTimes(1); expect(legacySources).toHaveBeenCalledWith(['env_0', 'env_1']);
  const saved = JSON.parse(values.get(PERSIST_KEY)!); expect(saved.state.customAPIs).toEqual(old); expect(saved.state.selectedKeys).toEqual(['env_1']);
  useAppStore.getState().removeCustomApi('env_0'); await recoverLegacyPresetSources(); expect(legacySources).toHaveBeenCalledTimes(1);
  expect(useAppStore.getState().customAPIs.map(s => s.key)).toEqual(['env_1']);
});
it('reports a missing local source file without populating defaults or clearing existing user sources', async () => {
  vi.stubGlobal('window', { libreTVDesktop: { legacySources: async () => ({ sources: [] }) } });
  const customAPIs = [{ ...old[0], key: 'manual' }]; useAppStore.setState({ ...state(), customAPIs });
  await recoverLegacyPresetSources(); expect(useAppStore.getState().legacySourceRecoveryUnavailable).toBe(true);
  expect(useAppStore.getState().customAPIs).toEqual(customAPIs);
});
it('does not acknowledge or mark a migration complete when storage fails, and can retry successfully', async () => {
  vi.stubGlobal('window', { libreTVDesktop: { legacySources: async () => ({ sources: old }) } });
  useAppStore.setState(state());
  vi.stubGlobal('localStorage', { setItem: () => { throw new Error('quota'); } });
  await expect(recoverLegacyPresetSources()).rejects.toThrow('quota');
  expect(useAppStore.getState().legacySourceKeysMigrated).toEqual([]);
  expect(useAppStore.getState().customAPIs).toEqual([]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) });
  await recoverLegacyPresetSources();
  expect(JSON.parse(values.get(PERSIST_KEY)!).state.customAPIs).toEqual(old);
});
