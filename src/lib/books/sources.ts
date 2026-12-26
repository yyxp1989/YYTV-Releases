import type { BookSource, LibraryBook, SavedBook, LibraryBackup, ReaderPreferences, BookProgress } from './types';
import { readBookSourceGroups } from './source-groups';
import { validBookCatalog } from './catalog-validation';
import { validComicPosition } from './comics';

export const BOOK_SOURCE_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_BOOK_SOURCE_ROWS = 5000;
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function bookHash(text: string): string {
  let a = 2166136261, b = 5381;
  for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}
export function publicBookUrl(value: unknown, base?: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) return '';
  try { const u = new URL(value.trim(), base); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : ''; } catch { return ''; }
}
export function validBookProgress(value: unknown): value is BookProgress {
  return object(value) && !!publicBookUrl(value.chapterUrl) && typeof value.chapterTitle === 'string' &&
    Number.isInteger(value.chapterIndex) && Number(value.chapterIndex) >= 0 && typeof value.offset === 'number' &&
    Number.isFinite(value.offset) && value.offset >= 0 && value.offset <= 1 && Number.isFinite(value.updatedAt) &&
    validComicPosition(value) && (value.characterOffset === undefined ||
      Number.isInteger(value.characterOffset) && Number(value.characterOffset) >= 0 && Number(value.characterOffset) <= 500000);
}
export function bookSourceId(url: string, type = 0): string { return `${type === 2 ? 'comic' : 'book'}-source-${bookHash(url.replace(/\/+$/, ''))}`; }
export function bookIdentity(name: string, author: string, contentType: 'text' | 'comic' = 'text'): string {
  const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s《》「」【】]/g, '');
  return `${contentType === 'comic' ? 'comic' : 'book'}-${bookHash(`${clean(name)}\n${clean(author).replace(/^(作者[:：]?)/, '')}`)}`;
}
export function normalizeBookSource(value: unknown): BookSource | null {
  if (!object(value) || typeof value.bookSourceName !== 'string' || !value.bookSourceName.trim()) return null;
  const url = publicBookUrl(value.bookSourceUrl);
  if (!url || value.bookSourceType !== undefined && ![0, 2].includes(Number(value.bookSourceType)) || value.bookSourceType !== undefined && typeof value.bookSourceType !== 'number') return null;
  if (!object(value.ruleSearch) && !object(value.ruleExplore)) return null;
  if (value.bookSourceGroup != null && typeof value.bookSourceGroup !== 'string') return null;
  const source = { ...value, id: bookSourceId(url, Number(value.bookSourceType || 0)), bookSourceUrl: url, bookSourceName: value.bookSourceName.trim().slice(0, 160), enabled: value.enabled !== false } as BookSource;
  if (source.preferred !== undefined && typeof source.preferred !== 'boolean') delete source.preferred;
  for (const field of ['ruleSearch', 'ruleExplore', 'ruleBookInfo', 'ruleToc', 'ruleContent']) { if (source[field] === null) delete source[field]; else if (source[field] !== undefined && !object(source[field])) return null; }
  for (const field of ['searchUrl', 'exploreUrl', 'header', 'jsLib', 'bookSourceGroup']) { if (source[field] === null) delete source[field]; else if (source[field] !== undefined && typeof source[field] !== 'string') return null; }
  return source;
}
export function parseBookSources(text: string): { sources: BookSource[]; skipped: number; duplicates: number } {
  if (new TextEncoder().encode(text).length > BOOK_SOURCE_MAX_BYTES) throw new Error('书源 JSON 不能超过 10 MB');
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('文件不是有效的 JSON'); }
  const rows = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw.bookSources) ? raw.bookSources : [raw];
  if (rows.length > MAX_BOOK_SOURCE_ROWS) throw new Error('单次最多导入 5000 个书源');
  const unique = new Map<string, BookSource>(); let skipped = 0, duplicates = 0;
  for (const row of rows) { const source = normalizeBookSource(row); if (!source) { skipped++; continue; } if (unique.has(source.id)) duplicates++; unique.set(source.id, source); }
  if (!unique.size) throw new Error('未找到 Legado 3 文本或漫画书源，请导入包含 bookSourceName 和规则组的 JSON');
  return { sources: [...unique.values()], skipped, duplicates };
}
export function externalBookSource(source: BookSource) {
  const raw: Record<string, unknown> = { ...source };
  delete raw.id;
  return raw;
}
export function bookSourcesFile(sources: BookSource[]): Blob {
  if (!sources.length || sources.length > MAX_BOOK_SOURCE_ROWS) throw new Error('一次可导出 1～5000 个书源或漫画源');
  const file = new Blob([JSON.stringify(sources.map(externalBookSource), null, 2)], { type: 'application/json' });
  if (file.size > BOOK_SOURCE_MAX_BYTES) throw new Error('源 JSON 超过 10 MB，请分批导出');
  return file;
}
export async function readBookSourceFile(file: File) {
  if (file.size > BOOK_SOURCE_MAX_BYTES) throw new Error('书源 JSON 不能超过 10 MB');
  return parseBookSources(await file.text());
}
export function mergeBookSources(before: BookSource[], incoming: BookSource[]): BookSource[] {
  const merged = new Map(before.map(s => [s.id, s]));
  for (const s of incoming) { const prior = merged.get(s.id); merged.set(s.id, { ...s, ...(prior ? { enabled: prior.enabled, preferred: prior.preferred, enabledExplore: prior.enabledExplore } : {}) }); }
  return [...merged.values()];
}
export function mergeBooks(rows: LibraryBook[]): LibraryBook[] {
  const result = new Map<string, LibraryBook>();
  for (const book of rows) {
    const prior = result.get(book.id);
    const locations = [...(prior?.alternatives || (prior ? [prior] : [])), ...(book.alternatives || [book])].map(({ sourceId, sourceName, bookUrl }) => ({ sourceId, sourceName, bookUrl }));
    const alternatives = [...new Map(locations.map(l => [`${l.sourceId}:${l.bookUrl}`, l])).values()];
    result.set(book.id, prior ? { ...prior, cover: prior.cover || book.cover, intro: prior.intro || book.intro, kind: prior.kind || book.kind, alternatives } : { ...book, alternatives });
  }
  return [...result.values()];
}
export function validReaderPreferences(v: unknown): v is ReaderPreferences {
  return object(v) && (v.mode === undefined || v.mode === 'paged' || v.mode === 'scroll') && (v.comicMode === undefined || ['single', 'double', 'scroll'].includes(String(v.comicMode))) && (v.comicDirection === undefined || ['ltr', 'rtl'].includes(String(v.comicDirection))) && (v.comicZoom === undefined || typeof v.comicZoom === 'number' && Number.isFinite(v.comicZoom) && v.comicZoom >= 50 && v.comicZoom <= 200) && ['night', 'paper', 'light'].includes(String(v.theme)) && ['serif', 'sans'].includes(String(v.font)) && typeof v.fontSize === 'number' && v.fontSize >= 16 && v.fontSize <= 36 && typeof v.lineHeight === 'number' && v.lineHeight >= 1.4 && v.lineHeight <= 2.6 && typeof v.width === 'number' && v.width >= 560 && v.width <= 1200;
}
/** Older copies stored both memberships on the same work ID. Keep the reading location intact. */
export function migrateBookShelf(book: SavedBook & { followed?: boolean }): SavedBook {
  if (!('followed' in book)) return book;
  const { followed, ...saved } = book;
  if (followed && !saved.onShelf) {
    saved.onShelf = true;
    saved.shelvedAt = saved.addedAt;
  }
  return saved;
}

