import { normalizeTitle } from './cms-parser';
import { actorInCast, isSupplement, personNameIdentity } from './actor-identity';
import { artworkUrl } from './artwork-url';
import { inferFollowKind } from './following';
import { subtitleMetadata, type RecommendItem } from './recommend-catalog';
import type { SearchResultItem } from './types';

export interface ActorPerson { id: string; name: string; latin?: string }
export interface ActorWork extends RecommendItem {
  key: string;
  kind: 'movie' | 'tv';
  candidates: SearchResultItem[];
}
export interface ActorSearchPage {
  person: ActorPerson | null;
  items: ActorWork[];
  nextCursor?: string;
  warnings: string[];
  limited?: boolean;
}
const clean = (value: unknown, max = 200) => typeof value === 'string' ? value.replace(/<[^>]*>/g, '').trim().slice(0, max) : '';
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
export const releaseYear = (value: unknown) => clean(value, 20).match(/^(?:18|19|20)\d{2}/)?.[0];

/** Keep only stated release precision; never use resource update timestamps as premiere dates. */
export function actorReleaseDate(value: unknown): string | undefined {
  const match = /^((?:18|19|20)\d{2})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?=$|[^\d-])/.exec(clean(value, 100));
  if (!match) return;
  const [, year, month, day] = match;
  if (month && (+month < 1 || +month > 12)) return;
  if (day && (+day < 1 || +day > new Date(Date.UTC(+year, +month, 0)).getUTCDate())) return;
  return [year, month?.padStart(2, '0'), day?.padStart(2, '0')].filter(Boolean).join('-');
}

function creditedReleaseDate(dates: unknown[], year?: string): string | undefined {
  const known = dates.map(actorReleaseDate).filter((value): value is string => Boolean(value));
  // The catalog year identifies the original release (which may precede a later regional release).
  const originalYear = year || known.map(value => value.slice(0, 4)).sort()[0];
  return known.filter(value => value.startsWith(originalYear || ''))
    .sort((a, b) => b.length - a.length || a.localeCompare(b))[0];
}

export function compareActorRelease(a: ActorWork, b: ActorWork): number {
  const dateKey = (work: ActorWork) => Number((actorReleaseDate(work.date) || releaseYear(work.year) || '').replaceAll('-', '').padEnd(8, '0'));
  return dateKey(b) - dateKey(a);
}

export function personSuggestion(value: unknown, query: string): ActorPerson | null {
  if (!Array.isArray(value)) throw new Error('人物索引暂不可用');
  const matches = new Map<string, ActorPerson>();
  for (const entry of value.slice(0, 50)) {
    const row = object(entry), id = String(row.id || ''), name = clean(row.title), latin = clean(row.sub_title);
    if (row.type !== 'celebrity' || !/^[1-9]\d{0,11}$/.test(id)) continue;
    if (![name, latin].some(name => personNameIdentity(name) === personNameIdentity(query))) continue;
    matches.set(id, { id, name, latin });
  }
  return matches.size === 1 ? [...matches.values()][0] : null;
}
export function verifyPerson(value: unknown, query: string, suggested: ActorPerson): ActorPerson {
  const row = object(value), name = clean(row.title), latin = clean(row.latin_title);
  if (![name, latin].some(name => name && personNameIdentity(name) === personNameIdentity(query))) throw new Error('人物身份暂时无法确认');
  // The official profile can return a migrated ID; the suggested legacy ID remains its valid works entry.
  return { ...suggested, name: name || suggested.name, latin: latin || suggested.latin };
}

