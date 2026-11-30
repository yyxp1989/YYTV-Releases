import type { LibraryBook } from './types';

const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const authorKey = (value: string) => key(value.replace(/^\s*作者\s*[:：]?\s*/, ''));

export function bookAuthorSearch(book: Pick<LibraryBook, 'author' | 'catalog' | 'contentType'>): { author: string; href: string } | undefined {
  const author = book.author.replace(/^\s*作者\s*[:：]?\s*/, '').trim();
  if (!key(author) || author.length > 300 || /^(?:未知|未知作者|作者未知|作者未提供|暂无作者(?:信息)?|未提供|佚名|unknown|n\/a)$/i.test(author)) return;
  const section = book.contentType === 'comic' ? 'comic' : book.catalog?.kind === 'publication' ? 'publication' : 'web';
  return { author, href: `/library?${new URLSearchParams({ section, q: author.slice(0, 100), author })}` };
}

/** Search relevance is based on the returned title/author, never a source's unrelated recommendations. */
export function bookSearchResults(books: LibraryBook[], keyword: string, author = '', preferredAuthor = ''): LibraryBook[] {
  const expectedAuthor = authorKey(author);
  if (expectedAuthor) books = books.filter(book => authorKey(book.author) === expectedAuthor);
  if (!keyword.trim()) return books;
  const term = key(keyword), words = keyword.trim().split(/\s+/u).map(key).filter(Boolean);
  if (!term) return [];
  const rank = (book: LibraryBook): number => {
    const title = key(book.name), author = authorKey(book.author);
    if (title === term) return 0;
    if (author === term) return 1;
    if (words.length > 1 && words.every(word => title === word || author === word)) return 2;
    if (title.startsWith(term)) return 3;
    if (author.startsWith(term)) return 4;
    if (title.includes(term)) return 5;
    if (author.includes(term)) return 6;
    return words.length > 1 && words.every(word => title.includes(word) || author.includes(word)) ? 7 : -1;
  };
  const priority = authorKey(preferredAuthor);
  const sameAuthor = (book: LibraryBook) => Number(!!priority && authorKey(book.author) === priority);
  return books.map((book, order) => ({ book, order, rank: rank(book), authorRank: sameAuthor(book) }))
    .filter(row => row.rank >= 0).sort((a, b) => a.rank - b.rank || b.authorRank - a.authorRank || a.order - b.order).map(row => row.book);
}
