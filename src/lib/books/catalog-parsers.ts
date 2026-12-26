import { load } from 'cheerio';
import { asCatalogBook, type BookBoardOptions, type BookBoardResponse } from './catalog-model';
import { object, publicBookUrl } from './sources';
import type { BookCatalogRef, LibraryBook } from './types';
import { qidianPageData, qidianStatus } from './qidian-catalog';

const text = (s: unknown, max = 12000) => typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const plain = (s: string) => text(load(s).text());
const serialStatus = (value: string) => /完结|完本|已完成/.test(value) ? 'completed' as const : /连载|更新中/.test(value) ? 'ongoing' as const : undefined;
/** Parse data only; never execute a provider's scripts, including SSR assignments. */
export function embeddedBookData(html: string, marker: string): Record<string, unknown> {
  const start = html.indexOf(marker); if (start < 0) return {};
  const at = html.indexOf('{', start + marker.length); if (at < 0 || at - start > 100) return {};
  let depth = 0, quote = '', escaped = false, json = '';
  for (let i = at; i < html.length; i++) {
    const ch = html[i];
    if (quote) { json += ch; if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === quote) quote = ''; continue; }
    if (ch === '"') quote = ch;
    else if (html.slice(i, i + 9) === 'undefined') { json += 'null'; i += 8; continue; }
    if (ch === '{') depth++; if (ch === '}') depth--; json += ch;
    if (!depth) { try { const value: unknown = JSON.parse(json); return object(value) ? value : {}; } catch { return {}; } }
  }
  return {};
}
export function fanqieCategories(html: string, channel: 'male' | 'female') {
  const data = embeddedBookData(html, '"rank":'), groups = data.rankCategoryTypeList;
  return object(groups) && Array.isArray(groups[channel]) ? groups[channel].filter(v => object(v) && /^\d{1,6}$/.test(String(v.id)) && typeof v.name === 'string').map(v => ({ id: String(v.id), title: text(v.name, 100) })) : [];
}
export function parseFanqieDetail(html: string, ref: BookCatalogRef): LibraryBook {
  const data = embeddedBookData(html, '"page":'), $ = load(html);
  if (String(data.bookId) !== ref.itemId || !text(data.bookName) || !text(data.author) || /[\ue000-\uf8ff]/u.test(String(data.bookName) + String(data.author))) throw new Error('番茄书籍资料暂时无法解析');
  const kinds = $('.info-label span').map((_, el) => $(el).text().trim()).get().filter(v => !/连载|完结/.test(v));
  return asCatalogBook(text(data.bookName, 300), text(data.author, 300), ref, { cover: publicBookUrl(data.thumbUri, ref.url), intro: text(data.abstract), kind: kinds.join(' / '), wordCount: data.wordNumber ? `${data.wordNumber} 字` : '', latestChapter: text(data.lastChapterTitle, 500), status: serialStatus($('.info-label').text()) });
}
export function parseJinjiangBoard(html: string, url: string, requested = ''): { items: LibraryBook[]; title: string; categories: { id: string; title: string }[]; category: string } {
  const $ = load(html), items: LibraryBook[] = [], categories: { id: string; title: string }[] = []; let category = '';
  $('tr').each((_, row) => {
    const el = $(row), cells = el.children('td'), link = el.find('a[href*="onebook.php?novelid="]').first(), id = link.attr('href')?.match(/novelid=(\d+)/)?.[1], rank = Number(cells.eq(0).text().trim());
    if (!id || !rank || !Number.isInteger(rank)) return;
    const name = text(link.text(), 300), author = text(el.find('a[href*="oneauthor.php"]').first().text(), 300); if (!name || !author) return;
    const ref: BookCatalogRef = { provider: 'jinjiang', itemId: id, kind: 'web', url: `https://www.jjwxc.net/onebook.php?novelid=${id}`, rank, metric: /收入/.test($('title').text()) ? '收入金榜' : /完结金榜/.test($('title').text()) ? '完结金榜' : `作品积分 ${text(cells.eq(6).text(), 60)}` };
    items.push(asCatalogBook(name, author, ref, { intro: plain(link.attr('rel') || ''), kind: text(cells.eq(3).text(), 300), wordCount: `${text(cells.eq(5).text(), 40)} 字`, status: /完结/.test(cells.eq(4).text()) ? 'completed' : 'ongoing' }));
  });
  if (!items.length) {
    // Gold charts are separate genre columns, not a global ranking. Keep one native column.
    const columns = $('.box_06').filter((_, el) => !!$(el).children('h5').length && !!$(el).find('ul.list_01 a[href*="novelid="]').length);
    columns.each((i, el) => { categories.push({ id: `c${i}`, title: text($(el).children('h5').text(), 100) }); });
    category = requested || categories[0]?.id || '';
    const index = categories.findIndex(c => c.id === category); if (index < 0) throw new Error('该晋江分类暂不可用，请重新选择');
    columns.eq(index).find('ul.list_01 > li').each((i, row) => {
      const el = $(row), link = el.find('a[href*="onebook.php?novelid="]').first(), id = link.attr('href')?.match(/novelid=(\d+)/)?.[1], author = text(el.find('a[href*="oneauthor.php"]').first().text(), 300), name = text(link.attr('title') || link.text(), 300); if (!id || !name || !author) return;
      const ref: BookCatalogRef = { provider: 'jinjiang', itemId: id, kind: 'web', url: `https://www.jjwxc.net/onebook.php?novelid=${id}`, rank: i + 1, metric: `${categories[index].title} · ${/完结金榜/.test($('title').text()) ? '完结金榜' : '收入金榜'}` };
      items.push(asCatalogBook(name, author, ref, { kind: categories[index].title, ...(/完结金榜/.test($('title').text()) ? { status: 'completed' as const } : {}) }));
    });
  }
  if (!items.length) throw new Error('晋江榜单暂时无法读取，请稍后重试');
  return { items: [...new Map(items.map(b => [b.catalog!.itemId, b])).values()], title: text($('title').text().replace(/晋江文学城|\[|\]|_.*$/g, '')) || new URL(url).hostname, categories, category };
}
export function parseJinjiangDetail(html: string, ref: BookCatalogRef): LibraryBook {
  const $ = load(html), title = $('title').text(), name = title.match(/《(.+?)》/)?.[1], author = $('meta[name="Author"]').attr('content');
  if (!name || !author) throw new Error('晋江书籍资料暂时无法读取');
  return asCatalogBook(text(name, 300), text(author, 300), ref, { cover: publicBookUrl($('img.noveldefaultimage').attr('src') || $('img[itemprop="image"]').attr('src'), ref.url), intro: text($('#novelintro').text()), kind: text($('[itemprop="genre"]').text(), 300), status: serialStatus($('[itemprop="updataStatus"]').text()), latestChapter: text($('[itemprop="chapter"] [itemprop="headline"]').last().text().replace(/\s*\[VIP\]\s*$/i, ''), 500), wordCount: text($('[itemprop="wordCount"]').first().text(), 100) });
}
export function parseQidianBoard(html: string, opts: BookBoardOptions): Pick<BookBoardResponse, 'items' | 'title' | 'hasMore'> {
  const $ = load(html), items: LibraryBook[] = [];
  $('.book-img-text li').each((i, row) => {
    const el = $(row), link = el.find('.book-mid-info h2 a').first(), href = link.attr('href') || '', id = href.match(/\/book\/(\d+)/)?.[1], name = text(link.text(), 300), author = text(el.find('.author .name').first().text(), 300); if (!id || !name || !author) return;
    const rank = Number(el.find('.num-box').first().text()) || (opts.page - 1) * 20 + i + 1;
    const ref: BookCatalogRef = { provider: 'qidian', itemId: id, kind: 'web', url: `https://www.qidian.com/book/${id}/`, rank, metric: opts.board === 'qidian-sales' ? '畅销榜' : '月票榜' };
    items.push(asCatalogBook(name, author, ref, { cover: publicBookUrl(el.find('.book-img-box img').attr('src'), 'https://www.qidian.com/'), intro: text(el.find('.intro').text()), kind: text(el.find('.author a:not(.name)').map((_, a) => $(a).text()).get().join(' / '), 300), latestChapter: text(el.find('.update a').last().text(), 500) }));
  });
  if (!items.length) throw new Error('起点榜单当前需要网站验证或暂时无法读取');
  return { items, title: opts.board === 'qidian-sales' ? '起点畅销榜' : '起点月票榜', hasMore: opts.page < 10 && !!$('a.lbf-pagination-next:not(.lbf-pagination-disabled)').length };
}
export function parseQidianDetail(html: string, ref: BookCatalogRef): LibraryBook {
  if (html.includes('vite-plugin-ssr_pageContext')) {
    const info = qidianPageData(html).bookInfo;
    if (!object(info) || String(info.bookId) !== ref.itemId || !text(info.bookName) || !text(info.authorName)) throw new Error('起点书籍资料暂时无法读取');
    return asCatalogBook(text(info.bookName, 300), text(info.authorName, 300), ref, { cover: publicBookUrl(`https://bookcover.yuewen.com/qdbimg/349573/${ref.itemId}/180`, ref.url), intro: text(info.desc), kind: [text(info.chanName, 100), text(info.subCateName, 100)].filter(Boolean).join(' / '), wordCount: text(info.showWordsCnt, 100), status: qidianStatus(info.actionStatus || info.bookStatus), latestChapter: text(info.updChapterName, 500) });
  }
  const $ = load(html), name = text($('.book-info h1 em').text() || $('meta[property="og:novel:book_name"]').attr('content'), 300), author = text($('.book-info .writer').text() || $('meta[property="og:novel:author"]').attr('content'), 300);
  if (!name || !author) throw new Error('起点书籍资料暂时无法读取');
  return asCatalogBook(name, author, ref, { cover: publicBookUrl($('.book-img img').attr('src') || $('meta[property="og:image"]').attr('content'), ref.url), intro: text($('.book-intro').text()), kind: text($('.book-info .tag').text(), 300), status: serialStatus($('meta[property="og:novel:status"]').attr('content') || $('.book-info .tag').text()), latestChapter: text($('meta[property="og:novel:latest_chapter_name"]').attr('content'), 500) });
}
function publicationLine(line: string) {
  const parts = line.split(/\s+\/\s+/).map(s => s.trim()), date = parts.findIndex(p => /^(?:18|19|20)\d{2}(?:[-年.]|$)/.test(p));
  const publisher = parts.find(p => /出版社|出版公司|出版集团|书局|书店/.test(p));
  return { author: parts[0] || '', publisher, publishedAt: date >= 0 ? parts[date] : undefined };
}
export function parseDoubanBoard(html: string, opts: BookBoardOptions, url: string): Pick<BookBoardResponse, 'items' | 'title' | 'hasMore'> {
  const $ = load(html), top = opts.board === 'douban-top', items: LibraryBook[] = [];
  $(top ? 'tr.item' : 'li.media, li.chart-dashed, .chart-dashed li').each((i, row) => {
    const el = $(row), link = el.find(top ? '.pl2 a[href*="/subject/"]' : 'h2 a[href*="/subject/"]').first(), href = link.attr('href'), id = href?.match(/\/subject\/(\d+)\//)?.[1]; if (!id) return;
    const name = text(link.attr('title') || link.text(), 300), line = text(el.find(top ? 'p.pl' : '.subject-abstract').first().text()), meta = publicationLine(line), rating = Number(el.find(top ? '.rating_nums' : '.subject-rating .font-small').first().text()), rank = Number(el.find('.rank-info strong').text()) || (opts.page - 1) * 25 + i + 1;
    if (!name || !meta.author) return;
    const ref: BookCatalogRef = { provider: 'douban', itemId: id, kind: 'publication', url: `https://book.douban.com/subject/${id}/`, ...meta, ...(rating > 0 && rating <= 10 ? { rating } : {}), rank };
    items.push(asCatalogBook(name, meta.author, ref, { cover: publicBookUrl(el.find('img').first().attr('src'), url), intro: text(el.find('.inq').text()), kind: text(el.find('.subject-tags .tag').first().text()) || (top ? '出版图书' : ''), status: 'completed' }));
  });
  if (!items.length) throw new Error('豆瓣图书榜单暂时无法读取，请稍后重试');
  return { items, title: text($('h1').first().text()) || '豆瓣图书', hasMore: opts.page < 10 && !!$('.paginator .next a, .pagination .next a').length };
}
export function parseDoubanDetail(html: string, ref: BookCatalogRef): LibraryBook {
  const $ = load(html), name = text($('h1 [property="v:itemreviewed"]').text() || $('h1').first().text(), 300), info = $('#info').text().replace(/\s+/g, ' ');
  const field = (label: string) => info.match(new RegExp(`(?:^| )${label}[:：]\\s*(.*?)(?= [^ :：]{1,10}[:：]|$)`))?.[1]?.trim();
  const author = field('作者')?.split(/\s*\/\s*/)[0] || ''; if (!name || !author) throw new Error('豆瓣书籍资料暂时无法读取');
  const rating = Number($('#interest_sectl .rating_num').text()), enriched: BookCatalogRef = { ...ref, isbn: field('ISBN')?.match(/[\dXx-]{10,20}/)?.[0], publisher: field('出版社'), publishedAt: field('出版年'), translator: field('译者'), ...(rating > 0 && rating <= 10 ? { rating } : {}) };
  return asCatalogBook(name, author, enriched, { cover: publicBookUrl($('#mainpic img').attr('src'), ref.url), intro: text($('#link-report .intro').last().text() || $('.related_info .intro').first().text()), kind: '出版图书', status: 'completed', isbn: enriched.isbn, publisher: enriched.publisher, translator: enriched.translator });
}
