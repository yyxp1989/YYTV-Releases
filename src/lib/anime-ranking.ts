import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { bangumiNativeItem } from './recommend-providers';
import { isCalendarDate } from './premiere-calendar';
import type { AnimeRankingResponse, RecommendItem } from './recommend-catalog';

export const ANIME_RANKING_PAGE_SIZE = 24;
export const ANIME_RANKING_LIMIT = 1000;
const pending = new Map<string, Promise<AnimeRankingResponse>>();
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** Bangumi's compact subject shape differs from the v0 search/calendar representation. */
export function compactAnimeItem(value: unknown, filterAdult = true): RecommendItem | undefined {
  if (!record(value) || !Number.isSafeInteger(value.id) || Number(value.id) <= 0 || value.type !== 2 || value.locked === true || filterAdult && value.nsfw === true) return;
  const name = text(value.name), nameCn = text(value.nameCN);
  if (!name && !nameCn) return;
  const dateParts = text(value.info).match(/(\d{4})年(?:(\d{1,2})月)?(?:(\d{1,2})日)?/);
  const date = dateParts?.[2] && dateParts[3] ? `${dateParts[1]}-${dateParts[2].padStart(2, '0')}-${dateParts[3].padStart(2, '0')}` : undefined;
  const images = record(value.images) ? value.images : {};
  const score = record(value.rating) && typeof value.rating.score === 'number' && Number.isFinite(value.rating.score) && value.rating.score > 0 && value.rating.score <= 10 ? value.rating.score : undefined;
  const item = bangumiNativeItem({ id: Number(value.id), name, name_cn: nameCn,
    date: isCalendarDate(date) ? date : undefined,
    images: { common: text(images.common), large: text(images.large), medium: text(images.medium) },
    meta_tags: Array.isArray(value.metaTags) ? value.metaTags.filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()).map(tag => tag.trim()) : [], rating: { score } });
  return item ? { ...item, year: item.year || dateParts?.[1] } : undefined;
}

export function parseAnimeRanking(raw: unknown, offset: number, filterAdult: boolean, limit = ANIME_RANKING_PAGE_SIZE): AnimeRankingResponse {
  if (!record(raw) || !Array.isArray(raw.data) || !Number.isSafeInteger(raw.total) || Number(raw.total) < 0) throw new Error('热度排行榜数据暂不可用');
  const total = Math.min(Number(raw.total), ANIME_RANKING_LIMIT), rows = raw.data.slice(0, limit), seen = new Set<string>();
  const entries = rows.flatMap((row, index) => {
    if (!record(row)) return [];
    const item = compactAnimeItem(row.subject, filterAdult);
    if (!item || seen.has(item.id)) return [];
    seen.add(item.id);
    return [{ rank: offset + index + 1, heat: Number.isSafeInteger(row.count) && Number(row.count) >= 0 ? Number(row.count) : undefined, item }];
  });
  // Consume upstream positions, including filtered records, rather than renumbering or repeating them.
  const next = offset + rows.length;
  return { entries, total, ...(rows.length && next < total ? { nextOffset: next } : {}), fetchedAt: Date.now() };
}

export async function fetchAnimeRanking(offset = 0, filterAdult = true): Promise<AnimeRankingResponse> {
  if (!Number.isInteger(offset) || offset < 0 || offset >= ANIME_RANKING_LIMIT) throw new Error('排行榜位置无效');
  const key = `anime-ranking:v1:${offset}:${filterAdult ? 1 : 0}`, cached = getCache<AnimeRankingResponse>(key);
  if (cached) return cached;
  if (pending.has(key)) return pending.get(key)!;
  const task = (async () => {
    const limit = Math.min(ANIME_RANKING_PAGE_SIZE, ANIME_RANKING_LIMIT - offset);
    const response = await fetchUpstream(`https://next.bgm.tv/p1/trending/subjects?type=2&limit=${limit}&offset=${offset}`, {
      headers: { 'User-Agent': 'YYTV/2.0 (+https://github.com/yyxp1989/YYTV)', Accept: 'application/json' }, timeoutMs: 10000,
    });
    if (!response.ok) throw new Error(`热度排行榜暂不可用 (${response.status})`);
    const result = parseAnimeRanking(await response.json(), offset, filterAdult, limit);
    setCache(key, result, 600000);
    return result;
  })().finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}
