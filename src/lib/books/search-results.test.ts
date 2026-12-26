import { expect, it } from 'vitest';
import { bookIdentity, mergeBooks } from './sources';
import { bookAuthorSearch, bookSearchResults } from './search-results';
import { originalNovelSearchHref, shortDramaDetailHref, verifiedOriginalNovel } from './original-novel-search';
import type { LibraryBook } from './types';

const book = (name: string, author = '测试作者', sourceId = 'first'): LibraryBook => ({ id: bookIdentity(name, author), name, author, sourceId, sourceName: sourceId, bookUrl: `https://search.example/${sourceId}/${encodeURIComponent(name)}`, cover: '', intro: '', kind: '', wordCount: '', latestChapter: '' });

it('puts the exact title first and filters unrelated source responses from the observed search', () => {
  const target = book('我有一剑', '青鸾峰上');
  const rows = [book('一剑至尊'), book('一剑镇天'), book('第一剑皇'), book('剑帝'), book('绝世剑神'), target, book('我有一剑破青天', '一只软泥怪'), book('江湖有一剑'), book('世界当有我一剑'), book('奶爸学园')];
  expect(bookSearchResults(rows, '我有一剑')).toEqual([target, rows[6]]);
  expect(target.author).toBe('青鸾峰上');
  expect(rows).toHaveLength(10); // Filtering must not mutate raw pages used for pagination.
});
it('keeps works matching an author while excluding similar titles by other authors', () => {
  const first = book('我有一剑', '青鸾峰上'), second = book('一剑独尊', '青鸾峰上');
  expect(bookSearchResults([book('我有一剑', '其他作者'), first, second, book('无关书')], '青鸾峰上')).toEqual([first, second]);
});
it.each(['我有一剑 青鸾峰上', '青鸾峰上 我有一剑', ' 我有一剑\n青鸾峰上 '])('requires both title and author terms for %s', query => {
  const target = book('我有一剑', '青鸾峰上');
  expect(bookSearchResults([book('我有一剑', '其他作者'), book('一剑独尊', '青鸾峰上'), target], query)).toEqual([target]);
});
it('normalizes brackets, punctuation, full-width letters and whitespace without changing book identities', () => {
  const rows = [book('《我有一剑》', '作者：青鸾峰上'), book('THE SWORD', 'A. B. Writer')];
  expect(bookSearchResults(rows, '《我有一剑》')).toEqual([rows[0]]);
  expect(bookSearchResults(rows, '青鸾峰上')).toEqual([rows[0]]);
  expect(bookSearchResults(rows, 'ＴＨＥ　ＳＷＯＲＤ')).toEqual([rows[1]]);
  expect(bookSearchResults(rows, 'a b writer')).toEqual([rows[1]]);
});
it('preserves distinct same-title authors and existing source alternatives without rewriting metadata', () => {
  const original = book('我有一剑', '青鸾峰上'), alternate = book('我有一剑', '青鸾峰上', 'second'), different = book('我有一剑', '另一作者');
  const merged = mergeBooks([different, original, alternate]), before = JSON.stringify(merged);
  const results = bookSearchResults(merged, '我有一剑');
  expect(results.map(b => b.author)).toEqual(['另一作者', '青鸾峰上']);
  expect(results[1].alternatives).toHaveLength(2);
  expect(JSON.stringify(merged)).toBe(before);
});
it('respects source priority within the same relevance and reranks a later exact-title page', () => {
  const first = book('我有一剑，来自人间', '甲'), second = book('我有一剑破青天', '乙'), exact = book('我有一剑', '青鸾峰上');
  expect(bookSearchResults([first, second], '我有一剑')).toEqual([first, second]);
  expect(bookSearchResults([first, second, exact], '我有一剑')).toEqual([exact, first, second]);
});

