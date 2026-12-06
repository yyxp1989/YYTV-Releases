import { adultItemId, adultLibrary, adultRankBindingId, listAdultMetadataBindings, saveManualAdultMetadata, type BoundAdultMetadata } from './adult-library';
import { splitAdultAnimeTitle } from './adult-anime-episode';
import { adultAnimeEpisodeNumber, confirmedAdultAnimeEpisodes, manualAdultPlaybackIndex } from './adult-manual-playback';
import { titleIdentity } from './catalog';
import { isExtraLabel, isPreviewLabel } from './following';
import type { AdultMetadataCandidate } from './adult-metadata';
import type { SearchResultItem, VideoDetail } from './types';

export type AnimePlaybackLink = {
  key: string;
  episode?: number;
  item: SearchResultItem;
  match: AdultMetadataCandidate;
  manual: boolean;
};

type AnimeBinding = Awaited<ReturnType<typeof listAdultMetadataBindings>>[number];

export function animePlaybackLinks(rows: AnimeBinding[]) {
  const links = new Map<string, AnimePlaybackLink[]>();
  for (const row of rows) {
    const item = row.manualPlayback?.item ?? (!row.rankOnly ? row.item : undefined);
    if (!item || row.match.provider !== 'javdb') continue;
    const title = splitAdultAnimeTitle(row.match.title);
    const episode = title.collection ? undefined : row.manualPlayback?.episode ?? title.episode;
    const key = adultItemId('anime', item);
    const found = links.get(key) ?? [];
    if (!found.some(link => link.episode === episode && link.match.id === row.match.id)) {
      found.push({ key: row.id, episode, item, match: row.match, manual: !!row.manualPlayback });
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

export function animeSeriesPlaybackLinks(
  links: Map<string, AnimePlaybackLink[]> | undefined,
  match: AdultMetadataCandidate | undefined,
  excludedEpisodes: number[] = [],
) {
  const series = match?.series && titleIdentity(match.series);
  if (!series || !links) return [];

  const excluded = new Set(excludedEpisodes);
  return [...links.values()].flat().filter(link =>
    link.episode !== undefined && !excluded.has(link.episode) &&
    titleIdentity(link.match.series || '') === series &&
    !!link.item.vodId && (!!link.item.sourceKey || !!link.item.sourceUrl))
    .sort((a, b) => a.episode! - b.episode! || a.item.sourceName.localeCompare(b.item.sourceName, 'zh-CN'));
}

export function adultAnimeSourceEpisodes(detail: VideoDetail, title: string) {
  const fromTitle = splitAdultAnimeTitle(detail.videoInfo.title || title).episode;
  const episodes = detail.episodes.flatMap((url, index) => {
    const label = detail.episodeLabels?.[index] ?? '';
    if (!url || isExtraLabel(label) || isPreviewLabel(label)) return [];
    const number = detail.episodes.length === 1 && fromTitle !== undefined ? fromTitle : adultAnimeEpisodeNumber(label, true);
    return [{ index, number }];
  });
  return episodes.every(entry => entry.number !== undefined)
    ? episodes.sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
    : episodes;
}

export function animeUnboundEpisodes(detail: VideoDetail, title: string, links: AnimePlaybackLink[]) {
  const used = new Set(links.flatMap(link => {
    const collection = splitAdultAnimeTitle(link.match.title).collection;
    if (collection) return confirmedAdultAnimeEpisodes(detail, collection, title).map(({ index }) => index);
    if (link.episode === undefined && detail.episodes.length > 1) return [];
    const index = manualAdultPlaybackIndex(detail, link.episode, title);
    return index === undefined ? [] : [index];
  }));
  const fromTitle = splitAdultAnimeTitle(detail.videoInfo.title || title).episode;
  return detail.episodes.flatMap((url, index) => {
    const label = detail.episodeLabels?.[index] ?? '';
    if (!url || used.has(index) || isExtraLabel(label) || isPreviewLabel(label)) return [];
    const episode = detail.episodes.length === 1 && fromTitle !== undefined ? fromTitle : adultAnimeEpisodeNumber(label);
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
    if (current.some(link => link.episode === episode ||
      (episode !== undefined && splitAdultAnimeTitle(link.match.title).collection?.includes(episode)))) return false;
    const { episode: namedEpisode, collection } = splitAdultAnimeTitle(match.title);
    if (match.provider !== 'javdb' || collection || episode !== undefined && namedEpisode !== undefined && namedEpisode !== episode) return false;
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
    return saveManualAdultMetadata('anime', binding, signal);
  });
}
