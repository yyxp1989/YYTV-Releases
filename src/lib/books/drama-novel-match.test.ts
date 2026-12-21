import { expect, it } from 'vitest';
import { indexedDramaNovels, linkedDramaNovel, listedDramaNovelAdaptations } from './drama-novel-catalog';
import { dramaNovelTitle, matchDramaNovels } from './drama-novel-match';
import type { LibraryBook } from './types';

const book = (name: string, author: string, intro: string): LibraryBook => ({
  id: name, name, author, intro, sourceId: 'sample', sourceName: 'sample',
  bookUrl: 'https://example.com/book', cover: '', kind: '', wordCount: '', latestChapter: '',
});

it('removes subtitles and season suffixes before looking up the main title', () => {
  for (const suffix of ['第三季', '（第 3 季）', '三季完结篇']) {
    expect(dramaNovelTitle('全球躲猫猫：我是林岁安' + suffix)).toBe('全球躲猫猫');
  }
  expect(dramaNovelTitle('持械入宋：第十一季')).toBe('持械入宋');
  expect(dramaNovelTitle('持械入宋第五季：新的故事')).toBe('持械入宋');
});

it('selects a unique exact main title and merges copies by book title and author', () => {
  const exact = book('持械入宋', '茶根儿', '');
  const partial = book('持械入宋传', '另一位作者', '');
  expect(matchDramaNovels('持械入宋', [
    { book: partial }, { book: exact }, { book: { ...exact, sourceId: 'duplicate' } },
    { book: book('白蛇传', '未匹配作者', '故事简介提到了持械入宋') },
  ])).toEqual({ automatic: exact, candidates: [exact, partial] });
});

it('keeps same-title candidates from different authors and never picks a related title automatically', () => {
  const exact = book('全球躲猫猫：林岁安的故事', '甲作者', '');
  const conflict = book('全球躲猫猫', '乙作者', '');
  const linked = book('全民躲猫猫：疯批美人她满级天眼', '油炸雪梨', '');
  expect(matchDramaNovels('全球躲猫猫', [
    { book: exact }, { book: conflict }, { book: linked, linked: true },
  ])).toEqual({ automatic: undefined, candidates: [exact, conflict, linked] });
  expect(matchDramaNovels('全球躲猫猫', [{ book: linked, linked: true }]))
    .toEqual({ automatic: undefined, candidates: [linked] });
});

it('parses only publisher book IDs linked to the requested short drama', () => {
  const series = '7697459724635098174', id = '7623686597409508376';
  const html = `<link rel="canonical" href="https://novelcatch.com/drama/${series}"><p data-drama-original><a href="/drama/market/originals/${id}">《全球死考》</a></p>`;
  expect(linkedDramaNovel(html, series)).toBe(id);
  expect(linkedDramaNovel(html, '123')).toBeUndefined();
  expect(linkedDramaNovel(html.replace('/drama/market/originals/', 'https://wrong.example/'), series)).toBeUndefined();
  expect(indexedDramaNovels(`<article><a href="/drama/market/originals/${id}">《全球死考》</a><a href="/drama/${series}"><div title="全球死考：刚下刑场你让我去考试">全球死考</div></a></article>`))
    .toEqual([{ id, title: '全球死考', dramas: [{ id: series, title: '全球死考：刚下刑场你让我去考试' }] }]);
});

it('reads exact drama IDs from the full adaptations table, ignoring recommendations', () => {
  const novel = '7616151491132279832', season = '7704532495357725721';
  const html = `<link rel="canonical" href="https://novelcatch.com/drama/market/originals/${novel}">
    <table aria-label="改编短剧列表"><tbody><tr><th><a href="/drama/${season}">持械入宋：第十一季</a></th></tr></tbody></table>
    <section aria-label="其他推荐"><a href="/drama/7700000000000000000">同名短剧</a></section>`;
  expect(listedDramaNovelAdaptations(html, novel)).toEqual([season]);
  expect(listedDramaNovelAdaptations(html, '7623686597409508376')).toBeUndefined();
});
