import type { SearchResultItem, SourceConfig, VideoDetail } from './types';
import { isAdultHgCatalog, type HgSourceMeta as HgMeta } from './hg-source';
import { isExplicitAdultCategory } from './vod-source-categories';
import type { HgDetail, HgEpisode, HgPlayback, HgVideo } from './hg-edge';

/** hg 源的剧集引用：/api/hg/playback?src=<b64url>&id=..&ep=..；播放前由播放页解析成真实地址。 */
const HG_REFERENCE = '/api/hg/playback';

export function hgEpisodeReference(source: Pick<SourceConfig, 'url'>, meta: Pick<HgMeta, 'origin'>, id: string, ep: number): string {
  const token = Buffer.from(JSON.stringify({ u: source.url, o: meta.origin }), 'utf8').toString('base64url');
  return `${HG_REFERENCE}?src=${token}&id=${encodeURIComponent(id)}&ep=${Number(ep) || 1}`;
}

export function isHgEpisodeReference(value: string): boolean {
  return typeof value === 'string' && value.startsWith(`${HG_REFERENCE}?`);
}

/** 从引用里取出源地址与 origin（播放页与接口共用）。 */
export function parseHgReference(value: string): { url: string; origin: string; id: string; ep: number } | null {
  if (!isHgEpisodeReference(value)) return null;
  const query = new URL(value, 'https://local.invalid').searchParams;
  const raw = query.get('src') || '';
  const id = query.get('id') || '';
  const ep = Number(query.get('ep')) || 1;
  if (!raw || !/^\d{1,30}$/.test(id)) return null;
  try {
    const payload = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!payload || typeof payload.u !== 'string' || !/^https?:\/\//i.test(payload.u)) return null;
    if (typeof payload.o !== 'string' || !/^https:\/\//i.test(payload.o)) return null;
    return { url: payload.u, origin: new URL(payload.o).origin, id, ep };
  } catch {
    return null;
  }
}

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

function classifyVideo(item: HgVideo, source: SourceConfig) {
  const tags = Array.isArray(item.tags) ? item.tags.map(tag =>
    typeof tag === 'string' ? tag : (tag && typeof tag === 'object' && 'name' in tag ? String(tag.name) : '')
  ) : typeof item.tags === 'string' ? item.tags.split(/[,，、]/) : [];
  const channelId = typeof item.channel_id === 'string' ? item.channel_id : '';
  const channelLabel = source.hg?.channels?.find(channel => channel.id === channelId)?.label;
  const labels = [channelLabel, ...tags].filter((tag): tag is string => typeof tag === 'string' && !!tag.trim());
  const adult = source.isAdult === true || source.adultOnly === true || isAdultHgCatalog(source.hg) || labels.some(isExplicitAdultCategory);
  const typeName = labels.find(tag => /短剧|短劇|漫剧|漫劇|动画|動畫|动漫|動漫|电影|電影/i.test(tag)) ||
    (isAdultHgCatalog(source.hg) ? '短剧' : labels[0]);
  return { typeName: typeName?.trim().slice(0, 24), isAdult: adult };
}

export function hgDetailToVideoDetail(detail: HgDetail, source: SourceConfig): VideoDetail | null {
  const id = String(detail?.id ?? '');
  if (!/^\d{1,30}$/.test(id)) return null;
  const meta = metaFromSource(source);
  const rows: HgEpisode[] = Array.isArray(detail.episodes) ? detail.episodes : [];
  const labels: string[] = [];
  const episodes: string[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    const ep = Number(row?.ep_num);
    if (!Number.isInteger(ep) || ep <= 0 || seen.has(ep)) continue;
    seen.add(ep);
    labels.push((typeof row?.title === 'string' && row.title.trim()) || `第${ep}集`);
    episodes.push(hgEpisodeReference(source, meta, id, ep));
  }
  if (!episodes.length) return null;
  const order = episodes.map((_, index) => index).sort((a, b) => labels[a].localeCompare(labels[b], 'zh-Hans-CN', { numeric: true }));
  const sortedEpisodes = order.map(index => episodes[index]);
  const sortedLabels = order.map(index => labels[index]);
  const count = Number(detail.total_episodes) || Number(detail.episode_count) || sortedEpisodes.length;
  return {
    episodes: sortedEpisodes,
    episodeLabels: sortedLabels,
    videoInfo: {
      title: typeof detail.title === 'string' ? detail.title : undefined,
      cover: typeof detail.cover === 'string' ? detail.cover : undefined,
      desc: typeof detail.description === 'string' ? detail.description.slice(0, 2000) : undefined,
      ...classifyVideo(detail, source),
      remarks: count ? `共 ${count} 集` : undefined,
      totalEpisodes: count || undefined,
      isEnd: detail.is_finished === true,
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
  const count = Number(item.total_episodes) || Number(item.episode_count) || 0;
  return {
    sourceKey: source.key,
    sourceName: source.name,
    vodId: id,
    name: title,
    pic: typeof item.cover === 'string' ? item.cover : undefined,
    ...classifyVideo(item, source),
    remarks: count ? `共 ${count} 集` : undefined,
    isEnd: item.is_finished === true,
    totalEpisodes: count || undefined,
    sourceUrl: source.url,
  };
}

export function hgItemsToSearchResults(items: unknown, source: SourceConfig): SearchResultItem[] {
  if (!Array.isArray(items)) return [];
  return items.map(item => hgItemToSearchResult(item as HgVideo, source)).filter((row): row is SearchResultItem => row !== null);
}
