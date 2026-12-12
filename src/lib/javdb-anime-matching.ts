import type { QueryClient } from '@tanstack/react-query';
import { adultItemId, adultItemSource, adultLibrary, indexedAnimeRankReference, saveIndexedAnimePlayback } from './adult-library';
import { cachedAdultCatalogItems, fetchAdultAnimeRankPage } from './adult-catalog-queries';
import { coverDistance, readAdultCoverSignature, type AdultCoverCandidate, type CoverSignature } from './adult-cover-match';
import { prepareCoverIndex } from './adult-cover-native';
import { waitForCoverWork, type CoverTask } from './adult-cover-task';
import { indexedAdultSourcePages } from './adult-cover-source-index';
import { splitAdultAnimeTitle } from './adult-anime-episode';
import { eligibleAdultPlaybackItems } from './adult-playback-lookup';
import { adultAnimeTitles } from './adult-playback-title-match';
import { confirmedAdultAnimeEpisodes, manualAdultPlaybackIndex } from './adult-manual-playback';
import { itemMovieNumber } from './adult-movie-number';
import { JAVDB_ANIME_FIRST_YEAR, javDbAnimePageIsOlder, nextJavDbAnimeRankPage,
  type ProfessionalRankBoard, type ProfessionalRankEntry } from './adult-professional-rankings';
import { api } from './client-api';
import type { SearchResultItem, SourceConfig } from './types';

type SourceEntry = { item: SearchResultItem; signatures: CoverSignature[] };
export type AnimeIndexOutcome = { checked: number; total: number; sourceCount: number; noCover: number };
export type IndexedAnimeMatch = { entry: ProfessionalRankEntry; candidates: AdultCoverCandidate[]; matched: boolean };

function releaseDate(item: SearchResultItem) {
  const date = item.cmsMetadata?.releaseDate;
  return date && date !== item.cmsMetadata?.updatedDate && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
}

export function prepareAnimeIndexMatcher(rows: SourceEntry[]) {
  const sources = rows.map((row, index) => ({ ...row, index, number: itemMovieNumber(row.item),
    episode: splitAdultAnimeTitle(row.item.name).episode, date: releaseDate(row.item),
    titles: adultAnimeTitles(row.item.name, row.item.cmsMetadata?.alternateTitle) }));
  const byIdentity = new Map<string, Set<typeof sources[number]>>();
  for (const row of sources) {
    for (const key of [...row.titles, ...(row.number ? ['number:' + row.number] : [])]) {
      const group = byIdentity.get(key) ?? new Set();
      group.add(row);
      byIdentity.set(key, group);
    }
  }
  return (entry: ProfessionalRankEntry, reference?: CoverSignature, hits?: ReadonlyMap<number, number>) => {
    const titles = adultAnimeTitles(entry.title);
    const episode = splitAdultAnimeTitle(entry.title).episode;
    const identityMatches = [...titles, ...(entry.number ? ['number:' + entry.number] : [])]
      .flatMap(key => [...byIdentity.get(key) ?? []]);
    const comparable = hits
      ? [...new Set([...identityMatches, ...Array.from(hits.keys(), index => sources[index])])].sort((a, b) => a.index - b.index)
      : reference ? sources : new Set(identityMatches);
    const candidates: { candidate: AdultCoverCandidate; confirmed: boolean; score: number }[] = [];
    for (const row of comparable) {
      if (entry.number && row.number && row.number !== entry.number ||
          episode !== undefined && row.episode !== undefined && row.episode !== episode) continue;
      const exact = !!entry.number && row.number === entry.number;
      const name = row.titles.some(title => titles.includes(title));
      const dated = name && !!entry.date && row.date === entry.date;
      let distance = hits?.get(row.index) ?? Infinity;
      if (reference && !hits) for (const signature of row.signatures) {
        distance = Math.min(distance, coverDistance(reference, signature));
      }
      if (!exact && !name && distance > 8) continue;
      const candidate: AdultCoverCandidate = { item: row.item, ...(distance <= 8 && { similar: true, distance }) };
      candidates.push({ candidate, confirmed: exact || dated, score: exact ? 30 : dated ? 24 : distance <= 8 ? 16 - distance + (name ? 4 : 0) : 1 });
    }
    candidates.sort((a, b) => b.score - a.score);
    return { confirmed: candidates.filter(row => row.confirmed).slice(0, 3).map(row => row.candidate),
      candidates: candidates.slice(0, 16).map(row => row.candidate) };
  };
}

