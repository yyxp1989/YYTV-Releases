import { libraryDB } from './books/storage';
import { flushPendingPersistStrict } from './persist-storage';
import { useAppStore } from './store';

function clearedSourceSettings(names: string[]) {
  return {
    customAPIs: [],
    envSources: [],
    selectedKeys: [],
    subscriptions: [],
    sourcePreferences: {},
    sourceChecks: {},
    sourceHealth: {},
    qualityMap: {},
    vodSourceTags: { names, assignments: {} },
    liveEnvSources: [],
    liveSubscriptions: [],
    liveSelectedUrls: [],
    sourcePresetsSuppressed: true,
    legacySourceRecoveryUnavailable: false,
  };
}

export async function clearAllSources() {
  flushPendingPersistStrict();
  let rollback: (() => void) | undefined;
  try {
    await libraryDB.transaction('rw', [libraryDB.sources, libraryDB.sourceGroups, libraryDB.sourceHealth], async () => {
      await libraryDB.sources.clear();
      await libraryDB.sourceGroups.clear();
      await libraryDB.sourceHealth.clear();

      // A settings write failure must abort the library transaction as well.
      const state = useAppStore.getState();
      const patch = clearedSourceSettings(state.vodSourceTags.names);
      const previous = Object.fromEntries((Object.keys(patch) as (keyof typeof patch)[]).map(key => [key, state[key]]));
      rollback = () => { useAppStore.setState(previous); flushPendingPersistStrict(); };
      useAppStore.setState(patch);
      flushPendingPersistStrict();
    });
  } catch (error) {
    try { rollback?.(); }
    catch { throw new Error('无法保存数据源配置，请检查存储后重试'); }
    throw error;
  }
}
