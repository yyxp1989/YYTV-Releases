import { adultTagKey, javDbTagAliases, javDbTagByKey, javDbTagDirectoriesFor, javDbTagGroupsFor, javDbTagLabel, simplifyAdultTag } from './javdb-tag-directory';
import type { SearchResultItem } from './types';

export { adultTagKey };

export type AdultSection = 'short' | 'movie' | 'anime';
export type AdultMediaSection = Extract<AdultSection, 'movie' | 'anime'>;
export type AdultTagGroup = { name: string; tags: string[] };
export type AdultTagDirectory = { name: string; groups: AdultTagGroup[] };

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

export const isHgCatalogTag = (tag: string) =>
  tag.length > 0 && tag.length <= 80 && !/[/\\\p{Cc}]/u.test(tag) && !/^\.{1,2}$/.test(tag);

const adultTagAliases = new Map<string, { label: string; keys: string[] }>();
for (const [label, ...aliases] of [
  ['人妻', '已婚妇女', 'hitozuma', 'married woman', 'married women'],
  ['家庭主妇', '家庭主婦', 'housewife', 'housewives'],
  ['熟女', 'milf', '熟女系'],
  ['巨乳', 'big breasts', 'large breasts', 'kyonyuu', 'kyonyū', 'でか乳'],
  ['超乳', 'huge breasts', 'chounyuu', 'chōnyū', '爆乳'],
  ['奇幻', '幻想', 'fantasy', 'ファンタジー'],
  ['科幻', 'sci-fi', 'science fiction', 'サイエンスフィクション'],
  ['冒险', '冒險', 'adventure', '冒険'],
  ['校园', '校園', 'school life', '学園', '學園'],
  ['职场', '職場', 'workplace'],
  ['悬疑', '懸疑', 'mystery', 'ミステリー'],
  ['喜剧', '喜劇', 'comedy', 'コメディ'],
  ['恐怖', 'horror', 'ホラー'],
  ['恋爱', '戀愛', 'romance', '恋愛'],
  ['中文字幕', 'Chinese subtitles'],
  ['乱伦', '亂倫', 'incest'],
  ['里番', '裏番', '里番动漫', 'hentai'],
  ['成人向', 'adult audience only'],
  ['洗脑', '洗脳', 'brainwashing'],
  ['眼镜', '眼鏡', 'メガネ', 'めがね'],
  ['水手服', 'セーラー服'],
  ['女仆', '女僕', 'メイド'],
  ['护士', '護士', 'ナース', '看護師'],
  ['御宅族', 'オタク', 'おたく'],
  ['角色扮演', 'コスプレ', 'cosplay'],
]) {
  const keys = [...new Set([label, ...aliases].flatMap(value => [adultTagKey(value), adultTagKey(simplifyAdultTag(value))]))];
  const entry = { label, keys };
  for (const key of entry.keys) adultTagAliases.set(key, entry);
}

function localizedAdultTag(tag: string) {
  const label = simplifyAdultTag(tag);
  const manual = adultTagAliases.get(adultTagKey(label));
  if (manual) return manual.label;
  const official = javDbTagLabel(label);
  return official ? adultTagAliases.get(adultTagKey(official))?.label ?? official : label;
}

export function adultTagAliasKey(tag: string): string {
  return adultTagKey(localizedAdultTag(tag));
}

export function adultTagSearchKeys(tag: string): readonly string[] {
  const key = adultTagAliasKey(tag);
  const manualKeys = adultTagAliases.get(key)?.keys ?? [];
  return [...new Set([adultTagKey(tag), key, ...manualKeys, ...javDbTagAliases(tag), ...javDbTagAliases(key)])];
}

export function displayAdultTags(tags: string[]): string[] {
  return uniqueAdultTags(tags.map(localizedAdultTag));
}

export const adultJavDbTagDirectories: Record<AdultMediaSection, AdultTagDirectory[]> = {
  movie: localizedDirectories('movie'),
  anime: localizedDirectories('anime'),
};

function localizedDirectories(section: AdultMediaSection) {
  return javDbTagDirectoriesFor(section).map(directory => ({
    ...directory,
    groups: directory.groups.map(group => ({ ...group, tags: displayAdultTags(group.tags) })),
  }));
}

const mediaTagGroupOrder = ['主题', '角色', '服装', '体型', '行为', '玩法', '类别', '地点', '标签', '其他'];
const commonGenreTags = new Set(['奇幻', '科幻', '冒险', '校园', '职场', '悬疑', '喜剧', '恐怖', '恋爱']);
const formatTags = new Set(['里番', '成人向', '中文字幕']);

export function adultMediaTagGroups(section: AdultMediaSection, tags: string[], javDbKeys: string[]) {
  const verified = new Map<string, Set<string>>();
  for (const id of javDbKeys) {
    const tag = javDbTagByKey(id);
    if (!tag || tag.section !== section) continue;
    const key = adultTagAliasKey(tag.label);
    const groups = verified.get(key) ?? new Set<string>();
    groups.add(tag.group);
    verified.set(key, groups);
  }
  const result = new Map<string, string[]>();
  for (const tag of displayAdultTags(tags)) {
    const key = adultTagAliasKey(tag);
    const groups = verified.get(key) ?? new Set(adultTagSearchKeys(tag).flatMap(alias => javDbTagGroupsFor(alias, section)));
    const specific = [...groups].filter(group => group !== '标签' && group !== '其他');
    const group = groups.size === 1 ? groups.values().next().value : specific.length === 1 ? specific[0] : undefined;
    const name = group ?? (commonGenreTags.has(tag) ? '主题' : formatTags.has(tag) ? '类别' : '其他');
    const entries = result.get(name) ?? [];
    entries.push(tag);
    result.set(name, entries);
  }
  return mediaTagGroupOrder.flatMap(name => {
    const tags = result.get(name);
    return tags ? [{ name, tags: tags.sort((a, b) => a.localeCompare(b, 'zh-CN')) }] : [];
  });
}

export function matchesAdultCatalogTags(tags: string[], selected: readonly string[]): boolean {
  if (!selected.length) return true;
  const keys = new Set(tags.map(adultTagAliasKey));
  return selected.every(tag => keys.has(adultTagAliasKey(tag)));
}

export function uniqueAdultTags(tags: string[]): string[] {
  const unique = new Map<string, string>();
  for (const tag of tags) {
    const key = adultTagKey(tag);
    if (key && !unique.has(key)) unique.set(key, tag);
  }
  return [...unique.values()];
}

export function adultItemTags(item: Pick<SearchResultItem, 'hgMetadata' | 'cmsMetadata' | 'typeName'>): string[] {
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