export function readLibraryBackup(value: unknown): LibraryBackup {
  if (!object(value) || !Array.isArray(value.sources) || !Array.isArray(value.books) || value.sources.length > 5000 || value.books.length > 10000) throw new Error('图书馆资料格式不正确');
  const sources = value.sources.map(normalizeBookSource);
  if (sources.some(s => !s)) throw new Error('书源资料格式不正确');
  for (const b of value.books) {
    if (!object(b) || typeof b.name !== 'string' || !b.name.trim() || typeof b.author !== 'string' || (b.followed !== undefined && typeof b.followed !== 'boolean') || !publicBookUrl(b.bookUrl) || typeof b.sourceId !== 'string' || !Number.isFinite(b.updatedAt) || !Number.isFinite(b.addedAt)) throw new Error('书架或阅读进度格式不正确');
    if (b.contentType !== undefined && !['text', 'comic'].includes(String(b.contentType))) throw new Error('书籍内容类型不正确');
    if (b.catalog !== undefined && !validBookCatalog(b.catalog)) throw new Error('图书推荐资料格式不正确');
    if (validBookCatalog(b.catalog) && (b.catalog.kind === 'comic') !== (b.contentType === 'comic')) throw new Error('图书推荐内容类型不正确');
    const edition = validBookCatalog(b.catalog) && b.catalog.kind === 'publication' && b.id === `book-edition-douban-${b.catalog.itemId}`;
    if (!edition && b.id !== bookIdentity(b.name, b.author, b.contentType === 'comic' ? 'comic' : 'text')) throw new Error('书籍身份格式不正确');
    for (const key of ['isbn', 'translator', 'publisher']) if (b[key] !== undefined && (typeof b[key] !== 'string' || (b[key] as string).length > 1000)) throw new Error('书籍版本资料格式不正确');
    for (const key of ['cover', 'intro', 'kind', 'wordCount', 'latestChapter', 'sourceName']) if (typeof b[key] !== 'string') throw new Error('书籍资料格式不正确');
    if (b.cover && !publicBookUrl(b.cover)) throw new Error('书籍封面格式不正确');
    if (b.status !== undefined && !['ongoing', 'completed'].includes(String(b.status))) throw new Error('书籍状态格式不正确');
    if (b.onShelf !== undefined && typeof b.onShelf !== 'boolean') throw new Error('书架资料格式不正确');
    for (const key of ['shelvedAt', 'updateAttemptAt']) if (b[key] !== undefined && (typeof b[key] !== 'number' || !Number.isFinite(b[key]) || Number(b[key]) < 0)) throw new Error('书架查询时间格式不正确');
    if (b.alternatives !== undefined && (!Array.isArray(b.alternatives) || b.alternatives.length > 1000 || !b.alternatives.every(v => object(v) && typeof v.sourceId === 'string' && typeof v.sourceName === 'string' && publicBookUrl(v.bookUrl)))) throw new Error('书籍来源格式不正确');
    if (b.progress !== undefined && !validBookProgress(b.progress)) throw new Error('阅读进度格式不正确');
  }
  if (value.preferences !== undefined && !validReaderPreferences(value.preferences)) throw new Error('阅读设置格式不正确');
  const sourceGroups = value.sourceGroups === undefined ? undefined : readBookSourceGroups(value.sourceGroups, new Set((sources as BookSource[]).map(s => s.id)));
  return { sources: sources as BookSource[], books: (value.books as SavedBook[]).map(migrateBookShelf), preferences: value.preferences as ReaderPreferences | undefined, sourceGroups };
}
