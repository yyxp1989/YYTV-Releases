import type { SearchResultItem, SourceConfig, VideoDetail } from './types';
import { isAdultHgCatalog, type HgSourceMeta as HgMeta } from './hg-source';
import { isExplicitAdultCategory } from './vod-source-categories';
import { hgCoverUrl } from './hg-cover';
import type { HgDetail, HgEpisode, HgPlayback, HgVideo } from './hg-edge';
import { hgEpisodeReference } from './hg-episode-reference';
import { hgActorNames, hgEpisodeRemarks, hgMetadata, hgPositiveInteger } from './hg-metadata';
import type { HgRankEntry } from './hg-rankings';
import { plainSynopsis } from './synopsis';

export interface HgPlaybackResult {
  url: string;
  headers: Record<string, string>;
  isHls: boolean;
}

/** 从 playback 响应里选出可播地址与 CDN 鉴权头。 */
export function hgPlaybackResult(playback: HgPlayback): HgPlaybackResult | null {
  const streams = playback?.streams || {};
  const url = [streams.main, streams.hevc, streams.preview].find(value => typeof value === 'string' && /^https?:\/\//i.test(value)) || '';
  if (!url) return null;
  const cdn = playback.cdn || {};
  const headers: Record<string, string> = {};
  if (typeof cdn.authKey === 'string' && cdn.authKey && typeof cdn.authValue === 'string' && cdn.authValue) {
    headers[cdn.authKey] = cdn.authValue;
  }
  return { url, headers, isHls: /\.m3u8(?:$|[?#])/i.test(url) || playback.mode === 1 };
}

function metaFromSource(source: SourceConfig): HgMeta {
  return source.hg as HgMeta;
}

function classifyVideo(item: HgVideo, source: SourceConfig, tags: string[]) {
  const channelId = typeof item.channel_id === 'string' || typeof item.channel_id === 'number' ? String(item.channel_id) : '';
  const channelLabel = source.hg?.channels?.find(channel => channel.id === channelId)?.label;
  const category = typeof item.cate_name === 'string' ? item.cate_name : undefined;
  const labels = [channelLabel, category, ...tags].filter((tag): tag is string => typeof tag === 'string' && !!tag.trim());
  const adult = source.isAdult === true || source.adultOnly === true || isAdultHgCatalog(source.hg) || labels.some(isExplicitAdultCategory);
  const typeName = labels.find(tag => /短剧|短劇|漫剧|漫劇|动画|動畫|动漫|動漫|里番|裏番|电影|電影|影片|\b(?:anime|animation|films?|movies?)\b/i.test(tag)) ||
    (isAdultHgCatalog(source.hg) ? '短剧' : labels[0]);
  return { typeName: typeName?.trim().slice(0, 24), isAdult: adult };
}

export function hgDetailToVideoDetail(detail: HgDetail, source: SourceConfig): VideoDetail | null {
  const id = String(detail?.id ?? '');
  if (!/^\d{1,30}$/.test(id)) return null;
  const meta = metaFromSource(source);
  const rows: HgEpisode[] = Array.isArray(detail.episodes) ? detail.episodes : [];
  const durations = new Map<number, number | null>();
  for (const row of rows) {
    const ep = hgPositiveInteger(row?.ep_num);
    if (ep && !durations.has(ep)) durations.set(ep, hgPositiveInteger(row.duration) ?? null);
  }
  const numbers = [...durations.keys()].sort((a, b) => a - b);
  if (!numbers.length) return null;
  const metadata = hgMetadata(detail, hgPositiveInteger(detail.episode_count) ?? numbers.length);
  const count = hgPositiveInteger(detail.total_episodes) ?? (detail.is_finished === true ? metadata.availableEpisodes : undefined);
  const episodeDurations = numbers.map(ep => durations.get(ep) ?? null);
  return {
    episodes: numbers.map(ep => hgEpisodeReference(source, meta, id, ep)),
    episodeLabels: numbers.map(ep => `第${ep}集`),
    ...(episodeDurations.some(value => value !== null) ? { episodeDurations } : {}),
    videoInfo: {
      title: typeof detail.title === 'string' ? detail.title : undefined,
      cover: hgCoverUrl(detail.cover, meta),
      desc: plainSynopsis(detail.description),
      actor: hgActorNames(detail.actors),
      ...classifyVideo(detail, source, metadata.tags),
      hgMetadata: metadata,
      remarks: hgEpisodeRemarks(count, metadata.availableEpisodes, detail.is_finished),
      totalEpisodes: count,
      isEnd: typeof detail.is_finished === 'boolean' ? detail.is_finished : undefined,
      sourceKey: source.key,
      sourceName: source.name,
      sourceUrl: source.url,
    },
  };
}

export function hgItemToSearchResult(item: HgVideo, source: SourceConfig): SearchResultItem | null {
  const id = String(item?.id ?? '');
  if (!/^\d{1,30}$/.test(id)) return null;
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  if (!title) return null;
  const metadata = hgMetadata(item);
  const count = hgPositiveInteger(item.total_episodes) ?? (item.is_finished === true ? metadata.availableEpisodes : undefined);
  return {
    sourceKey: source.key,
    sourceName: source.name,
    vodId: id,
    name: title,
    pic: hgCoverUrl(item.cover, metaFromSource(source)),
    ...classifyVideo(item, source, metadata.tags),
    hgMetadata: metadata,
    desc: plainSynopsis(item.description)?.slice(0, 1000),
    actor: hgActorNames(item.actors),
    remarks: hgEpisodeRemarks(count, metadata.availableEpisodes, item.is_finished),
    isEnd: typeof item.is_finished === 'boolean' ? item.is_finished : undefined,
    totalEpisodes: count,
    sourceUrl: source.url,
  };
}

export function hgItemsToSearchResults(items: unknown, source: SourceConfig): SearchResultItem[] {
  if (!Array.isArray(items)) return [];
  return items.map(item => hgItemToSearchResult(item as HgVideo, source)).filter((row): row is SearchResultItem => row !== null);
}

export function hgRankItems(items: unknown[], source: SourceConfig): HgRankEntry[] {
  const entries = items.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const row = value as Partial<HgVideo> & { video_id?: number | string };
    const position = hgPositiveInteger(row.rank);
    if (!position || !row.video_id) return [];
    const item = hgItemToSearchResult({ ...row, id: row.video_id, counts: row.metrics }, source);
    if (!item?.isAdult) return [];
    const metricValue = typeof row.metric_value === 'number' && Number.isFinite(row.metric_value) && row.metric_value >= 0 ? row.metric_value : undefined;
    return [{ item, position, metricValue }];
  }).sort((a, b) => a.position - b.position);
  const seen = new Set<string>();
  return entries.filter(({ item }) => {
    if (seen.has(item.vodId)) return false;
    seen.add(item.vodId);
    return true;
  });
}
