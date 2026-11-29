import * as cheerio from 'cheerio';
import sharp from 'sharp';
import { parseBookRequestOptions } from './request-rules';
import { object, publicBookUrl } from './sources';
import type { ComicPage } from './types';

export const MAX_COMIC_PAGES = 500;
export const MAX_COMIC_IMAGE_BYTES = 16 * 1024 * 1024;
/** Rules may yield image markup, URL lines, JSON strings or JavaScript arrays. */
export function parseComicPages(input: unknown, referer: string): ComicPage[] {
  const urls: string[] = [];
  const collect = (value: unknown, depth = 0) => {
    if (depth > 5 || urls.length > MAX_COMIC_PAGES) throw new Error('漫画图片数量或嵌套层级超过限制');
    if (Array.isArray(value)) { for (const row of value) collect(row, depth + 1); return; }
    if (object(value)) { collect(value.url ?? value.src ?? value.image ?? '', depth + 1); return; }
    if (typeof value !== 'string' || !value.trim()) return;
    const text = value.trim();
    if (/^[\[{]/.test(text)) { try { const parsed: unknown = JSON.parse(text); collect(parsed, depth + 1); return; } catch (e) { if (!(e instanceof SyntaxError)) throw e; } }
    if (/<img\b/i.test(text)) {
      const $ = cheerio.load(text);
      $('img').each((_, img) => { urls.push($(img).attr('data-src') || $(img).attr('data-original') || $(img).attr('data-lazy-src') || $(img).attr('src') || ''); });
    } else urls.push(...text.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
  };
  collect(input);
  const pages = new Map<string, ComicPage>();
  for (const raw of urls) {
    const at = raw.search(/,\s*\{/), url = publicBookUrl(at < 0 ? raw : raw.slice(0, at), referer);
    if (!url) continue;
    const options = at < 0 ? {} : parseBookRequestOptions(raw.slice(at + 1));
    const headers: Record<string, string> = {};
    if (object(options.headers)) for (const [key, value] of Object.entries(options.headers)) if (/^(referer|origin|user-agent|accept|accept-language)$/i.test(key) && typeof value === 'string' && value.length < 4096 && !/[\r\n]/.test(value)) headers[key] = value;
    if (!pages.has(url)) pages.set(url, { url, referer, ...(Object.keys(headers).length ? { headers } : {}) });
  }
  if (pages.size > MAX_COMIC_PAGES) throw new Error('漫画图片数量超过本章限制');
  return [...pages.values()];
}

export async function readComicImage(response: Response): Promise<{ bytes: Buffer; type: string }> {
  try {
    if (!response.ok) throw new Error(`漫画图片 HTTP ${response.status}`);
    if (Number(response.headers.get('content-length')) > MAX_COMIC_IMAGE_BYTES) throw new Error('漫画图片超过 16 MB 限制');
    const reader = response.body?.getReader(); if (!reader) throw new Error('漫画图片为空');
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      while (true) { const next = await reader.read(); if (next.done) break; size += next.value.length; if (size > MAX_COMIC_IMAGE_BYTES) throw new Error('漫画图片超过 16 MB 限制'); chunks.push(next.value); }
    } finally { await reader.cancel().catch(() => {}); }
    const bytes = Buffer.concat(chunks);
    const meta = await sharp(bytes, { limitInputPixels: 80_000_000 }).metadata();
    const formats: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', ...(meta.format === 'heif' && meta.compression === 'av1' ? { heif: 'image/avif' } : {}) };
    if (!meta.width || !meta.height || meta.width > 16000 || meta.height > 100000 || !formats[meta.format || ''] || (meta.pages || 1) > 1) throw new Error('来源未返回有效的静态漫画图片');
    // A decodable sample also rejects truncated payloads that still have valid headers.
    await sharp(bytes, { limitInputPixels: 80_000_000 }).resize({ width: 8, height: 8, fit: 'inside' }).raw().toBuffer();
    return { bytes, type: formats[meta.format!] };
  } finally { await response.body?.cancel().catch(() => {}); }
}
