import { splitAdultAnimeTitle } from './adult-anime-episode';
import { episodeIdentity } from './auto-playback';
import { isExtraLabel, isPreviewLabel } from './following';
import type { VideoDetail } from './types';

export function adultAnimeEpisodeNumber(label: string | undefined, allowSubtitle = false) {
  const normalized = label?.normalize('NFKC').trim().replace(/^#\s*/, '').replaceAll('話', '话');
  const name = allowSubtitle ? normalized?.split(/\s*[:·]\s*/, 1)[0] : normalized;
  const number = episodeIdentity(name)?.match(/^(\d+):$/)?.[1];
  return number === undefined ? undefined : Number(number);
}

export function manualAdultPlaybackIndex(detail: VideoDetail, episode: number | undefined, title?: string) {
  if (isPreviewLabel(detail.videoInfo.title || '') || isPreviewLabel(title || '')) return;
  const eligible = detail.episodes.flatMap((url, index) => {
    const label = detail.episodeLabels?.[index] || '';
    return url && !isPreviewLabel(label) && !isExtraLabel(label) ? [index] : [];
  });
  if (episode === undefined) return eligible[0];
  const sourceTitle = splitAdultAnimeTitle(detail.videoInfo.title || title || '');
  const sourceEpisode = sourceTitle.episode;
  if (sourceEpisode !== undefined && sourceEpisode !== episode ||
      sourceTitle.collection && !sourceTitle.collection.includes(episode)) return;
  // A source may list a single confirmed episode as “正片” or number its local file from 1.
  if (detail.episodes.length === 1 && sourceEpisode === episode) return eligible[0];
  const matches = eligible.filter(index => adultAnimeEpisodeNumber(detail.episodeLabels?.[index]) === episode);
  return matches.length === 1 ? matches[0] : undefined;
}

export function confirmedAdultAnimeEpisodes(detail: VideoDetail, episodes: number[], title?: string) {
  return episodes.flatMap(number => {
    const index = manualAdultPlaybackIndex(detail, number, title);
    return index === undefined ? [] : [{ index, number }];
  });
}
