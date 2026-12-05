import type { SourceConfig } from './types';
import { sourcePreferenceKey } from './source-policy';
import { useAppStore } from './store';
import { flushPendingPersistStrict } from './persist-storage';

interface MigrationState {
  customAPIs: SourceConfig[]; envKeysSeen: string[]; selectedKeys: string[];
  legacySourceKeysMigrated: string[];
  sourcePresetsSuppressed?: boolean;
}
export function pendingLegacySourceKeys(state: MigrationState): string[] {
  if (state.sourcePresetsSuppressed) return [];
  const handled = new Set(state.legacySourceKeysMigrated || []);
  return [...new Set([...state.envKeysSeen, ...state.selectedKeys])].filter(key => /^env_\d{1,3}$/.test(key) && !handled.has(key)).slice(0, 100);
}
/** Retain old identities so history and per-episode positions still resolve to the same source. */
export function planLegacySourceMigration(state: MigrationState, sources: SourceConfig[]) {
  const pending = new Set(pendingLegacySourceKeys(state)), customAPIs = [...state.customAPIs];
  const handled = new Set(state.legacySourceKeysMigrated || []);
  for (const source of sources) {
    if (!pending.has(source.key)) continue;
    const existingKey = customAPIs.find(row => row.key === source.key);
    const identity = sourcePreferenceKey(source.url);
    if (existingKey && sourcePreferenceKey(existingKey.url) !== identity) continue;
    if (!customAPIs.some(row => sourcePreferenceKey(row.url) === identity)) customAPIs.push({ ...source });
    handled.add(source.key);
  }
  // Only these two source fields change. Selections, opt-outs, priority and viewing data remain intact.
  return { customAPIs, legacySourceKeysMigrated: [...handled] };
}

let recovering: Promise<void> | undefined;
export function recoverLegacyPresetSources(): Promise<void> {
  if (recovering) return recovering;
  if (typeof window === 'undefined' || !window.libreTVDesktop?.legacySources) return Promise.resolve();
  const keys = pendingLegacySourceKeys(useAppStore.getState());
  if (!keys.length) return Promise.resolve();
  recovering = (async () => {
    try {
      const result = await window.libreTVDesktop!.legacySources(keys);
      const before = useAppStore.getState();
      if (before.sourcePresetsSuppressed) return;
      const patch = planLegacySourceMigration(before, result.sources);
      useAppStore.setState(patch);
      try { flushPendingPersistStrict(); }
      catch (error) {
        // Do not keep a completed marker in memory if its source definitions never reached disk.
        useAppStore.setState({ customAPIs: before.customAPIs, legacySourceKeysMigrated: before.legacySourceKeysMigrated });
        throw error;
      }
      useAppStore.setState({ legacySourceRecoveryUnavailable: pendingLegacySourceKeys(useAppStore.getState()).length > 0 });
    } catch (error) {
      if (!useAppStore.getState().sourcePresetsSuppressed) useAppStore.setState({ legacySourceRecoveryUnavailable: true });
      throw error;
    }
  })().finally(() => { recovering = undefined; });
  return recovering;
}
