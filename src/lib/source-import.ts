import type { SourceConfig, SourceListPayload } from './types';
import type { LiveSubscription } from './store';
import { newImportedSourceKey, sourceIdentity } from './source-policy';

export const SOURCE_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
interface ImportState {
  customAPIs: SourceConfig[]; envSources: SourceConfig[]; selectedKeys: string[]; yellowFilter: boolean; adultPageEnabled?: boolean;
  liveSubscriptions: LiveSubscription[]; liveEnvSources: { url: string }[]; liveSelectedUrls: string[];
}
const liveIdentity = (url: string) => { try { return new URL(url).href; } catch { return url; } };
/** Additive import: source identities, opt-outs and all non-source user data remain untouched. */
export function planSourceImport(state: ImportState, payload: SourceListPayload) {
  const customAPIs = [...state.customAPIs], selectedKeys = [...state.selectedKeys];
  const liveSubscriptions = [...state.liveSubscriptions], liveSelectedUrls = [...state.liveSelectedUrls];
  const vodUrls = new Set([...state.customAPIs, ...state.envSources].map(source => sourceIdentity(source.url)));
  const liveUrls = new Set([...state.liveSubscriptions, ...state.liveEnvSources].map(source => liveIdentity(source.url)));
  const keys = new Set([...state.customAPIs, ...state.envSources].map(source => source.key));
  let vodCount = 0, liveCount = 0, duplicates = 0;
  for (const source of payload.sources) {
    const identity = sourceIdentity(source.url);
    if (vodUrls.has(identity)) { duplicates++; continue; }
    let key: string;
    do { key = newImportedSourceKey(); } while (keys.has(key));
    keys.add(key); vodUrls.add(identity);
    const { enabled, ...config } = source;
    customAPIs.push({ ...config, key }); vodCount++;
    if (enabled !== false && !(source.isAdult && state.yellowFilter && !state.adultPageEnabled)) selectedKeys.push(key);
  }
  for (const source of payload.liveSources) {
    const identity = liveIdentity(source.url);
    if (liveUrls.has(identity)) { duplicates++; continue; }
    liveUrls.add(identity); liveCount++;
    liveSubscriptions.push({ ...source, fromSubscriptions: [] }); liveSelectedUrls.push(source.url);
  }
  return { patch: { customAPIs, selectedKeys, liveSubscriptions, liveSelectedUrls }, vodCount, liveCount, duplicates };
}