async function readSourceEntries(client: QueryClient, sources: SourceConfig[], signal: AbortSignal, task: CoverTask) {
  const rows = new Map<string, SourceEntry>();
  for await (const { entries } of indexedAdultSourcePages('anime', sources, signal, true)) {
    task.progress();
    const signatures = new Map(entries.map(row => [adultItemId('anime', row.item), row.signatures]));
    for (const item of eligibleAdultPlaybackItems(entries.map(row => row.item), sources, 'anime')) {
      const id = adultItemId('anime', item);
      rows.set(id, { item, signatures: signatures.get(id) ?? [] });
    }
  }
  const browse = eligibleAdultPlaybackItems(cachedAdultCatalogItems(client, sources, 'anime'), sources, 'anime');
  for (const item of browse) {
    const id = adultItemId('anime', item);
    if (rows.get(id)?.signatures.length) continue;
    signal.throwIfAborted();
    const signature = await readAdultCoverSignature('anime', item.pic || item.cmsMetadata?.alternateCover, signal, false, true);
    rows.set(id, { item, signatures: signature ? [signature] : [] });
    task.progress();
  }
  return [...rows.values()];
}

export async function matchJavDbAnimeIndex(client: QueryClient, chain: 'web' | 'app', sources: SourceConfig[],
  signal: AbortSignal, task: CoverTask, onProgress: (progress: AnimeIndexOutcome) => void,
  onMatch: (result: IndexedAnimeMatch) => void) {
  const rows = await readSourceEntries(client, sources, signal, task);
  const progress: AnimeIndexOutcome = { checked: 0, total: 0, sourceCount: rows.length, noCover: 0 };
  onProgress({ ...progress });
  if (!rows.length) return;
  const matchSource = prepareAnimeIndexMatcher(rows);
  const sourceChecks = new Map<string, ReturnType<typeof api.detail>>();
  const seen = new Set<string>();
  const pages: ProfessionalRankBoard[] = [];
  let page: number | undefined = 1;
  const visualIndex = await prepareCoverIndex(rows.map(row => row.signatures), signal, task);
  try {
    while (page !== undefined) {
      signal.throwIfAborted();
      const board = await waitForCoverWork(fetchAdultAnimeRankPage(client, chain, page), signal);
      task.progress();
      signal.throwIfAborted();
      if (chain === 'app' && javDbAnimePageIsOlder(board, String(JAVDB_ANIME_FIRST_YEAR))) break;
      pages.push(board);
      const entries = board.entries.filter(entry => !seen.has(entry.id));
      entries.forEach(entry => seen.add(entry.id));
      progress.total += entries.length;
      onProgress({ ...progress });
      const references = entries.map(entry => indexedAnimeRankReference(entry));
      const saved = await waitForCoverWork(adultLibrary.metadata.bulkGet(references.map(row => row.id)), signal);
      for (const [index, entry] of entries.entries()) {
        signal.throwIfAborted();
        const record = saved[index];
        if (record?.state !== 'unbound' && record?.state !== 'removed' && !(record?.state === 'bound' && record.manualPlayback)) {
          const exact = matchSource(entry);
          const { episode, collection } = splitAdultAnimeTitle(entry.title);
          let matched = false;
          for (const { item } of exact.confirmed) {
            const source = adultItemSource(sources, item);
            if (!source) continue;
            const id = adultItemId('anime', item);
            const existing = await waitForCoverWork(adultLibrary.metadata.get(id), signal);
            if (existing?.state === 'bound') {
              if (existing.match.id === (record?.state === 'bound' ? record.match.id : references[index].match.id)) matched = true;
              continue;
            }
            if (existing?.state === 'unbound' || existing?.state === 'removed') continue;
            const pending = sourceChecks.get(id) ?? api.detail(item.vodId, source, signal, 'adult', false, 'anime');
            sourceChecks.set(id, pending);
            const detail = await waitForCoverWork(pending.catch(() => undefined), signal);
            signal.throwIfAborted();
            if (!detail) continue;
            const verified = collection ? confirmedAdultAnimeEpisodes(detail, collection, item.name).length === collection.length
              : manualAdultPlaybackIndex(detail, episode, item.name) !== undefined;
            if (!verified) continue;
            if (await waitForCoverWork(saveIndexedAnimePlayback(entry, item, episode, false, signal), signal)) {
              matched = true;
              onMatch({ entry: { ...entry, page }, candidates: [], matched: true });
            }
          }
          if (!matched) {
            const reference = await readAdultCoverSignature('anime', entry.thumb || entry.cover, signal, false, 'rank') ??
              (entry.thumb && entry.cover !== entry.thumb ? await readAdultCoverSignature('anime', entry.cover, signal, false, 'rank') : undefined);
            if (!reference) progress.noCover++;
            const { candidates } = reference ? matchSource(entry, undefined, new Map(await visualIndex.match(reference, signal))) : exact;
            if (candidates.length) onMatch({ entry: { ...entry, page }, candidates, matched: false });
          }
        }
        task.progress();
        progress.checked++;
        if (progress.checked % 8 === 0) {
          onProgress({ ...progress });
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      onProgress({ ...progress });
      page = nextJavDbAnimeRankPage(board, pages);
    }
  } finally {
    if (!signal.aborted) await visualIndex.close();
  }
}
