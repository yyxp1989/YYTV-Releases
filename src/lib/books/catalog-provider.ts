import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { fetchUpstream } from '../fetch-utils';
import { BOOK_BOARDS, validBookCatalog, type BookBoardOptions, type BookBoardResponse } from './catalog-model';
import { fanqieCategories, parseDoubanBoard, parseDoubanDetail, parseFanqieDetail, parseJinjiangBoard, parseJinjiangDetail, parseQidianDetail } from './catalog-parsers';
import { parseQidianRecords, qidianBoardLocation, qidianPageData } from './qidian-catalog';
import { object } from './sources';
import type { BookCatalogRef, LibraryBook } from './types';
import { mangaDexDetailLocation, mangaDexLocation, parseDCBook, parseDCRefs, parseMangaDexBoard, parseMangaDexBook } from './comic-platforms';
import { comicBoardLocation, parseComicBoard, parseComicDetail, parseNewComicRefs } from './comic-catalog';
import { parseZonghengBoard, parseZonghengDetail, zonghengBoardLocation } from './zongheng-catalog';
import { boundedCacheJSON, CACHE_MAINTENANCE_MS, RECOMMENDATION_CACHE_BYTES } from '../cache-budget';
import { indexedDramaNovels, linkedDramaNovel, listedDramaNovelAdaptations } from './drama-novel-catalog';
import { sameNovelMainTitle } from './drama-novel-match';

const HOUR = 3600000, DAY = 24 * HOUR, MAX_HTML = 4 * 1024 * 1024;
type Cached = { at: number; ttl: number; value: unknown };
const cache = new Map<string, Cached>(), inFlight = new Map<string, Promise<unknown>>(), failures = new Map<string, number>();
let initialized: Promise<void> | undefined, saving = Promise.resolve(), active = 0;
const waiters: (() => void)[] = [];
const root = () => path.join(process.env.LIBRETV_METADATA_DIR || path.join(os.homedir(), '.cache', 'libretv', 'metadata'), 'books');
async function init() {
  initialized ??= (async () => {
    try { const file = path.join(root(), 'catalog-v1.json'); if ((await fs.stat(file)).size <= RECOMMENDATION_CACHE_BYTES.books) { const data: unknown = JSON.parse(await fs.readFile(file, 'utf8')); if (object(data)) for (const [k, entry] of Object.entries(data).slice(-500)) if (object(entry) && typeof entry.at === 'number' && typeof entry.ttl === 'number' && entry.at + 14 * DAY > Date.now()) cache.set(k, entry as Cached); } } catch { /* Disposable recommendation cache; never touches library databases. */ }
    await persist();
    setInterval(() => { void persist(); }, CACHE_MAINTENANCE_MS).unref();
  })(); return initialized;
}
async function persist() {
  saving = saving.catch(() => {}).then(async () => { await fs.mkdir(root(), { recursive: true }); const file = path.join(root(), 'catalog-v1.json'); const json = boundedCacheJSON(cache, { maxBytes: RECOMMENDATION_CACHE_BYTES.books, maxEntries: 500, retain: e => Number.isFinite(e.at) && Number.isFinite(e.ttl) && e.ttl > 0 && e.at + 14 * DAY > Date.now(), time: e => e.at }); await fs.writeFile(file + '.part', json); await fs.rename(file + '.part', file); });
  await saving.catch(() => {});
}
async function remember<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  await init(); const prior = cache.get(key); if (prior && prior.at + ttl > Date.now()) return prior.value as T;
  const running = inFlight.get(key); if (running) return running as Promise<T>;
  if ((failures.get(key) || 0) > Date.now()) throw new Error('来源暂时无法读取，请稍后重试');
  const work = fn().then(value => { cache.set(key, { at: Date.now(), ttl, value }); while (cache.size > 500) cache.delete(cache.keys().next().value!); failures.delete(key); return value; }).catch(error => { failures.set(key, Date.now() + 60000); while (failures.size > 300) failures.delete(failures.keys().next().value!); throw error; }).finally(() => inFlight.delete(key));
  inFlight.set(key, work); return work;
}
async function readProvider(url: string, options: { headers?: Record<string, string>; onHeaders?: (headers: Headers) => void; method?: 'POST'; body?: string } = {}): Promise<string> {
  if (active < 3) active++; else { if (waiters.length >= 60) throw new Error('图书服务忙，请稍后重试'); await new Promise<void>(resolve => waiters.push(resolve)); }
  try {
    const upstream = new URL(url);
    // MangaDex is a JSON API. Identify the application instead of sending browser navigation headers.
    const headers: Record<string, string> = upstream.origin === 'https://api.mangadex.org'
      ? { 'User-Agent': `YYTV/${process.env.APP_VERSION || 'dev'}`, Accept: 'application/json' }
      : { 'User-Agent': 'Mozilla/5.0', ...(upstream.hostname === 'm.qidian.com' ? {} : { Referer: upstream.origin + '/' }), ...options.headers };
    const res = await fetchUpstream(url, { timeoutMs: 12000, cache: 'no-store', ...(options.method ? { method: options.method, body: options.body } : {}), headers });
    if (!res.ok || res.status === 202) { await res.body?.cancel().catch(() => {}); throw new Error('来源暂时拒绝访问或要求验证，请稍后重试'); }
    options.onHeaders?.(res.headers);
    if (Number(res.headers.get('content-length')) > MAX_HTML) { await res.body?.cancel().catch(() => {}); throw new Error('来源响应过大'); }
    const reader = res.body?.getReader(); if (!reader) throw new Error('来源未返回数据'); const chunks: Uint8Array[] = []; let size = 0;
    try { while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > MAX_HTML) throw new Error('来源响应过大'); chunks.push(part.value); } } finally { await reader.cancel().catch(() => {}); }
    const bytes = Buffer.concat(chunks), head = bytes.subarray(0, 1500).toString(), charset = res.headers.get('content-type')?.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1] || head.match(/charset\s*=\s*["']?([^;\s"'>]+)/i)?.[1] || 'utf-8';
    return new TextDecoder(charset).decode(bytes);
  } finally { const next = waiters.shift(); if (next) next(); else active--; }
}

