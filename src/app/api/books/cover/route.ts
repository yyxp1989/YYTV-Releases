import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstreamWithMeta } from '@/lib/fetch-utils';
import { publicBookUrl } from '@/lib/books/sources';

export const runtime = 'nodejs';
const MAX_COVER_BYTES = 3 * 1024 * 1024;

function mangaDexCoverVariants(url: URL) {
  if (url.origin !== 'https://uploads.mangadex.org' || url.search || url.hash) return;
  const match = url.pathname.match(/^(\/covers\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}\/[\w.-]{1,200}?\.(?:jpe?g|png|webp|avif))(?:\.(?:256|512)\.jpg)?$/i);
  if (!match) return;
  const original = url.origin + match[1];
  return { original, thumbnail: `${original}.512.jpg` };
}

function comicCoverVariants(url: URL, width: '800' | '1800') {
  if (url.origin === 'https://manhua.acimg.cn' && !url.search && !url.hash && /^\/vertical\/[\w/-]+\.jpe?g\/[1-9]\d*$/i.test(url.pathname)) {
    return { original: url.href.replace(/\/\d+$/, '/0'), thumbnail: url.href };
  }
  if (url.origin === 'https://static.dc.com' && !url.hash && /\.(?:jpe?g|png|webp)$/i.test(url.pathname) && /^\?w=[1-9]\d*$/.test(url.search) && Number(url.searchParams.get('w')) < Number(width)) {
    const thumbnail = url.href;
    url.searchParams.set('w', width);
    return { original: url.href, thumbnail };
  }
  return mangaDexCoverVariants(url);
}

async function loadCover(url: string, signal: AbortSignal, timeoutMs = 8000) {
  const { hostname, origin } = new URL(url);
  const headers = new Headers({ Referer: hostname === 'manhua.acimg.cn' ? 'https://ac.qq.com/' : origin + '/' });
  if (origin !== 'https://uploads.mangadex.org') headers.set('User-Agent', 'Mozilla/5.0');
  const { res } = await fetchUpstreamWithMeta(url, { timeoutMs, signal, headers });
  const type = (res.headers.get('content-type') || '').split(';')[0];
  if (!res.ok || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type) || Number(res.headers.get('content-length')) > MAX_COVER_BYTES) {
    await res.body?.cancel().catch(() => {});
    return { status: 400 } as const;
  }
  const reader = res.body?.getReader();
  if (!reader) return { status: 404 } as const;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > MAX_COVER_BYTES) throw new Error('封面过大');
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return { bytes: Buffer.concat(chunks), type };
}

function coverResponse(bytes: Buffer<ArrayBuffer>, type: string, maxAge = 86400) {
  return new NextResponse(bytes, { headers: { 'Content-Type': type, 'Cache-Control': `private, max-age=${maxAge}`, 'X-Content-Type-Options': 'nosniff' } });
}

export async function GET(req: Request) {
  const denied = guardRequest(req); if (denied) return denied;
  const { searchParams } = new URL(req.url);
  const url = publicBookUrl(searchParams.get('url'));
  if (!url) return new NextResponse(null, { status: 400 });
  const width = searchParams.get('width');
  const variants = width === '800' || width === '1800' ? comicCoverVariants(new URL(url), width) : undefined;
  if (variants) {
    try {
      const original = await loadCover(variants.original, req.signal, 3500);
      if (original.bytes) {
        const bytes = await sharp(original.bytes, { limitInputPixels: 18_000_000 })
          .rotate().resize({ width: Number(width), height: Number(width) * 2, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 84 }).toBuffer();
        if (bytes.length <= MAX_COVER_BYTES) return coverResponse(bytes, 'image/webp');
      }
    } catch { /* Keep the platform thumbnail available when the source image fails. */ }
  }
  try {
    const image = await loadCover(variants?.thumbnail ?? url, req.signal);
    return image.bytes ? coverResponse(image.bytes, image.type, variants ? 3600 : 86400) : new NextResponse(null, { status: image.status });
  } catch { return new NextResponse(null, { status: 502 }); }
}
