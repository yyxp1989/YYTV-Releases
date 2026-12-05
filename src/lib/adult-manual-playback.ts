import { splitAdultAnimeTitle } from './adult-anime-episode';
import { episodeIdentity } from './auto-playback';
import { isExtraLabel, isPreviewLabel } from './following';
import type { VideoDetail } from './types';

export function manualAdultPlaybackIndex(detail: VideoDetail, episode: number | undefined, title?: string) {
  if (isPreviewLabel(detail.videoInfo.title || '') || isPreviewLabel(title || '')) return;
  const eligible = detail.episodes.flatMap((url, index) => {
    const label = detail.episodeLabels?.[index] || '';
    return url && !isPreviewLabel(label) && !isExtraLabel(label) ? [index] : [];
  });
  if (episode === undefined) return eligible[0];
  const sourceEpisode = splitAdultAnimeTitle(detail.videoInfo.title || title || '').episode;
  if (sourceEpisode !== undefined && sourceEpisode !== episode) return;
  // A source may list a single confirmed episode as “正片” or number its local file from 1.
  if (detail.episodes.length === 1 && sourceEpisode === episode) return eligible[0];
  const matches = eligible.filter(index => {
    const label = detail.episodeLabels?.[index]?.normalize('NFKC').replaceAll('話', '话');
    return episodeIdentity(label) === `${episode}:`;
  });
  return matches.length === 1 ? matches[0] : undefined;
}
