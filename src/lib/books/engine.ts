import * as cheerio from 'cheerio';
import JSON5 from 'json5';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
import { bookIdentity, object, publicBookUrl } from './sources';
import { evaluateRule, ruleElements, ruleString, runBookScript, type RuleContext } from './rules';
import type { BookSource, LibraryBook, BookChapter, ExploreCategory, BookRule, ComicPage } from './types';
import { isComicSource, sourceContentType } from './comics';
import { parseComicPages, readComicImage, MAX_COMIC_PAGES } from './comic-content';
import { bookSession } from './verification-session';
import { handleBookVerification, verificationConfig, type VerificationTransport } from './verification';
import { captchaImage } from './captcha-image';
import { recognizeCaptcha } from './captcha-ocr';
import { encodeBookKeyword, parseBookRequestOptions, requestRuleUrl } from './request-rules';
import { BookRuleError } from './rule-errors';
import { attachCatalogVersion, catalogVersionMatch } from './catalog-model';

const MAX_BODY = 3 * 1024 * 1024;
const text = (v: unknown) => typeof v === 'string' ? v : '';
export async function limitedText(response: Response, limit = MAX_BODY): Promise<string> {
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`书源返回 HTTP ${response.status}`); }
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel().catch(() => {}); throw new Error('书源响应超过大小限制'); }
  const reader = response.body?.getReader(); if (!reader) return '';
  const chunks: Uint8Array[] = []; let size = 0;
  try { while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw new Error('书源响应超过大小限制'); chunks.push(value); } } finally { await reader.cancel().catch(() => {}); }
  const buffer = Buffer.concat(chunks);
  const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(response.headers.get('content-type') || '')?.[1] || /charset\s*=\s*["']?([\w-]+)/i.exec(buffer.subarray(0, 1000).toString())?.[1] || 'utf-8';
  try { return new TextDecoder(charset).decode(buffer); } catch { return buffer.toString('utf8'); }
}
export function cleanBookText(value: string): string {
  const $ = cheerio.load(value, null, false); $('script,style,noscript,iframe,svg').remove(); $('br').replaceWith('\n'); $('p,div,section,h1,h2,h3').prepend('\n');
  return $.root().text().replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function completed(kind: string): LibraryBook['status'] { return /完结|完本|已完成/.test(kind) ? 'completed' : /连载/.test(kind) ? 'ongoing' : undefined; }
export class BookEngine {
  readonly ctx: RuleContext;
  readonly session;
  private headers: Record<string, string> = {};
  private requests = 0;
  /** Optional metadata never makes an otherwise readable book disappear. */
  private async optional(input: unknown, rule: unknown): Promise<string> {
    try { return await ruleString(input, rule, this.ctx); }
    catch (error) { if (this.ctx.signal.aborted) throw error; return ''; }
  }
  constructor(readonly source: BookSource, signal: AbortSignal, key = '', page = 1, private readonly lan = false) {
    this.session = bookSession(source);
    this.ctx = { source, signal, key, page, baseUrl: source.bookSourceUrl, variables: {}, cache: this.session.scriptCache, request: (url, options) => this.request(url, options).then(r => r.content), verify: async raw => {
      const url = publicBookUrl(raw, this.ctx.baseUrl); if (!url || new URL(url).origin !== this.session.origin) throw new Error('验证码地址必须属于同一站点');
      const image = await captchaImage(await this.requestRaw(url, {}, true) as Buffer), config = verificationConfig(source);
      const code = await recognizeCaptcha(image.png, config?.length || 4, config?.characters || '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', signal);
      if (!code) throw new Error('验证码识别失败，请在书源管理中处理'); return code;
    } };
  }
  async prepare() {
    if (this.source.jsLib && /^https?:\/\//.test(this.source.jsLib)) this.ctx.source = { ...this.source, jsLib: (await this.request(this.source.jsLib)).content };
    if (this.source.header) {
      let header: unknown;
      try { header = /^@?js:/.test(this.source.header) ? await runBookScript(this.source.header.replace(/^@?js:/, ''), '', this.ctx) : JSON5.parse(this.source.header); }
      catch (error) { if (error instanceof BookRuleError || error instanceof Error && 'challenge' in error) throw error; throw new BookRuleError('syntax', '书源请求头规则格式错误'); }
      if (typeof header === 'string') { try { header = JSON.parse(header); } catch {} }
      if (object(header)) for (const [key, value] of Object.entries(header)) if (typeof value === 'string' && !/^(host|content-length|connection|transfer-encoding|upgrade|proxy-.*)$/i.test(key) && !/[\r\n]/.test(value)) this.headers[key] = value;
    }
  }
  async template(template: string, encodeKey = true, charset = 'utf8'): Promise<string> {
    let result = template;
    for (const match of template.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      const expression = match[1].trim();
      const value = expression === 'key' ? encodeKey ? encodeBookKeyword(this.ctx.key || '', charset) : this.ctx.key || '' : expression === 'page' ? String(this.ctx.page || 1) : String(await runBookScript(expression, '', this.ctx) ?? '');
      result = result.replace(match[0], value);
    }
    return result.replace(/\{key\}/g, encodeKey ? encodeBookKeyword(this.ctx.key || '', charset) : this.ctx.key || '').replace(/\{page\}/g, String(this.ctx.page || 1));
  }
  async request(raw: string, extra?: unknown): Promise<{ content: string; url: string }> {
    const page = await this.requestRaw(raw, extra) as { content: string; url: string };
    const transport: VerificationTransport = async (url, options, signal, image) => {
      if (new URL(url).origin !== this.session.origin) throw new Error('验证码请求必须属于同一站点');
      if (signal === this.ctx.signal) return this.requestRaw(url, options, image);
      const fresh = new BookEngine(this.source, signal, '', 1, this.lan); await fresh.prepare(); return fresh.requestRaw(url, options, image);
    };
    return handleBookVerification(this.source, this.session, page, transport, this.ctx.signal);
  }
  async requestRaw(raw: string, extra?: unknown, image = false): Promise<{ content: string; url: string } | Buffer> {
    this.ctx.signal.throwIfAborted(); if (++this.requests > 18) throw new Error('书源请求次数超过本次限制');
    raw = await requestRuleUrl(raw, this.ctx);
    const at = raw.search(/,\s*\{/);
    let options: Record<string, unknown> = object(extra) ? extra : {};
    if (at >= 0) options = { ...parseBookRequestOptions(raw.slice(at + 1)), ...options };
    if (options.webView || options.webJs || options.js) throw new BookRuleError('unsupported', '此书源需要 WebView / 网页脚本，当前未接入');
    const charset = /^(gbk|gb2312)$/i.test(text(options.charset)) ? 'gbk' : 'utf8';
    const url = publicBookUrl(await this.template(at >= 0 ? raw.slice(0, at) : raw, true, charset), this.ctx.baseUrl);
    if (!url) throw new Error('书源地址无效');
    const method = text(options.method).toUpperCase() === 'POST' ? 'POST' : 'GET';
    const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0', ...this.headers };
    if (object(options.headers)) for (const [k, v] of Object.entries(options.headers)) if (typeof v === 'string' && !/^(host|content-length|connection|transfer-encoding|upgrade|proxy-.*)$/i.test(k)) {
      const value = await this.template(v, false); if (!/[\r\n]/.test(value)) headers[k] = value;
    }
    const interpolate = async (value: unknown): Promise<unknown> => typeof value === 'string' ? this.template(value, false) : Array.isArray(value) ? Promise.all(value.map(interpolate)) : object(value) ? Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await interpolate(v)]))) : value;
    let body: string | undefined;
    if (method === 'POST') {
      let data: unknown = options.body;
      if (typeof data === 'string' && /^[{[]/.test(data.trim())) { try { data = JSON.parse(data); } catch {} }
      const json = typeof data === 'object' && data !== null;
      body = json ? JSON.stringify(await interpolate(data)) : await this.template(text(data), true, charset);
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['Content-Type'] = json ? 'application/json' : 'application/x-www-form-urlencoded' + (charset === 'gbk' ? '; charset=gbk' : '');
    }
    const { res, finalUrl } = await fetchUpstreamWithMeta(url, { method, headers, body, timeoutMs: 12000, signal: this.ctx.signal, onResponse: (url, res) => this.session.capture(url, res), headersForUrl: this.requestHeaders });
    if (image) {
      if (!res.ok) { await res.body?.cancel(); throw new Error('验证码图片暂不可用'); }
      const reader = res.body?.getReader(), chunks: Uint8Array[] = []; let size = 0;
      try { if (reader) while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 1024 * 1024) throw new Error('验证码图片过大'); chunks.push(value); } } finally { await reader?.cancel().catch(() => {}); }
      return Buffer.concat(chunks);
    }
    const content = await limitedText(res);
    if (/<title[^>]*>\s*(?:Just a moment|Attention Required|安全验证|人机验证)/i.test(content) || /<form[^>]+id=["']challenge-form["']/i.test(content) || /<title[^>]*>[^<]*(?:用户登录|会员登录)[^<]*<\/title>/i.test(content) && /type=["']password["']/i.test(content)) throw new Error('来源需要登录或验证码');
    return { content, url: finalUrl };
  }
  private requestHeaders = (url: string, headers: Headers) => {
    // Shared readers can follow public chapter and image URLs. Keep the Mac's
    // source credentials scoped to the site's origin, including on redirects.
    if (this.lan && new URL(url).origin !== this.session.origin) {
      for (const name of [...headers.keys()]) {
        if (!/^(accept|accept-language|content-type|origin|referer|user-agent)$/i.test(name)) headers.delete(name);
      }
    }
    return this.session.headers(url, headers);
  };
  async categories(): Promise<ExploreCategory[]> {
    if (!this.source.exploreUrl || this.source.enabledExplore === false) return [];
    const raw = /^@?js:/.test(this.source.exploreUrl) ? await runBookScript(this.source.exploreUrl.replace(/^@?js:/, ''), '', this.ctx) : this.source.exploreUrl;
    let value: unknown = raw;
    if (typeof raw === 'string') { try { value = JSON.parse(raw); } catch { value = raw.split(/&&|\n/).filter(Boolean).map(line => { const at = line.indexOf('::'); return at < 0 ? { title: '发现书籍', url: line } : { title: line.slice(0, at), url: line.slice(at + 2) }; }); } }
    if (!Array.isArray(value)) return [];
    return value.filter(object).filter(v => typeof v.title === 'string' && typeof v.url === 'string').map(v => ({ title: text(v.title).trim().slice(0, 100), url: text(v.url).trim() })).filter(v => v.title && v.url).slice(0, 100);
  }
  async books(mode: 'search' | 'explore', url?: string): Promise<LibraryBook[]> {
    const rules = mode === 'search' ? this.source.ruleSearch : this.source.ruleExplore || this.source.ruleSearch;
    const target = url || (mode === 'search' ? this.source.searchUrl : undefined);
    if (!rules || !target) throw new Error(mode === 'search' ? '这个书源没有搜索规则' : '请选择书源提供的推荐栏目');
    const response = await this.request(target); this.ctx.baseUrl = response.url;
    let rule = text(rules.bookList), reverse = false;
    if (rule.startsWith('-')) { reverse = true; rule = rule.slice(1); }
    const elements = (await ruleElements(response.content, rule, this.ctx)).slice(0, 120), books: LibraryBook[] = [];
    for (const el of elements) {
      this.ctx.signal.throwIfAborted();
      const name = cleanBookText(await ruleString(el, rules.name, this.ctx)).slice(0, 300), author = cleanBookText(await ruleString(el, rules.author, this.ctx)).replace(/^作者\s*[:：]?\s*/, '').slice(0, 200);
      const bookUrl = publicBookUrl(await ruleString(el, rules.bookUrl, this.ctx), response.url);
      if (!name || !bookUrl) continue;
      const kind = cleanBookText(await this.optional(el, rules.kind)).slice(0, 300);
      books.push({ ...(isComicSource(this.source) ? { contentType: 'comic' as const } : {}), id: bookIdentity(name, author, sourceContentType(this.source)), name, author, bookUrl, sourceId: this.source.id, sourceName: this.source.bookSourceName, cover: publicBookUrl(await this.optional(el, rules.coverUrl), response.url), intro: cleanBookText(await this.optional(el, rules.intro)).slice(0, 12000), kind, status: completed(kind), wordCount: await this.optional(el, rules.wordCount), latestChapter: cleanBookText(await this.optional(el, rules.lastChapter)), isbn: cleanBookText(await this.optional(el, rules.isbn)) || undefined, publisher: cleanBookText(await this.optional(el, rules.publisher)) || undefined, translator: cleanBookText(await this.optional(el, rules.translator)) || undefined });
    }
    return reverse ? books.reverse() : books;
  }
  async detail(book: LibraryBook, options: { resolveIdentity?: boolean } = {}): Promise<LibraryBook> {
    const response = await this.request(book.bookUrl); this.ctx.baseUrl = response.url; this.ctx.book = book;
    const r: BookRule = this.source.ruleBookInfo || {};
    let input: unknown = response.content;
    if (r.init) input = await evaluateRule(input, r.init, 'text', this.ctx) || input;
    const get = (field: string) => this.optional(input, r[field]);
    const kind = cleanBookText(await get('kind')) || book.kind;
    const detailName = cleanBookText(await get('name')).slice(0, 300), detailAuthor = cleanBookText(await get('author')).slice(0, 300);
    if (!options.resolveIdentity && book.catalog && !catalogVersionMatch(book.contentType === 'comic' ? book : { ...book, catalog: undefined }, { ...book, bookUrl: response.url, name: detailName || book.name, author: detailAuthor || book.author })) throw new Error('书源详情的书名或作者与目标书籍不一致，请更换阅读源');
    const name = options.resolveIdentity ? detailName || book.name : book.name, author = options.resolveIdentity ? detailAuthor || book.author : book.author;
    const detailed = { ...book, name, author, id: options.resolveIdentity ? bookIdentity(name, author, sourceContentType(this.source)) : book.id, intro: cleanBookText(await get('intro')) || book.intro, kind, status: completed(kind) || book.status, cover: publicBookUrl(await get('coverUrl'), response.url) || book.cover, latestChapter: cleanBookText(await get('lastChapter')) || book.latestChapter, wordCount: await get('wordCount') || book.wordCount, tocUrl: publicBookUrl(await get('tocUrl'), response.url) || book.tocUrl || response.url, isbn: cleanBookText(await get('isbn')) || book.isbn, publisher: cleanBookText(await get('publisher')) || book.publisher, translator: cleanBookText(await get('translator')) || book.translator };
    return book.catalog && !options.resolveIdentity ? attachCatalogVersion(book, detailed) : detailed;
  }
  async chapters(book: LibraryBook, options: { firstOnly?: boolean } = {}): Promise<BookChapter[]> {
    this.ctx.book = book;
    const r = this.source.ruleToc; if (!r?.chapterList) throw new Error('这个书源没有目录规则');
    let url = book.tocUrl || book.bookUrl, pages = 0;
    const visited = new Set<string>(), chapters: BookChapter[] = [], urls = new Set<string>();
    const reversed = text(r.chapterList).startsWith('-');
    while (url && !visited.has(url) && pages++ < 8) {
      visited.add(url); const response = await this.request(url); this.ctx.baseUrl = response.url;
      const rows = await ruleElements(response.content, text(r.chapterList).replace(/^-/, ''), this.ctx);
      for (const row of rows.slice(0, options.firstOnly ? 30 : 15000)) {
        this.ctx.signal.throwIfAborted();
        const title = cleanBookText(await ruleString(row, r.chapterName, this.ctx));
        const chapterUrl = publicBookUrl(await ruleString(row, r.chapterUrl, this.ctx), response.url);
        if (title && chapterUrl && !urls.has(chapterUrl)) { urls.add(chapterUrl); chapters.push({ title, url: chapterUrl, index: chapters.length }); if (options.firstOnly) return chapters; }
      }
      if (options.firstOnly && chapters.length) return chapters;
      url = publicBookUrl(await ruleString(response.content, r.nextTocUrl, this.ctx), response.url);
    }
    if (url && !visited.has(url)) throw new Error('目录分页超过本次上限，请使用其他书源');
    if (!chapters.length) throw new Error('未解析到章节，请切换书源');
    return (reversed ? chapters.reverse() : chapters).map((c, index) => ({ ...c, index }));
  }
  async content(book: LibraryBook, chapter: BookChapter, options: { firstOnly?: boolean } = {}): Promise<string> {
    if (isComicSource(this.source)) throw new Error('漫画请使用图片阅读器');
    const r = this.source.ruleContent; if (!r?.content) throw new Error('这个书源没有正文规则');
    this.ctx.book = book; this.ctx.chapter = chapter;
    let url = chapter.url, pages = 0, size = 0; const visited = new Set<string>(), content: string[] = [];
    while (url && !visited.has(url) && pages++ < 6) {
      visited.add(url); const response = await this.request(url); this.ctx.baseUrl = response.url;
      const value = cleanBookText(await ruleString(response.content, r.content, this.ctx));
      if (value) { size += value.length; if (size > 500000) throw new Error('章节正文超过大小限制'); content.push(value); }
      if (options.firstOnly && value) { url = ''; break; }
      url = publicBookUrl(await ruleString(response.content, r.nextContentUrl, this.ctx), response.url);
    }
    if (url && !visited.has(url)) throw new Error('章节分页超过本次上限，请切换书源');
    let body = content.join('\n\n');
    if (r.replaceRegex) {
      const [pattern, replacement = ''] = text(r.replaceRegex).replace(/^##/, '').split('##');
      body = String(await runBookScript(`String(result).replace(new RegExp(${JSON.stringify(pattern)},'g'),${JSON.stringify(replacement)})`, body, this.ctx));
    }
    if (!body.trim()) throw new Error('正文为空，可能需要登录或切换书源');
    return body;
  }
  async images(book: LibraryBook, chapter: BookChapter, options: { firstOnly?: boolean } = {}): Promise<ComicPage[]> {
    if (!isComicSource(this.source)) throw new Error('此来源不是漫画图片源');
    const r = this.source.ruleContent; if (!r?.content) throw new Error('漫画源没有图片内容规则');
    if (r.imageDecode) throw new BookRuleError('unsupported', '此漫画源的图片解密规则尚未适配');
    this.ctx.book = book; this.ctx.chapter = chapter;
    let url = chapter.url, count = 0;
    const seen = new Set<string>(), images = new Map<string, ComicPage>();
    while (url && !seen.has(url) && count++ < 6) {
      seen.add(url);
      const response = await this.request(url); this.ctx.baseUrl = response.url;
      let raw = await evaluateRule(response.content, r.content, 'text', this.ctx);
      if (r.replaceRegex) {
        const [pattern, replacement = ''] = text(r.replaceRegex).replace(/^##/, '').split('##');
        raw = await runBookScript(`String(result).replace(new RegExp(${JSON.stringify(pattern)},'g'),${JSON.stringify(replacement)})`, raw, this.ctx);
      }
      for (const page of parseComicPages(raw, response.url)) {
        if (!images.has(page.url)) images.set(page.url, page);
        if (images.size > MAX_COMIC_PAGES) throw new Error('漫画图片数量超过本章限制');
        if (options.firstOnly) return [page];
      }
      url = publicBookUrl(await ruleString(response.content, r.nextContentUrl, this.ctx), response.url);
    }
    if (url && !seen.has(url)) throw new Error('漫画章节分页超过本次上限');
    if (!images.size) throw new Error('未解析到漫画图片，请更换来源或更新规则');
    return [...images.values()];
  }
  async image(page: ComicPage): Promise<{ bytes: Buffer; type: string }> {
    if (!isComicSource(this.source)) throw new Error('此来源不是漫画图片源');
    const url = publicBookUrl(page.url), referer = publicBookUrl(page.referer);
    if (!url || !referer) throw new Error('漫画图片地址无效');
    const headers = new Headers({ 'User-Agent': 'Mozilla/5.0', Referer: referer });
    for (const [key, value] of Object.entries(this.headers)) headers.set(key, value);
    if (object(page.headers)) for (const [key, value] of Object.entries(page.headers)) if (/^(referer|origin|user-agent|accept|accept-language)$/i.test(key) && typeof value === 'string' && value.length < 4096 && !/[\r\n]/.test(value)) headers.set(key, value);
    if (new URL(url).origin !== this.session.origin) { headers.delete('cookie'); headers.delete('authorization'); }
    const { res } = await fetchUpstreamWithMeta(url, { headers, signal: this.ctx.signal, timeoutMs: 15000, headersForUrl: this.requestHeaders, onResponse: (target, response) => this.session.capture(target, response) });
    return readComicImage(res);
  }

}