export async function fetchDramaNovelCandidates(seriesId: string, main: string) {
  const site = 'https://novelcatch.com';
  const [detail, index] = await Promise.allSettled([
    remember(`drama-novel-link:${seriesId}`, DAY, async () => {
      const html = await readProvider(`${site}/drama/${seriesId}`);
      return linkedDramaNovel(html, seriesId) ?? null;
    }),
    remember('drama-novel-index:v1', HOUR, async () => {
      const entries = indexedDramaNovels(await readProvider(`${site}/drama/market/originals`));
      if (!entries.length) throw new Error('原著目录没有返回条目');
      return entries;
    }),
  ]);
  const knownId = detail.status === 'fulfilled' ? detail.value : null;
  if (detail.status === 'rejected' && index.status === 'rejected') throw detail.reason;
  const entries = index.status === 'fulfilled' ? index.value : [];
  const linked = entries.filter(entry => entry.dramas.some(drama => drama.id === seriesId)).map(entry => entry.id);
  const similar = entries.filter(entry => sameNovelMainTitle(main, entry.title)
    || entry.dramas.some(drama => sameNovelMainTitle(main, drama.title))).map(entry => entry.id);
  const links = new Set([...(knownId ? [knownId] : []), ...linked]);
  const ids = [...new Set([...links, ...similar])].slice(0, 4);
  if (!links.size) {
    // The index previews only a few adaptations per book. Check the complete
    // adaptation list for the exact drama ID before falling back to plot matching.
    const reverse = await Promise.allSettled(ids.map(id => remember(`drama-novel-adaptations:${id}`, DAY, async () => {
      const html = await readProvider(`${site}/drama/market/originals/${id}`);
      const series = listedDramaNovelAdaptations(html, id);
      if (!series) throw new Error('原著改编列表暂不可用');
      return series;
    })));
    reverse.forEach((result, i) => {
      if (result.status === 'fulfilled' && result.value.includes(seriesId)) links.add(ids[i]);
    });
  }
  const data = await Promise.allSettled(ids.map(itemId => fetchBookCatalogDetail({
    provider: 'fanqie', kind: 'web', itemId, url: `https://fanqienovel.com/page/${itemId}`,
  })));
  return data.flatMap(result => result.status === 'fulfilled'
    ? [{ book: result.value, linked: links.size === 1 && links.has(result.value.catalog!.itemId) }] : []);
}
// Anonymous CSRF sessions live only in memory; never export or persist cookies with catalog metadata.
const qidianSessions = new Map<string, { token: string; at: number }>(), qidianSessionLoads = new Map<string, Promise<string>>();
async function qidianPage(url: string) {
  const prior = qidianSessionLoads.get(url); if (prior) return prior;
  let token: string | undefined;
  const work = readProvider(url, { onHeaders: headers => {
    // Next's fetch cache may combine Set-Cookie headers. Ignore all unrelated cookies.
    token = headers.get('set-cookie')?.match(/(?:^|,\s*)_csrfToken=([a-zA-Z0-9]{1,200})(?:;|$)/)?.[1];
  } }).then(html => {
    qidianPageData(html);
    // The official anonymous client creates a 40-character token when none was issued.
    // This is double-submit CSRF, not a login session or a verification challenge answer.
    qidianSessions.set(url, { token: token || randomBytes(20).toString('hex'), at: Date.now() });
    while (qidianSessions.size > 40) qidianSessions.delete(qidianSessions.keys().next().value!);
    return html;
  }).finally(() => qidianSessionLoads.delete(url));
  qidianSessionLoads.set(url, work); return work;
}
async function readQidianBoard(opts: BookBoardOptions) {
  const location = qidianBoardLocation(opts); let data: unknown;
  if (opts.page === 1) {
    const page = qidianPageData(await qidianPage(location.url));
    data = opts.board === 'qidian-category' ? page.list : page;
  } else {
    let session = qidianSessions.get(location.url);
    if (!session || session.at + 10 * 60000 < Date.now()) { qidianPageData(await qidianPage(location.url)); session = qidianSessions.get(location.url); }
    if (!session || session.at + 10 * 60000 < Date.now()) throw new Error('起点分页暂时无法建立访问会话，请稍后重试');
    location.api.searchParams.set('_csrfToken', session.token);
    const payload: unknown = JSON.parse(await readProvider(location.api.href, { headers: { Cookie: `_csrfToken=${session.token}`, Referer: location.url } }));
    if (!object(payload) || payload.code !== 0) throw new Error('起点分页暂时无法读取或需要网站验证');
    data = payload.data;
  }
  return { ...location, api: undefined, ...parseQidianRecords(data, opts) };
}
async function mapLimited<T, R>(rows: T[], fn: (row: T) => Promise<R>): Promise<R[]> {
  const output: R[] = new Array(rows.length); let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, rows.length) }, async () => { while (cursor < rows.length) { const index = cursor++; output[index] = await fn(rows[index]); } })); return output;
}
export async function fetchBookCatalogDetail(ref: BookCatalogRef): Promise<LibraryBook> {
  if (!validBookCatalog(ref)) throw new Error('书籍条目无效');
  const result = await remember(`detail:${ref.provider === 'qidian' ? 'v3' : 'v2'}:${ref.provider}:${ref.itemId}`, ref.kind === 'publication' ? 7 * DAY : HOUR, async () => {
    if (ref.kind === 'comic') {
      if (ref.provider === 'mangadex') { const payload: unknown = JSON.parse(await readProvider(mangaDexDetailLocation(ref.itemId))); if (!object(payload) || !object(payload.data) || payload.data.id !== ref.itemId) throw new Error('漫画条目不一致'); return parseMangaDexBook(payload.data); }
      if (ref.provider === 'dc') return parseDCBook(await readProvider(`https://www.dc.com/comics/${ref.itemId}`), { provider: 'dc', itemId: ref.itemId, kind: 'comic', url: `https://www.dc.com/comics/${ref.itemId}` });
      const url = ref.provider === 'manhuagui' ? `https://m.manhuagui.com/comic/${ref.itemId}/` : `https://ac.qq.com/Comic/ComicInfo/id/${ref.itemId}`;
      return parseComicDetail(await readProvider(url), { provider: ref.provider, itemId: ref.itemId, kind: 'comic', url });
    }
    if (ref.provider === 'zongheng') { const url = `https://www.zongheng.com/detail/${ref.itemId}`; return parseZonghengDetail(await readProvider(url), { provider: 'zongheng', itemId: ref.itemId, kind: 'web', url }); }
    // URLs are reconstructed from validated IDs, never accepted as arbitrary fetch targets.
    const url = ref.provider === 'douban' ? `https://book.douban.com/subject/${ref.itemId}/` : ref.provider === 'fanqie' ? `https://fanqienovel.com/page/${ref.itemId}` : ref.provider === 'jinjiang' ? `https://www.jjwxc.net/onebook.php?novelid=${ref.itemId}` : `https://m.qidian.com/book/${ref.itemId}/`;
    const cleanRef = { provider: ref.provider, itemId: ref.itemId, kind: ref.kind, url: ref.provider === 'qidian' ? `https://www.qidian.com/book/${ref.itemId}/` : url }, html = await readProvider(url);
    if (ref.provider === 'fanqie') return parseFanqieDetail(html, cleanRef);
    if (ref.provider === 'jinjiang') return parseJinjiangDetail(html, cleanRef);
    if (ref.provider === 'douban') return parseDoubanDetail(html, cleanRef);
    return parseQidianDetail(html, cleanRef);
  });
  await persist(); return { ...result, catalog: { ...ref, ...result.catalog } };
}
const publicationCategories = [{ id: '', title: '全部分类' }, { id: 'literary', title: '文学' }, { id: 'novel', title: '小说' }, { id: 'history', title: '历史文化' }, { id: 'social', title: '社会纪实' }, { id: 'tech', title: '科学新知' }, { id: 'art', title: '艺术设计' }, { id: 'comics', title: '绘本漫画' }];
export async function fetchBookBoard(opts: BookBoardOptions): Promise<BookBoardResponse> {
  // Reject unknown categories before consulting a stale cache or contacting the upstream.
  if (BOOK_BOARDS[opts.board].provider === 'qidian') qidianBoardLocation(opts);
  if (BOOK_BOARDS[opts.board].provider === 'zongheng') zonghengBoardLocation(opts);
  if (BOOK_BOARDS[opts.board].section === 'comic') comicBoardLocation(opts);
  const key = `board:${BOOK_BOARDS[opts.board].provider === 'qidian' || BOOK_BOARDS[opts.board].section === 'comic' ? 'v2:' : ''}${JSON.stringify(opts)}`, before = cache.get(key);
  try {
    const result = await remember(key, 6 * HOUR, async () => {
      const definition = BOOK_BOARDS[opts.board]; let url = '', categories: BookBoardResponse['categories'] = [], category = opts.category;
      let items: LibraryBook[] = [], title = definition.title as string, hasMore = false, warning: string | undefined;
      if (definition.provider === 'zongheng') {
        const location = zonghengBoardLocation(opts), parsed = parseZonghengBoard(JSON.parse(await readProvider(location.api, { method: 'POST', body: location.body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: location.url } })), opts);
        return { ...parsed, url: location.url, fetchedAt: Date.now() };
      } else if (definition.provider === 'mangadex') {
        const providers = [
          async () => parseMangaDexBoard(JSON.parse(await readProvider(mangaDexLocation(opts))), opts),
          async () => parseComicBoard(await readProvider(comicBoardLocation(opts)), opts),
        ];
        for (const load of providers) {
          const board = await load().catch(() => null);
          if (board && (board.items.length || opts.page > 1)) return board;
        }
        throw new Error('漫画榜单暂时无法加载，请稍后重试');
      } else if (definition.provider === 'dc') {
        url = 'https://www.dc.com/comics';
        try {
          const refs = parseDCRefs(await remember('html:dc-comics', 6 * HOUR, () => readProvider(url))), offset = (opts.page - 1) * 10, slice = refs.slice(offset, offset + 10);
          const hydrated = await mapLimited(slice, async (ref): Promise<LibraryBook | null> => { try { return await fetchBookCatalogDetail(ref); } catch { return null; } });
          items = hydrated.filter((book): book is LibraryBook => book !== null); hasMore = offset + 10 < refs.length; title = definition.description;
          if (slice.length && !items.length) throw new Error('欧美漫画资料暂时无法读取');
          if (items.length < slice.length) warning = '已保留可确认的普通漫画作品。';
        } catch { return parseComicBoard(await readProvider(comicBoardLocation(opts)), opts); }
      } else if (definition.provider === 'qqcomic') {
        url = comicBoardLocation(opts);
        const refs = parseNewComicRefs(await remember('html:comic-new', 6 * HOUR, () => readProvider(url)));
        const offset = (opts.page - 1) * 10, slice = refs.slice(offset, offset + 10);
        const hydrated = await mapLimited(slice, async (ref): Promise<LibraryBook | null> => { try { return { ...await fetchBookCatalogDetail(ref), catalog: ref }; } catch { return null; } });
        items = hydrated.filter((book): book is LibraryBook => book !== null); hasMore = offset + 10 < refs.length;
        title = definition.description;
        if (slice.length && !items.length) throw new Error('新作资料暂时无法读取，请稍后重试');
        if (items.length < slice.length) warning = '部分作品资料暂未取得，已保留可确认的推荐。';
      } else if (definition.provider === 'fanqie') {
        const gender = opts.channel === 'female' ? 0 : 1, html = await remember(`categories:fanqie:${gender}`, DAY, () => readProvider(`https://fanqienovel.com/rank/${gender}`));
        categories = fanqieCategories(html, opts.channel); if (!categories.length) throw new Error('番茄分类暂时无法读取');
        category ||= categories[0].id; if (!categories.some(c => c.id === category)) throw new Error('该番茄分类暂不可用，请重新选择');
        if (opts.page > 3) throw new Error('已到达该榜单可浏览的末尾');
        url = `https://fanqienovel.com/rank/${gender}_${opts.board === 'fanqie-new' ? 1 : 2}_${category}`;
        const api = new URL('https://fanqienovel.com/api/rank/category/list'); api.search = new URLSearchParams({ app_id: '2503', rank_list_type: '3', offset: String((opts.page - 1) * 10), limit: '10', category_id: category, rank_version: '', gender: String(gender), rankMold: opts.board === 'fanqie-new' ? '1' : '2' }).toString();
        const payload: unknown = JSON.parse(await readProvider(api.href));
        if (!object(payload) || payload.code !== 0 || !object(payload.data) || !Array.isArray(payload.data.book_list)) throw new Error('番茄榜单暂时无法读取');
        const rows = payload.data.book_list.filter(object).slice(0, 10);
        const hydrated = await mapLimited(rows, async row => {
          const id = String(row.bookId); if (!/^\d{1,24}$/.test(id)) return null;
          const ref: BookCatalogRef = { provider: 'fanqie', itemId: id, kind: 'web', url: `https://fanqienovel.com/page/${id}`, rank: Number(row.currentPos) || (opts.page - 1) * 10 + rows.indexOf(row) + 1, metric: `在读 ${String(row.read_count || row.readCount || '').slice(0, 60)}` };
          try { const book = await fetchBookCatalogDetail(ref); return { ...book, kind: book.kind || categories.find(c => c.id === category)!.title }; } catch { return null; }
        });
        items = hydrated.filter((book): book is LibraryBook => book !== null); if (rows.length && !items.length) throw new Error('番茄书名与作者暂时无法读取，请稍后重试');
        hasMore = rows.length > 0 && opts.page < 3 && opts.page * 10 < Number(payload.data.total_num);
        if (items.length < rows.length) warning = '部分书籍资料暂未取得，已保留可确认的榜单条目。';
      } else if (definition.provider === 'jinjiang') {
        const order = { 'jinjiang-month': '5', 'jinjiang-total': '7', 'jinjiang-gold': '12', 'jinjiang-completed': '16' }[opts.board as 'jinjiang-month'];
        url = `https://www.jjwxc.net/topten.php?orderstr=${order}&t=0`;
        const html = await remember(`html:${opts.board}`, 6 * HOUR, () => readProvider(url)), board = parseJinjiangBoard(html, url, category);
        categories = board.categories; category = board.category;
        title = definition.title; const offset = (opts.page - 1) * 12, slice = board.items.slice(offset, offset + 12); hasMore = offset + 12 < board.items.length;
        items = await mapLimited(slice, async book => { try { const detail = await fetchBookCatalogDetail(book.catalog!); return { ...book, cover: detail.cover, intro: detail.intro || book.intro }; } catch { return book; } });
      } else if (definition.provider === 'douban') {
        categories = opts.board === 'douban-hot' ? publicationCategories : [];
        if (category && !categories.some(c => c.id === category)) throw new Error('出版图书分类无效');
        url = opts.board === 'douban-top' ? `https://book.douban.com/top250?start=${(opts.page - 1) * 25}` : `https://book.douban.com/chart?subcat=${category || 'all'}&p=${opts.page}`;
        const parsed = parseDoubanBoard(await readProvider(url), opts, url); items = parsed.items; title = parsed.title; hasMore = parsed.hasMore;
      } else {
        const parsed = await readQidianBoard(opts);
        ({ url, categories, category, title, items, hasMore } = parsed);
      }
      return { items, hasMore, title, url, categories, category, fetchedAt: Date.now(), ...(warning ? { warning } : {}) };
    });
    await persist(); return result;
  } catch (error) {
    const fallback = before || cache.get(key);
    if (fallback && fallback.at + 7 * DAY > Date.now()) return { ...(fallback.value as BookBoardResponse), stale: true, warning: '暂时无法刷新，正在显示上次成功取得的榜单。' };
    throw error;
  }
}
