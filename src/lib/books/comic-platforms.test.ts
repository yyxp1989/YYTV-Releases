import { expect, it } from 'vitest';
import { mangaDexLocation, parseDCBook, parseDCRefs, parseMangaDexBoard, parseMangaDexBook } from './comic-platforms';
import { validBookCatalog, catalogVersionMatch } from './catalog-model';
const id = '829fc3a7-d4f4-42e9-9032-0917083f9e0d';
const record = { id, attributes: { originalLanguage: 'zh', title: { 'zh-ro': 'Shan Hai' }, altTitles: [{ zh: '山海图卷' }], contentRating: 'safe', status: 'completed', description: { zh: '原创漫画介绍' }, lastChapter: '20', tags: [] }, relationships: [{ type: 'author', attributes: { name: 'Lin (林川)' } }, { type: 'cover_art', attributes: { fileName: 'cover.jpg' } }] };
it('requests only safe titles and native follower ordering with correct original-language groups', () => {
  const opts = { board: 'comic-china', page: 2, category: '', channel: 'male' } as const, url = new URL(mangaDexLocation(opts));
  expect(url.searchParams.getAll('originalLanguage[]')).toEqual(['zh', 'zh-hk']); expect(url.searchParams.get('contentRating[]')).toBe('safe'); expect(url.searchParams.get('offset')).toBe('20'); expect(url.searchParams.get('order[followedCount]')).toBe('desc');
  const parsed = parseMangaDexBoard({ result: 'ok', total: 100, data: [record, { ...record, attributes: { ...record.attributes, originalLanguage: 'ko' } }, { ...record, attributes: { ...record.attributes, contentRating: 'pornographic' } }] }, opts);
  expect(parsed.items).toHaveLength(1); expect(parsed.items[0]).toMatchObject({ name: '山海图卷', author: '林川', contentType: 'comic', status: 'completed', intro: '原创漫画介绍', catalog: { provider: 'mangadex' } });
  expect(new URL(parsed.items[0].cover).hostname).toBe('uploads.mangadex.org');
  expect(() => parseMangaDexBook({ ...record, id: '../escape' })).toThrow();
  expect(() => parseMangaDexBook({ ...record, attributes: { ...record.attributes, contentRating: 'suggestive' } })).toThrow();
});
it('validates UUID references and confirms an exact MangaDex source identity without fuzzy title matching', () => {
  const book = parseMangaDexBook(record); expect(validBookCatalog(book.catalog)).toBe(true);
  expect(catalogVersionMatch(book, { ...book, author: '', bookUrl: `https://api.mangadex.org/manga/${id}?includes[]=cover_art` })).toBe('verified');
  expect(validBookCatalog({ ...book.catalog, itemId: 'abc' })).toBe(false);
  expect(catalogVersionMatch(book, { ...book, author: '', bookUrl: `https://api.mangadex.org.evil.test/manga/${id}` })).toBe(false);
});
it('reads DC native publishing selection and writers while excluding adult or unknown age ratings', () => {
  const refs = parseDCRefs('<a class="card-button" href="/comics/mountain-2026/mountain-2026-1"></a><a class="card-button" href="/comics/mountain-2026/mountain-2026-1"></a><a class="card-button" href="/comics/../../admin"></a>');
  expect(refs).toHaveLength(1); expect(validBookCatalog(refs[0])).toBe(true);
  const html = '<h1>Mountain #1</h1><meta property="og:description" content="An original mountain story"><img alt="Mountain #1" src="https://static.dc.com/fixture.jpg"><div><div aria-label="list-label">Writer:</div><div aria-label="list-values">Lin Chuan</div></div><div><div aria-label="list-label">Rated:</div><div aria-label="list-values">Teen</div></div>';
  expect(parseDCBook(html, refs[0])).toMatchObject({ name: 'Mountain #1', author: 'Lin Chuan', intro: 'An original mountain story', cover: 'https://static.dc.com/fixture.jpg', contentType: 'comic' });
  for (const rating of ['Mature', 'Unknown', '']) expect(() => parseDCBook(html.replace('Teen', rating), refs[0])).toThrow();
  expect(validBookCatalog({ ...refs[0], url: 'https://www.dc.com/comics/elsewhere/issue' })).toBe(false);
});
