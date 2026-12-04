import type { LibraryBook } from './types';

const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const seasonSuffix = /\s*(?:[（(]\s*)?(?:第\s*)?[零一二三四五六七八九十百\d]+\s*(?:季|部|篇)(?:\s*[）)])?\s*(?:完结篇)?\s*$/u;

export function dramaNovelTitle(title: string): string {
  return title.normalize('NFKC').replace(seasonSuffix, '').split(':', 1)[0].replace(seasonSuffix, '').trim();
}

function titleMatch(mainTitle: string, bookTitle: string) {
  const left = normalized(mainTitle);
  const right = normalized(dramaNovelTitle(bookTitle));
  if (left.length >= 2 && left === right) return 'exact';
  if (Math.min(left.length, right.length) >= 3 && (left.startsWith(right) || right.startsWith(left))) return 'related';
}

export function sameNovelMainTitle(mainTitle: string, otherTitle: string): boolean {
  return !!titleMatch(mainTitle, otherTitle);
}

export function matchDramaNovels(mainTitle: string, candidates: { book: LibraryBook; linked?: boolean }[]) {
  const books = new Map<string, { book: LibraryBook; exact: boolean }>();
  for (const { book, linked } of candidates) {
    const name = normalized(book.name);
    if (!name || book.name.length > 100 || !book.author.trim() || book.contentType === 'comic') continue;
    const match = titleMatch(mainTitle, book.name);
    if (!match && !linked) continue;
    const key = name + '\n' + normalized(book.author);
    if (!books.has(key)) books.set(key, { book, exact: match === 'exact' });
  }
  const rows = [...books.values()].sort((a, b) => Number(b.exact) - Number(a.exact));
  const exact = rows.filter(row => row.exact);
  return { automatic: exact.length === 1 ? exact[0].book : undefined, candidates: rows.map(row => row.book) };
}
