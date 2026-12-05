import { adultItemId, adultLibrary, adultRankBindingId, listAdultMetadataBindings, type BoundAdultMetadata } from './adult-library';
import { splitAdultAnimeTitle } from './adult-anime-episode';
import { manualAdultPlaybackIndex } from './adult-manual-playback';
import { episodeIdentity } from './auto-playback';
import { isExtraLabel, isPreviewLabel } from './following';
import type { AdultMetadataCandidate } from './adult-metadata';
import type { SearchResultItem, VideoDetail } from './types';

export type AnimePlaybackLink = { key: string; episode?: number; match: AdultMetadataCandidate; manual: boolean };

type AnimeBinding = Awaited<ReturnType<typeof listAdultMetadataBindings>>[number];

export function animePlaybackLinks(rows: AnimeBinding[]) {
  const links = new Map<string, AnimePlaybackLink[]>();
  for (const row of rows) {
    const item = row.manualPlayback?.item ?? (!row.rankOnly ? row.item : undefined);
    if (!item || row.match.provider !== 'javdb') continue;
    const episode = row.manualPlayback?.episode ?? splitAdultAnimeTitle(row.match.title).episode;
    const key = adultItemId('anime', item);
    const found = links.get(key) ?? [];
    if (!found.some(link => link.episode === episode && link.match.id === row.match.id)) {
      found.push({ key: row.id, episode, match: row.match, manual: !!row.manualPlayback });
      links.set(key, found);
    }
  }
  for (const rows of links.values()) rows.sort((a, b) =>
    (a.episode ?? Number.MAX_SAFE_INTEGER) - (b.episode ?? Number.MAX_SAFE_INTEGER) || Number(b.manual) - Number(a.manual));
  return links;
}

export async function readAnimePlaybackLinks() {
  return animePlaybackLinks(await listAdultMetadataBindings('anime'));
}

export function animeUnboundEpisodes(detail: VideoDetail, title: string, links: AnimePlaybackLink[]) {
  const used = new Set(links.flatMap(link => {
    if (link.episode === undefined && detail.episodes.length > 1) return [];
    const index = manualAdultPlaybackIndex(detail, link.episode, title);
    return index === undefined ? [] : [index];
  }));
  const fromTitle = splitAdultAnimeTitle(detail.videoInfo.title || title).episode;
  return detail.episodes.flatMap((url, index) => {
    const label = detail.episodeLabels?.[index] ?? '';
    if (!url || used.has(index) || isExtraLabel(label) || isPreviewLabel(label)) return [];
    const identity = episodeIdentity(label.normalize('NFKC').replaceAll('話', '话'));
    const episode = detail.episodes.length === 1 && fromTitle !== undefined ? fromTitle
      : identity && /^\d+:$/.test(identity) ? Number(identity.split(':')[0]) : undefined;
    if (detail.episodes.length > 1 && (episode === undefined || manualAdultPlaybackIndex(detail, episode, title) !== index)) return [];
    return [{ index, episode, label: episode === undefined ? label || '正片' : '第 ' + episode + ' 集' }];
  });
}

export function bindAnimeMetadataEpisode(item: SearchResultItem, match: AdultMetadataCandidate, episode: number | undefined, signal: AbortSignal) {
  return adultLibrary.transaction('rw', adultLibrary.metadata, async () => {
    const rows = await listAdultMetadataBindings('anime');
    signal.throwIfAborted();
    const sourceId = adultItemId('anime', item);
    const current = animePlaybackLinks(rows).get(sourceId) ?? [];
    if (current.some(link => link.episode === episode)) return false;
    const namedEpisode = splitAdultAnimeTitle(match.title).episode;
    if (match.provider !== 'javdb' || episode !== undefined && namedEpisode !== undefined && namedEpisode !== episode) return false;
    const previous = rows.find(row => row.rankOnly && (row.match.id === match.id ||
      !!match.number && row.match.number === match.number));
    const rankId = previous?.id ?? adultRankBindingId({ id: match.id.replace(/^javdb:/, ''), number: match.number }, 'anime');
    const previousPlacement = previous?.manualPlayback;
    if (previousPlacement && (adultItemId('anime', previousPlacement.item) !== sourceId || previousPlacement.episode !== episode)) return false;
    const existing = await adultLibrary.metadata.get(rankId);
    signal.throwIfAborted();
    if (existing?.state === 'bound' && existing.id !== previous?.id) return false;
    const binding: BoundAdultMetadata = {
      id: rankId, state: 'bound', method: 'manual', updatedAt: Date.now(), match: previous ? { ...match, id: previous.match.id } : match,
      rankOnly: true, manualPlayback: { item, episode, updatedAt: Date.now() },
    };
    await adultLibrary.metadata.put(binding);
    return true;
  });
}
