import { isHgSource } from './hg-source';
import { hostnameOf } from './source-list';
import { keyBelongsToSubscription, subKeyPrefix } from './store';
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
