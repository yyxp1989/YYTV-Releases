import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { adultMyAnimeListId, adultOfflineAnimeId, H_METADATA_QUERY_LIMIT, type AdultMetadataRequest } from '@/lib/adult-metadata';
import { lookupAdultMetadata } from '@/lib/adult-metadata-providers';
import { movieNumber, movieNumberQuery } from '@/lib/adult-movie-number';

export const runtime = 'nodejs';

function readRequest(value: unknown): AdultMetadataRequest | undefined {
  if (!value || typeof value !== 'object') return;
  const { section, mode, title, alias, number, year, episodes, id, provider } = value as Record<string, unknown>;
  if (section !== 'movie' && section !== 'anime') return;
  if (mode === 'tags' || (mode === 'replace' && section === 'movie')) {
    const identity = section === 'movie' && typeof number === 'string' && number.length <= 48 ? movieNumber(movieNumberQuery(number)) : undefined;
    if (!identity || identity !== number) return;
    if (mode === 'tags') return { section: 'movie', mode, number: identity };
    if (provider === 'jav321' || provider === 'javdb') return { section: 'movie', mode, provider, number: identity };
    return;
  }
  if (mode === 'expand' || mode === 'replace') {
    if (section !== 'anime' || typeof id !== 'string' || !adultOfflineAnimeId.test(id)) return;
    if (mode === 'expand') return { section, mode, id };
    if (provider === 'anime-offline' || (provider === 'myanimelist' && adultMyAnimeListId.test(id))) {
      return { section, mode, provider, id };
    }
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

export async function POST(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const body = await request.text().catch(() => '');
  if (!body || body.length > 2000) return jsonError('片目资料查询参数无效', 400);
  let input: AdultMetadataRequest | undefined;
  try { input = readRequest(JSON.parse(body)); } catch { /* Invalid JSON. */ }
  if (!input) return jsonError('片目资料查询参数无效', 400);
  try {
    const result = await lookupAdultMetadata(input, AbortSignal.any([request.signal, AbortSignal.timeout(80_000)]));
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return jsonError('资料源暂未响应，请稍后重试', 502);
  }
}
