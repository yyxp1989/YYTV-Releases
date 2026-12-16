import { load } from 'cheerio';
import { asCatalogBook, BOOK_BOARDS, type BookBoardOptions, type BookBoardResponse } from './catalog-model';
import { object } from './sources';
import type { BookCatalogRef, LibraryBook } from './types';
const genres: Record<string, string> = { Action: '动作', Adventure: '冒险', Comedy: '搞笑', Drama: '剧情', Fantasy: '奇幻', Horror: '恐怖', Mystery: '悬疑', Romance: '恋爱', 'Sci-Fi': '科幻', 'Slice of Life': '日常', Sports: '运动', Supernatural: '超自然', Thriller: '惊悚', Historical: '历史', 'School Life': '校园', Psychological: '心理', 'Martial Arts': '武侠', Isekai: '异世界', Mecha: '机甲', Magic: '魔法', Music: '音乐', Medical: '医学', Tragedy: '悲剧' };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const local = (value: unknown) => { const v = object(value) ? value : {}; return text(v.zh) || text(v['zh-hk']) || text(v.en) || text(v.ja) || text(Object.values(v).find(x => typeof x === 'string')); };
export function mangaDexLocation(opts: BookBoardOptions): string {
  const url = new URL('https://api.mangadex.org/manga');
  url.search = new URLSearchParams({ limit: '20', offset: String((opts.page - 1) * 20), 'contentRating[]': 'safe', 'order[followedCount]': 'desc' }).toString();
  for (const type of ['cover_art', 'author']) url.searchParams.append('includes[]', type);
  const languages = opts.board === 'comic-japan' ? ['ja'] : opts.board === 'comic-china' ? ['zh', 'zh-hk'] : opts.board === 'comic-korea' ? ['ko'] : opts.board === 'comic-completed' ? [] : null;
  if (!languages || opts.category || opts.channel !== 'male') throw new Error('漫画推荐筛选参数无效');
  for (const language of languages) url.searchParams.append('originalLanguage[]', language);
  if (opts.board === 'comic-completed') url.searchParams.set('status[]', 'completed');
  return url.href;
}
export function mangaDexDetailLocation(id: string): string {
  if (!uuid.test(id)) throw new Error('漫画条目无效');
  return `https://api.mangadex.org/manga/${id}?includes[]=cover_art&includes[]=author`;
}
export function parseMangaDexBook(value: unknown): LibraryBook {
  if (!object(value) || !uuid.test(text(value.id)) || !object(value.attributes) || value.attributes.contentRating !== 'safe') throw new Error('漫画资料暂不可用');
  const a = value.attributes, titles = [a.title, ...(Array.isArray(a.altTitles) ? a.altTitles : [])].filter(object);
  const name = titles.map(t => text(t.zh) || text(t['zh-hk'])).find(Boolean) || local(a.title);
  if (!name) throw new Error('漫画书名暂未取得');
  const relationships = (Array.isArray(value.relationships) ? value.relationships : []).filter(object), authors = relationships.filter(r => r.type === 'author' && object(r.attributes)).map(r => text((r.attributes as Record<string, unknown>).name));
  const author = authors.map(s => s.match(/[（(]([^()（）]*[\u3400-\u9fff][^()（）]*)[)）]/)?.[1] || s).filter(Boolean).join(',');
  const filename = text((relationships.find(r => r.type === 'cover_art' && object(r.attributes))?.attributes as Record<string, unknown> | undefined)?.fileName);
  const ref: BookCatalogRef = { provider: 'mangadex', itemId: text(value.id), kind: 'comic', url: `https://mangadex.org/title/${value.id}`, metric: 'MangaDex 收藏热度' };
  return asCatalogBook(name, author, ref, { cover: /^[\w.-]{1,200}$/.test(filename) ? `https://uploads.mangadex.org/covers/${value.id}/${filename}.512.jpg` : '', intro: local(a.description).slice(0, 16000), kind: (Array.isArray(a.tags) ? a.tags : []).filter(object).map(tag => object(tag.attributes) ? local(tag.attributes.name) : '').filter(Boolean).map(name => genres[name] || name).slice(0, 8).join(' / '), latestChapter: text(a.lastChapter) ? `第 ${a.lastChapter} 话` : '', ...(a.status === 'completed' || a.status === 'ongoing' ? { status: a.status } : {}) });
}
export function parseMangaDexBoard(payload: unknown, opts: BookBoardOptions): BookBoardResponse {
  const url = mangaDexLocation(opts);
  if (!object(payload) || payload.result !== 'ok' || !Array.isArray(payload.data)) throw new Error('MangaDex 推荐暂不可用');
  const items = payload.data.filter(row => object(row) && object(row.attributes) && (opts.board === 'comic-completed' ? row.attributes.status === 'completed' : (opts.board === 'comic-japan' ? ['ja'] : opts.board === 'comic-china' ? ['zh', 'zh-hk'] : ['ko']).includes(text(row.attributes.originalLanguage)))).flatMap(row => { try { return [parseMangaDexBook(row)]; } catch { return []; } });
  return { items, hasMore: opts.page < 10 && payload.data.length === 20 && Number(payload.total) > opts.page * 20, title: BOOK_BOARDS[opts.board].description, url, fetchedAt: Date.now(), categories: [], category: '' };
}
/** DC's official publishing selection is not a popularity chart; keep its display order. */
export function parseDCRefs(html: string): BookCatalogRef[] {
  const $ = load(html), seen = new Set<string>(), refs: BookCatalogRef[] = [];
  $('a.card-button[href^="/comics/"]').each((_, node) => {
    const id = $(node).attr('href')?.match(/^\/comics\/([a-z0-9-]{1,160}\/[a-z0-9-]{1,180})$/)?.[1];
    if (id && !seen.has(id)) { seen.add(id); refs.push({ provider: 'dc', itemId: id, kind: 'comic', url: `https://www.dc.com/comics/${id}`, metric: 'DC 近期出版' }); }
  });
  if (!refs.length) throw new Error('欧美精选暂时无法读取'); return refs.slice(0, 40);
}
export function parseDCBook(html: string, ref: BookCatalogRef): LibraryBook {
  const $ = load(html), field = (key: string) => $('[aria-label="list-label"]').filter((_, node) => $(node).text().trim() === key + ':').first().parent().find('[aria-label="list-values"]').text().replace(/\s+/g, ' ').trim();
  const name = $('h1').first().text().trim(), author = field('Writer'), rating = field('Rated');
  if (!name || !author || !['Everyone', 'All Ages', 'Teen', 'Teen Plus'].includes(rating)) throw new Error('该作品的普通漫画资料暂未确认');
  const cover = $('img').filter((_, node) => $(node).attr('alt') === name && ($(node).attr('src') || '').startsWith('https://static.dc.com/')).first().attr('src') || '';
  return asCatalogBook(name, author, ref, { cover: cover.replace(/\?w=\d+$/, '?w=640'), intro: $('meta[property="og:description"]').attr('content')?.slice(0, 16000) || '', kind: '欧美漫画', latestChapter: '', catalog: ref });
}