export function creditedWork(value: unknown): ActorWork | undefined {
  const row = object(value), roles = Array.isArray(row.roles) ? row.roles : [];
  if (!roles.some(role => /演员|配音|自己|\bactor\b|\bactress\b|\bself\b/i.test(clean(role)))) return;
  const raw = object(row.work), id = String(raw.id || ''), title = clean(raw.title), kind = raw.type || raw.subtype;
  if (!/^[1-9]\d{0,11}$/.test(id) || !title || (kind !== 'movie' && kind !== 'tv')) return;
  const subtitle = clean(raw.card_subtitle, 1000), metadata = subtitleMetadata(subtitle);
  if (/动画|动漫|情色|伦理/.test(subtitle) || isSupplement(title, clean(raw.type_name))) return;
  const year = releaseYear(raw.year) || metadata.year;
  const dates = Array.isArray(raw.pubdate) ? raw.pubdate : [];
  const date = creditedReleaseDate([...dates, raw.release_date], year);
  const releaseYears = [...new Set([year, ...dates.map(releaseYear)].filter((v): v is string => Boolean(v)))];
  const pic = object(raw.pic), rating = object(raw.rating).value;
  return {
    key: `douban:${id}`, id: `douban:${id}`, doubanId: id, title, kind, year, date, releaseYears,
    titleAliases: [clean(raw.original_title)].filter(Boolean),
    cover: artworkUrl(pic.normal || pic.large || raw.cover_url, 'https://movie.douban.com/') || '',
    regions: metadata.regions, genres: metadata.genres, providers: ['douban'],
    doubanRating: typeof rating === 'number' && rating > 0 && rating <= 10 ? rating : undefined,
    candidates: [],
  };
}
export function sourceActorWork(item: SearchResultItem, actor: ActorPerson): ActorWork | undefined {
  const kind = inferFollowKind(item.typeName);
  if (!['movie', 'tv'].includes(kind) || item.isAdult || /伦理|情色/.test(item.typeName || '')
    || !actorInCast(actor.name, item.actor || '') && !actorInCast(actor.latin || '', item.actor || '')
    || isSupplement(item.name, item.typeName, item.remarks)) return;
  return { key: `source:${item.sourceKey}:${item.vodId}`, id: `source:${item.sourceKey}:${item.vodId}`, title: item.name,
    kind: kind as 'movie' | 'tv', year: releaseYear(item.year), releaseYears: [releaseYear(item.year)].filter((v): v is string => !!v),
    cover: item.pic || '', regions: item.area ? [item.area] : [], genres: [], providers: [], candidates: [item] };
}
export function workTitle(title: string, year?: string): string {
  const stripped = title.trim().replace(/[\s（(【\[]+(?:国语|粤语|普通话|国粤双语|中字|原声)(?:版)?[）)】\]]*$/, '');
  const normalized = normalizeTitle(stripped.normalize('NFKC'));
  return year && normalized.endsWith(year) && normalized.length > year.length ? normalized.slice(0, -year.length) : normalized;
}
export function sameActorWork(a: RecommendItem, b: RecommendItem): boolean {
  if (a.kind !== b.kind) return false;
  const ay = a.releaseYears?.length ? a.releaseYears : a.year ? [a.year] : [], by = b.releaseYears?.length ? b.releaseYears : b.year ? [b.year] : [];
  if (ay.length && by.length && !ay.some(year => by.includes(year))) return false;
  const names = (item: RecommendItem) => [item.title, ...(item.titleAliases || [])].map(title => workTitle(title, item.year));
  return names(a).some(name => name && names(b).includes(name));
}
export function mergeActorWork(previous: ActorWork, incoming: ActorWork): ActorWork {
  const primary = incoming.doubanId ? incoming : previous;
  return { ...previous, ...primary, key: previous.key,
    cover: primary.cover || previous.cover || incoming.cover,
    date: primary.date || previous.date || incoming.date,
    releaseYears: [...new Set([...(previous.releaseYears || []), ...(incoming.releaseYears || [])])],
    titleAliases: [...new Set([...(previous.titleAliases || []), ...(incoming.titleAliases || []), previous.title, incoming.title])].filter(title => title !== primary.title),
    candidates: [...new Map([...previous.candidates, ...incoming.candidates].map(item => [`${item.sourceKey}:${item.vodId}`, item])).values()].slice(0, 40) };
}
export function actorPageItems(pages: ActorSearchPage[]): ActorWork[] {
  const items = new Map<string, ActorWork>();
  for (const page of pages) for (const item of page.items) items.set(item.key, item);
  // Sort the complete merged view, not each page: late pages and metadata updates stay chronological.
  // Stable ties preserve card positions for works whose known release precision is identical.
  return [...items.values()].sort(compareActorRelease);
}
/** Keep strict season/year identity, accepting only aliases and dates verified by the works index. */
export function actorPlaybackCandidates(items: SearchResultItem[], work: RecommendItem): SearchResultItem[] {
  return items.filter(item => {
    const kind = inferFollowKind(item.typeName);
    return !isSupplement(item.name, item.typeName, item.remarks) && kind !== 'anime'
      && sameActorWork(work, { ...work, kind: kind === 'unknown' ? work.kind : kind, title: item.name, year: releaseYear(item.year), releaseYears: undefined, titleAliases: [] });
  });
}