it('preserves the exact short-drama edition in an original novel search link', () => {
  const seriesId = '7706470859786964030';
  const novel = { title: '星际长生：活得够久就能称霸宇宙', author: '月非是月' };
  const url = new URL(originalNovelSearchHref(novel, seriesId), 'https://libretv.localhost');
  expect(shortDramaDetailHref(url.searchParams.get('fromDrama'))).toBe(`/short-drama?detail=${seriesId}`);
  expect(shortDramaDetailHref('//example.com')).toBeUndefined();
  expect(new URL(originalNovelSearchHref(novel, '12?resume=34'), url).searchParams.has('fromDrama')).toBe(false);
});
it('ignores descriptions and chapter labels when matching a query', () => {
  const irrelevant = { ...book('无关书'), intro: '推荐阅读我有一剑', latestChapter: '广告：我有一剑' };
  expect(bookSearchResults([irrelevant], '我有一剑')).toEqual([]);
});
it('leaves discovery order alone and rejects punctuation-only or absent matches', () => {
  const rows = [book('甲书'), book('乙书')];
  expect(bookSearchResults(rows, ' ')).toBe(rows);
  expect(bookSearchResults(rows, '《》')).toEqual([]);
  expect(bookSearchResults(rows, '不存在的作品')).toEqual([]);
});
it('links a detail author to an author-only query without inheriting a source, genre or shelf restriction', () => {
  const author = bookAuthorSearch(book('我有一剑', ' 作者：青鸾峰上 '))!;
  const url = new URL(author.href, 'https://libretv.localhost');
  expect(url.pathname).toBe('/library');
  expect(Object.fromEntries(url.searchParams)).toEqual({ section: 'web', q: '青鸾峰上', author: '青鸾峰上' });
});
it('matches actual author signatures for author links, excluding title-only hits and similar pen names', () => {
  const target = book('我有一剑', '青鸾峰上'), another = book('一剑独尊', '作者：青鸾峰上');
  const rows = [book('青鸾峰上', '别的作者'), book('无关作品', '青鸾峰上粉丝'), target, another];
  const search = new URL(bookAuthorSearch(target)!.href, 'https://libretv.localhost');
  expect(bookSearchResults(rows, search.searchParams.get('q')!, search.searchParams.get('author')!)).toEqual([target, another]);
});
it('routes comic authors to comic sources and publication authors to publication searches', () => {
  const comic = { ...book('测试漫画', '漫画作者'), contentType: 'comic' as const };
  const publication = { ...book('出版图书', '出版作者'), catalog: { provider: 'douban' as const, kind: 'publication' as const, itemId: '123', url: 'https://book.douban.com/subject/123/' } };
  expect(new URL(bookAuthorSearch(comic)!.href, 'https://libretv.localhost').searchParams.get('section')).toBe('comic');
  expect(new URL(bookAuthorSearch(publication)!.href, 'https://libretv.localhost').searchParams.get('section')).toBe('publication');
});
it.each(['', ' ', '作者未提供', '未知作者', '佚名', 'unknown'])('does not generate an author query for the placeholder %j', author => {
  expect(bookAuthorSearch(book('作品', author))).toBeUndefined();
});
it('encodes author text as a single query value', () => {
  const author = 'A & B#作者', result = new URL(bookAuthorSearch(book('作品', author))!.href, 'https://libretv.localhost');
  expect(result.searchParams.get('author')).toBe(author); expect(result.hash).toBe(''); expect([...result.searchParams.keys()]).toEqual(['section', 'q', 'author']);
});
it('keeps a long author signature intact while respecting the search keyword limit', () => {
  const author = 'A'.repeat(140), target = book('作品', author), query = new URL(bookAuthorSearch(target)!.href, 'https://libretv.localhost');
  expect(query.searchParams.get('q')).toHaveLength(100); expect(query.searchParams.get('author')).toBe(author);
  expect(bookSearchResults([target, book('无关作品', 'A'.repeat(100))], query.searchParams.get('q')!, query.searchParams.get('author')!)).toEqual([target]);
});
it('prioritizes the original author among equal title matches without losing other reading results', () => {
  const title = '持械入宋', expected = book(title, '作者：茶根儿'), sameName = book(title, '另一位作者');
  const noAuthor = book(title, ''), unrelated = book('另一本书', '茶根儿');
  expect(bookSearchResults([sameName, noAuthor, unrelated, expected], title, '', '茶根儿')).toEqual([expected, sameName, noAuthor]);
});

it('opens text search with the canonical title and pins only the corresponding verified novel', () => {
  const novel = { title: '全民躲猫猫：疯批美人她满级天眼', author: '油炸雪梨', fanqieId: '7615645509008493593' };
  const url = new URL(originalNovelSearchHref(novel), 'https://libretv.localhost');
  expect(url.pathname).toBe('/library');
  expect(url.searchParams.get('section')).toBe('web');
  expect(url.searchParams.get('preferAuthor')).toBe(novel.author);
  expect(verifiedOriginalNovel(url.searchParams.get('original'), url.searchParams.get('q')!)).toMatchObject(novel);
  expect(verifiedOriginalNovel(novel.fanqieId, '另一本书')).toBeUndefined();
  expect(verifiedOriginalNovel('9999', novel.title)).toBeUndefined();
  const searchOnly = new URL(originalNovelSearchHref({ title: '甲 & 乙 #原著' }), 'https://libretv.localhost');
  expect(Object.fromEntries(searchOnly.searchParams)).toEqual({ section: 'web', q: '甲 & 乙 #原著' });
});
