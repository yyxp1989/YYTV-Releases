import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { H_METADATA_QUERY_LIMIT, JavDbRateLimitError, type AdultMetadataRequest } from '@/lib/adult-metadata';
import { adultProviderStorage, clearAdultProviderStorage, isAdultMetadataConnectionError, lookupAdultMetadata, readBytes } from '@/lib/adult-metadata-providers';
import { getAdultProviderCache, metadataCacheSignal, setAdultProviderCache } from '@/lib/adult-metadata-cache';
import { hasNativeSiteLoginAccess } from '@/lib/native-site-login';
import { decryptVendorImage, imageContentType } from '@/lib/javdb-image';
import { JavDbLoginRequiredError } from '@/lib/javdb-session';
import { fetchUpstream } from '@/lib/fetch-utils';
import { movieNumber, movieNumberQuery } from '@/lib/adult-movie-number';

export const runtime = 'nodejs';

function readRequest(value: unknown): AdultMetadataRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const { section, mode, title, alias, number, year, episodes, provider } = value as Record<string, unknown>;
  if (section !== 'movie' && section !== 'anime') return;
  if (mode === 'tags' || (mode === 'replace' && section === 'movie')) {
    const identity = section === 'movie' && typeof number === 'string' && number.length <= 48 ? movieNumber(movieNumberQuery(number)) : undefined;
    if (!identity || identity !== number) return;
    if (mode === 'tags') return { section: 'movie', mode, number: identity };
    if (provider === 'jav321' || provider === 'javdb') return { section: 'movie', mode, provider, number: identity };
    return;
  }
  if (typeof title !== 'string' || !title.trim() || title.length > H_METADATA_QUERY_LIMIT) return;
  if (mode === 'manual') return { section, mode, title: title.trim() };
  if (mode === 'auto' && (alias === undefined || typeof alias === 'string' && alias.length <= H_METADATA_QUERY_LIMIT)
      && (number === undefined || typeof number === 'string' && number.length <= 48)
      && (year === undefined || typeof year === 'string' && /^\d{4}$/.test(year))
      && (episodes === undefined || typeof episodes === 'number' && Number.isSafeInteger(episodes) && episodes > 0 && episodes <= 10000)) {
    return { section, mode, title: title.trim(), alias, number, year, episodes };
  }
}

const noStore = { 'Cache-Control': 'private, no-store' };

function querySection(request: Request) {
  const value = new URL(request.url).searchParams.get('section');
  return value === 'movie' || value === 'anime' ? value : undefined;
}

export async function GET(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const section = querySection(request);
  if (!section) return jsonError('片目分类无效', 400);
  const cover = new URL(request.url).searchParams.get('cover');
  if (cover === null) return NextResponse.json(await adultProviderStorage(section), { headers: noStore });
  if (cover.length > 2048) return jsonError('封面地址无效', 400);
  const key = 'cover:' + cover;
  const signal = AbortSignal.any([request.signal, metadataCacheSignal(section)]);
  let image = getAdultProviderCache<{ bytes: Uint8Array; contentType: string }>(section, key);
  if (!image) {
    try {
      const response = await fetchUpstream(cover, { signal, timeoutMs: 8000, headers: { Accept: 'image/*' } });
      const bytes = await readBytes(response, 3 * 1024 * 1024);
      signal.throwIfAborted();
      // 同一 CDN 可把明文和密文都标记为 image/jpeg，必须先核对文件头。
      let payload: Uint8Array = bytes;
      let contentType = imageContentType(bytes);
      if (!contentType) {
        const decrypted = decryptVendorImage(bytes);
        const sniffed = decrypted && imageContentType(decrypted);
        if (decrypted && sniffed) { payload = decrypted; contentType = sniffed; }
      }
      if (!contentType) return jsonError('封面暂不可用', 404);
      image = { bytes: payload, contentType };
      setAdultProviderCache(section, key, image, 30 * 60_000, signal, bytes.byteLength);
    } catch { return jsonError('封面暂不可用', 502); }
  }
  return new Response(new Uint8Array(image.bytes), { headers: { ...noStore, 'Content-Type': image.contentType, 'X-Content-Type-Options': 'nosniff' } });
}

export async function DELETE(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const section = querySection(request);
  if (!section) return jsonError('片目分类无效', 400);
  try {
    await clearAdultProviderStorage(section);
    return NextResponse.json({ ok: true }, { headers: noStore });
  } catch {
    return jsonError('暂时无法清理补全缓存', 500);
  }
}

export async function POST(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const body = await request.text().catch(() => '');
  if (!body || body.length > 2000) return jsonError('片目资料查询参数无效', 400);
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { /* Invalid JSON. */ }
  const input = readRequest(parsed);
  if (!input) return jsonError('片目资料查询参数无效', 400);
  const chain = parsed && typeof parsed === 'object' && (parsed as { chain?: unknown }).chain === 'app' ? 'app' : 'web';
  try {
    const result = await lookupAdultMetadata(input, AbortSignal.any([request.signal, metadataCacheSignal(input.section), AbortSignal.timeout(80_000)]), hasNativeSiteLoginAccess(request), chain);
    return NextResponse.json(result, { headers: noStore });
  } catch (error) {
    if (error instanceof JavDbLoginRequiredError) return jsonError(chain === 'app' ? 'APP-API 需要登录，请前往 H 设置。' : 'JavDB 需要登录，请前往 H 设置。', 428);
    if (error instanceof JavDbRateLimitError) return NextResponse.json({ error: 'JavDB 暂停访问', retryAt: error.retryAt }, {
      status: 429, headers: { ...noStore, 'Retry-After': String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))) },
    });
    return isAdultMetadataConnectionError(error) ? jsonError('补全取源网络连接失败', 504) : jsonError('资料源暂未响应，请稍后重试', 502);
  }
}
