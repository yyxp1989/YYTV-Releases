import type { AdultMediaSection } from './adult-catalog';
import { readAdultCoverSignature, type AdultCoverCandidate, type CoverSignature } from './adult-cover-match';
import { openNativeCoverIndex } from './adult-cover-native';
import { indexedAdultSourcePages } from './adult-cover-source-index';
import type { BoundAdultMetadata } from './adult-library';
import { resolveMovieNumber } from './adult-movie-number';
import { eligibleAdultPlaybackItems } from './adult-playback-lookup';
import { agreesWithAdultMovieNumber } from './adult-playback-title-match';
import type { CoverTask } from './adult-cover-task';
import type { SearchResultItem, SourceConfig } from './types';

export async function prepareBatchCoverSearch(section: AdultMediaSection, sources: SourceConfig[], signal: AbortSignal, task: CoverTask) {
  const index = openNativeCoverIndex(task);
  if (!index) return;
  const sourceComplete = new Set<string>();
  const rows: SearchResultItem[] = [];
  const missing: SearchResultItem[] = [];
  const key = (item: SearchResultItem) => JSON.stringify([item.sourceKey, item.vodId, item.pic, item.cmsMetadata?.alternateCover]);
  // Keep the first appearance, as the paged cover scan does when a source repeats an item.
  const seen = new Set<string>();
  let chunk: CoverSignature[][] = [];
  try {
    for await (const { source, entries: page, hasMore } of indexedAdultSourcePages(section, sources, signal, true)) {
      task.progress();
      if (!hasMore) sourceComplete.add(source.key);
      const available = new Map(page.map(entry => [key(entry.item), entry.signatures]));
      for (const item of eligibleAdultPlaybackItems(page.map(row => row.item), sources, section)) {
        const id = key(item);
        if (seen.has(id) || !item.pic && !item.cmsMetadata?.alternateCover) continue;
        seen.add(id);
        const signatures = available.get(id) ?? [];
        if (!signatures.length) missing.push(item);
        rows.push(item);
        chunk.push(signatures);
      }
      if (chunk.length >= 96) {
        await index.append(chunk, signal);
        chunk = [];
      }
    }
    await index.append(chunk, signal);
  } catch (error) {
    if (!signal.aborted) await index.close();
    throw error;
  }
  const more = sourceComplete.size < sources.length;
  return {
    async search(anchor: BoundAdultMetadata, cover: string, signal: AbortSignal) {
      const reference = await readAdultCoverSignature(section, cover, signal);
      if (!reference) return { candidates: [], failed: 0, more: false, noReference: true };
      const number = section === 'movie' ? resolveMovieNumber(anchor.match.number, anchor.match.title) : undefined;
      const hits = await index.match(reference, signal);
      const allowed = new Set(eligibleAdultPlaybackItems(hits.map(([position]) => rows[position]), sources, section)
        .map(item => JSON.stringify([item.sourceKey, item.vodId])));
      const candidates = new Map<string, AdultCoverCandidate>();
      for (const [position, distance] of hits) {
        const item = rows[position];
        const id = JSON.stringify([item.sourceKey, item.vodId]);
        if (allowed.has(id) && agreesWithAdultMovieNumber(item, number)) {
          const previous = candidates.get(id);
          if (!previous || distance < previous.distance!) candidates.set(id, { item, similar: true, distance });
        }
      }
      return { candidates: [...candidates.values()].sort((a, b) => a.distance! - b.distance!).slice(0, 16),
        failed: missing.filter(row => agreesWithAdultMovieNumber(row, number)).length, more, noReference: false };
    },
    close: index.close,
  };
}
