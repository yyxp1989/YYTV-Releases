import { hostnameOf, liveSourceIdentity, MAX_PORTABLE_LIVE_SOURCES, normalizeUrl, writeLiveSourceList } from './source-list';
import { SOURCE_IMPORT_MAX_BYTES } from './source-import';
import { allLiveSources, type useAppStore } from './store';
import type { SourceListPayload } from './types';

export function enabledLiveSourceRows(state: Pick<ReturnType<typeof useAppStore.getState>, 'liveEnvSources' | 'liveSubscriptions' | 'liveSelectedUrls'>) {
  const enabled = new Set(state.liveSelectedUrls);
  const rows = new Map<string, SourceListPayload['liveSources'][number]>();
  for (const source of allLiveSources(state)) {
    const url = normalizeUrl(source.url, false);
    if (!url || !enabled.has(source.url)) continue;
    const identity = liveSourceIdentity(url);
    if (!rows.has(identity)) rows.set(identity, { name: source.name || hostnameOf(url), url, epg: normalizeUrl(source.epg, false) });
  }
  return [...rows.values()];
}

export function liveSourcesFile(rows: SourceListPayload['liveSources']): Blob {
  if (!rows.length || rows.length > MAX_PORTABLE_LIVE_SOURCES) throw new Error('一次可导出 1～1000 个直播源');
  const file = new Blob([JSON.stringify(writeLiveSourceList(rows), null, 2)], { type: 'application/json' });
  if (file.size > SOURCE_IMPORT_MAX_BYTES) throw new Error('直播源 JSON 超过 2 MB，请分批导出');
  return file;
}
