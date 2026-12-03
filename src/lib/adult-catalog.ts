import type { SearchResultItem } from './types';

export type AdultSection = 'short' | 'movie' | 'anime';
export type AdultMediaSection = Extract<AdultSection, 'movie' | 'anime'>;

const anime = /里番|裏番|动漫|動漫|動畫|动画|番剧|番劇|新番|\b(?:anime|animation|hentai)\b/i;
const short = /短剧|短劇|短片剧|微剧|微劇|漫剧|漫劇|mini[- ]?drama/i;
const movie = /电影|電影|影片|成人片|伦理|倫理|三级|三級|无码|無碼|有码|有碼|(?:^|[^a-z\d])(?:J?AV)(?=$|[^a-z\d])|\b(?:films?|movies?)\b/i;

export function adultSectionOf(item: Pick<SearchResultItem, 'typeName' | 'cmsMetadata' | 'totalEpisodes' | 'hSection'>): AdultSection | undefined {
  if (item.hSection) return item.hSection;
  const type = item.typeName ?? '';
  if (short.test(type)) return 'short';
  if (anime.test(type)) return 'anime';
  const tags = item.cmsMetadata?.tags ?? [];
  if (tags.some(tag => anime.test(tag))) return 'anime';
  if (movie.test(type) || tags.some(tag => movie.test(tag)) || item.totalEpisodes === 1) return 'movie';
}

export function isAdultSection(value: unknown): value is AdultSection {
  return value === 'short' || value === 'movie' || value === 'anime';
}

export function isHAncillaryCategory(name: string): boolean {
  return /解说|解說|明星|笑话|笑話|幽默|资讯|資訊|花絮|预告|預告/.test(name);
}

export function hSectionOfCategory(name: string): AdultMediaSection | undefined {
  const text = name.normalize('NFKC').trim();
  if (isHAncillaryCategory(text) || /^成人(?:内容|內容|视频|視頻|资源|資源|专区|專區)?$/i.test(text)) return;
  const section = adultSectionOf({ typeName: text });
  if (section === 'short') return;
  return section ?? (/情色|色情|无码|無碼|有码|有碼|福利片|三級|三级|(?:男|女)优|\b(?:jav|av)\b/i.test(text) ? 'movie' : undefined);
}

export const hasAdultCatalogMetadata = (section: AdultSection | undefined): section is AdultMediaSection => section === 'movie' || section === 'anime';

export const adultTagKey = (tag: string) => tag.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export function uniqueAdultTags(tags: string[]): string[] {
  const unique = new Map<string, string>();
  for (const tag of tags) {
    const key = adultTagKey(tag);
    if (key && !unique.has(key)) unique.set(key, tag);
  }
  return [...unique.values()];
}

export function adultItemTags(item: SearchResultItem): string[] {
  if (!item.cmsMetadata?.tags?.length) return item.hgMetadata?.tags ?? [];
  return uniqueAdultTags([...(item.hgMetadata?.tags ?? []), ...item.cmsMetadata.tags]);
}

export function uniqueAdultPlaybacks(items: SearchResultItem[]): SearchResultItem[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = item.playbackFingerprint;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
