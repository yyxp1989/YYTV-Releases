import originals from '../../../desktop/hongguo/original-novels.json';
import type { HongguoOriginalNovel } from '../hongguo';

export function isShortDramaSeriesId(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^\d{1,30}$/.test(value);
}

export function shortDramaDetailHref(seriesId: string | null): string | undefined {
  if (isShortDramaSeriesId(seriesId)) return `/short-drama?detail=${seriesId}`;
}

export function originalNovelSearchHref({ title, author, fanqieId, possible }: HongguoOriginalNovel, seriesId?: string): string {
  const params = new URLSearchParams({ section: 'web', q: title });
  if (author) params.set('preferAuthor', author);
  if (fanqieId) params.set('original', fanqieId);
  if (possible) params.set('possibleOriginal', '1');
  if (isShortDramaSeriesId(seriesId)) params.set('fromDrama', seriesId);
  return `/library?${params}`;
}

export function verifiedOriginalNovel(itemId: string | null, title: string) {
  return originals.find(book => book.fanqieId === itemId && book.title === title);
}
