import type { SourceConfig, SourceListPayload } from './types';
import type { LiveSubscription } from './store';
import { liveSourceIdentity } from './source-list';
import { newImportedSourceKey, sourceIdentity } from './source-policy';

export const SOURCE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
interface ImportState {
  customAPIs: SourceConfig[]; envSources: SourceConfig[]; selectedKeys: string[];
  liveSubscriptions: LiveSubscription[]; liveEnvSources: { url: string }[]; liveSelectedUrls: string[];
}
type LiveImportState = Pick<ImportState, 'liveSubscriptions' | 'liveEnvSources' | 'liveSelectedUrls'>;

export function planLiveSourceImport(state: LiveImportState, sources: SourceListPayload['liveSources']) {
  const liveSubscriptions = [...state.liveSubscriptions], liveSelectedUrls = [...state.liveSelectedUrls];
  const liveUrls = new Set([...state.liveSubscriptions, ...state.liveEnvSources].map(source => liveSourceIdentity(source.url)));
  let liveCount = 0, duplicates = 0;
  for (const source of sources) {
    const identity = liveSourceIdentity(source.url);
    if (liveUrls.has(identity)) { duplicates++; continue; }
    liveUrls.add(identity); liveCount++;
    const { enabled, ...config } = source;
    liveSubscriptions.push({ ...config, fromSubscriptions: [] });
    if (enabled !== false) liveSelectedUrls.push(source.url);
  }
  return { patch: { liveSubscriptions, liveSelectedUrls }, liveCount, duplicates };
}

/** Additive import: source identities, opt-outs and all non-source user data remain untouched. */
export function planSourceImport(state: ImportState, payload: SourceListPayload) {
  const customAPIs = [...state.customAPIs], selectedKeys = [...state.selectedKeys];
  const vodUrls = new Set([...state.customAPIs, ...state.envSources].map(source => sourceIdentity(source.url)));
  const keys = new Set([...state.customAPIs, ...state.envSources].map(source => source.key));
  const live = planLiveSourceImport(state, payload.liveSources);
  let vodCount = 0, duplicates = live.duplicates;
  for (const source of payload.sources) {
    const identity = sourceIdentity(source.url);
    if (vodUrls.has(identity)) { duplicates++; continue; }
    let key: string;
    do { key = newImportedSourceKey(); } while (keys.has(key));
    keys.add(key); vodUrls.add(identity);
    const { enabled, ...config } = source;
    customAPIs.push({ ...config, key }); vodCount++;
    if (enabled !== false) selectedKeys.push(key);
  }
  return { patch: { customAPIs, selectedKeys, ...live.patch }, vodCount, liveCount: live.liveCount, duplicates };
}
