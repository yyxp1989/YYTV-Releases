import { isHgSource, normalizeHgSourceMeta } from './hg-source';
import { hostnameOf, normalizeUrl } from './source-list';
import { isInDisabledSubscription, keyBelongsToSubscription, subKeyPrefix, type useAppStore } from './store';
import { sourceIdentity, withSourcePreference } from './source-policy';
import type { SourceConfig } from './types';
import type { VodCollection } from './vod-collection-format';

export function listVodCollections(sources: SourceConfig[], subscriptions: { url: string; name?: string }[]): VodCollection[] {
  const standalone: VodCollection = { id: 'independent', name: '单源', kind: 'standalone', rows: [] };
  const hgCollections: VodCollection[] = [];
  const owned = subscriptions.map(subscription => ({
    prefix: subKeyPrefix(subscription.url), collection: { id: JSON.stringify([subscription.url]),
      kind: 'collection' as const, name: subscription.name || hostnameOf(subscription.url), rows: [] as SourceConfig[] },
  }));
  for (const source of sources) {
    if (isHgSource(source)) {
      hgCollections.push({ id: `hg:${source.key}`, name: source.hg.name || source.name, kind: 'hg', rows: [source] });
      continue;
    }
    const owner = owned.find(row => keyBelongsToSubscription(source.key, row.prefix));
    (owner?.collection.rows ?? standalone.rows).push(source);
  }
  return [standalone, ...hgCollections, ...owned.map(row => row.collection)].filter(collection => collection.rows.length);
}

export function enabledVodCollections(state: Pick<ReturnType<typeof useAppStore.getState>,
  'envSources' | 'customAPIs' | 'selectedKeys' | 'subscriptions' | 'sourcePreferences'>): VodCollection[] {
  const enabled = new Set(state.selectedKeys);
  const seen = new Set<string>();
  const rows = [...state.envSources, ...state.customAPIs].filter(source => {
    if (!enabled.has(source.key) || isInDisabledSubscription(state, source.key)) return false;
    const url = normalizeUrl(source.url, true);
    if (!url || source.hg && !normalizeHgSourceMeta(source.hg)) return false;
    const identity = sourceIdentity(url);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).map(source => withSourcePreference(source, state.sourcePreferences));
  return listVodCollections(rows, state.subscriptions);
}
