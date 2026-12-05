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
import { ADULT_COVER_DELETE_BATCH, ADULT_COVER_ID, adultCoverInventory, clearAdultCoverFiles, readAdultCoverFile } from '@/lib/adult-cover-files';

export const runtime = 'nodejs';

function readRequest(value: unknown): AdultMetadataRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const { section, mode, title, alias, number, year, episodes } = value as Record<string, unknown>;
  if (section !== 'movie' && section !== 'anime') return;
  if (mode === 'tags') {
    const identity = section === 'movie' && typeof number === 'string' && number.length <= 48 ? movieNumber(movieNumberQuery(number)) : undefined;
    if (!identity || identity !== number) return;
    return { section: 'movie', mode, number: identity };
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
  const params = new URL(request.url).searchParams;
  const cover = params.get('cover');
  const directory = section === 'anime' ? process.env.LIBRETV_H_ANIME_COVER_DIR : process.env.LIBRETV_H_MOVIE_COVER_DIR;
  if (params.get('local') === 'inventory') {
    if (!directory || !hasNativeSiteLoginAccess(request)) return jsonError('仅限本机查看封面缓存', 403);
    try {
      return NextResponse.json(await adultCoverInventory(directory, request.signal), { headers: noStore });
    } catch {
      return jsonError('暂时无法读取源封面缓存', 502);
    }
  }
  if (cover === null) return NextResponse.json(await adultProviderStorage(section), { headers: noStore });
  if (cover.length > 2048) return jsonError('封面地址无效', 400);
  const key = 'cover:' + cover;
  const signal = AbortSignal.any([request.signal, metadataCacheSignal(section)]);
  if (params.get('local') === 'source' && directory && hasNativeSiteLoginAccess(request)) {
    try {
      const image = await readAdultCoverFile(directory, cover, () => loadCoverImage(cover, metadataCacheSignal(section)));
      return image ? coverResponse(image) : jsonError('封面暂不可用', 404);
    } catch { return jsonError('封面暂不可用', 502); }
  }
  let image = getAdultProviderCache<{ bytes: Uint8Array; contentType: string }>(section, key);
  if (!image) {
    try {
      image = await loadCoverImage(cover, signal);
      if (!image) return jsonError('封面暂不可用', 404);
      setAdultProviderCache(section, key, image, 30 * 60_000, signal, image.bytes.byteLength);
    } catch { return jsonError('封面暂不可用', 502); }
  }
  return coverResponse(image);
}

async function loadCoverImage(cover: string, signal: AbortSignal) {
  const response = await fetchUpstream(cover, { signal, timeoutMs: 8000, headers: { Accept: 'image/*' } });
  const bytes = await readBytes(response, 3 * 1024 * 1024);
  signal.throwIfAborted();
  // 同一 CDN 可把明文和密文都标记为 image/jpeg，必须先核对文件头。
  const contentType = imageContentType(bytes);
  if (contentType) return { bytes, contentType };
  const decrypted = decryptVendorImage(bytes);
  const decryptedType = decrypted && imageContentType(decrypted);
  if (decrypted && decryptedType) return { bytes: decrypted, contentType: decryptedType };
}

function coverResponse(image: { bytes: Uint8Array; contentType: string }) {
  return new Response(new Uint8Array(image.bytes), { headers: { ...noStore, 'Content-Type': image.contentType, 'X-Content-Type-Options': 'nosniff' } });
}

export async function DELETE(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const section = querySection(request);
  if (!section) return jsonError('片目分类无效', 400);
  if (new URL(request.url).searchParams.get('local') === 'source') {
    const directory = section === 'anime' ? process.env.LIBRETV_H_ANIME_COVER_DIR : process.env.LIBRETV_H_MOVIE_COVER_DIR;
    if (!directory || !hasNativeSiteLoginAccess(request)) return jsonError('仅限本机清空封面缓存', 403);
    let ids: unknown;
    try { ids = JSON.parse((await readBytes(new Response(request.body), 70 * ADULT_COVER_DELETE_BATCH)).toString('utf8')); }
    catch { return jsonError('封面缓存清理参数无效', 400); }
    if (!Array.isArray(ids) || !ids.length || ids.length > ADULT_COVER_DELETE_BATCH ||
        !ids.every(id => typeof id === 'string' && ADULT_COVER_ID.test(id))) return jsonError('封面缓存清理参数无效', 400);
    try {
      await clearAdultCoverFiles(directory, ids);
      return NextResponse.json({ ok: true }, { headers: noStore });
    } catch {
      return jsonError('暂时无法清空源封面缓存', 500);
    }
  }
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
