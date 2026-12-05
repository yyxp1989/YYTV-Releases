import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { getCache, setCache } from '@/lib/fetch-utils';
import { isAdultProfessionalRank, JAVDB_ANIME_RANK_MAX_PAGE, professionalRankSection, type AdultProfessionalRank, type ProfessionalRankBoard, type ProfessionalRankMetadata } from '@/lib/adult-professional-rankings';
import { isAdultMetadataConnectionError, lookupRankDisplayMetadata } from '@/lib/adult-metadata-providers';
import { hasNativeSiteLoginAccess } from '@/lib/native-site-login';
import { loadProfessionalRank } from '@/lib/adult-professional-rank-providers';
import { JavDbLoginRequiredError, javDbCacheKey } from '@/lib/javdb-session';
import { JavDbAppAuthError } from '@/lib/javdb-app-api';
import { JavDbRateLimitError } from '@/lib/adult-metadata';

export const runtime = 'nodejs';

const pendingBoards = new Map<string, Promise<ProfessionalRankBoard>>();

function getProfessionalBoard(rank: AdultProfessionalRank, native: boolean, chain: 'web' | 'app', page: number) {
  const key = 'professional-rank:' + rank + ':' + chain + ':' + javDbCacheKey(native) + ':' + page;
  const cached = getCache<ProfessionalRankBoard>(key);
  if (cached) return Promise.resolve(cached);
  const pending = pendingBoards.get(key);
  if (pending) return pending;
  const work = loadProfessionalRank(rank, AbortSignal.timeout(30_000), native, chain, page).then(board => {
    setCache(key, board, 60 * 60_000);
    return board;
  }).finally(() => pendingBoards.delete(key));
  pendingBoards.set(key, work);
  return work;
}

function readRankPage(rank: AdultProfessionalRank, value: string | null) {
  if (value === null) return 1;
  const page = Number(value);
  if (/^[1-9]\d*$/.test(value) && page <= (rank === 'javdb-anime' ? JAVDB_ANIME_RANK_MAX_PAGE : 1)) return page;
}

function rankError(error: unknown, message: string, chain: 'web' | 'app' = 'web') {
  if (error instanceof JavDbLoginRequiredError || error instanceof JavDbAppAuthError) {
    return jsonError(chain === 'app' ? '请先添加并登录 JavDB APP-API 账号，再查看榜单。' : '请在 YYTV 登录 JavDB 后查看榜单。', 428);
  }
  if (error instanceof JavDbRateLimitError) return NextResponse.json({ error: 'JavDB 暂停访问', retryAt: error.retryAt }, {
    status: 429, headers: { 'Cache-Control': 'private, no-store',
      'Retry-After': String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))) },
  });
  if (isAdultMetadataConnectionError(error)) return jsonError(message, 504);
  return jsonError(message, 502);
}

export async function GET(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const query = new URL(request.url).searchParams;
  const rank = query.get('rank');
  const chain = query.get('chain') === 'app' ? 'app' : 'web';
  if (!isAdultProfessionalRank(rank)) return jsonError('榜单无效', 400);
  const page = readRankPage(rank, query.get('page'));
  if (page === undefined) return jsonError('榜单页码无效', 400);
  try {
    const board = await getProfessionalBoard(rank, hasNativeSiteLoginAccess(request), chain, page);
    request.signal.throwIfAborted();
    return NextResponse.json(board, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return rankError(error, '榜单暂时无法加载', chain);
  }
}

export async function POST(request: Request) {
  const guarded = guardRequest(request);
  if (guarded) return guarded;
  const query = new URL(request.url).searchParams;
  const rank = query.get('rank');
  const id = query.get('id');
  const chain = query.get('chain') === 'app' ? 'app' : 'web';
  if (!isAdultProfessionalRank(rank) || !id || id.length > 100) return jsonError('榜单片目无效', 400);
  const page = readRankPage(rank, query.get('page'));
  if (page === undefined) return jsonError('榜单页码无效', 400);
  try {
    const native = hasNativeSiteLoginAccess(request);
    const entry = (await getProfessionalBoard(rank, native, chain, page)).entries.find(row => row.id === id);
    if (!entry) return NextResponse.json(null, { headers: { 'Cache-Control': 'private, no-store' } });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
    signal.throwIfAborted();
    const result = await lookupRankDisplayMetadata(entry.number, entry.sourcePath, signal, native, professionalRankSection(rank), chain, entry.appId);
    const metadata: ProfessionalRankMetadata | null = result ? {
      title: result.title, number: result.number,
      cover: result.cover, date: result.date, tags: result.tags?.length ? result.tags : undefined,
      match: result,
    } : null;
    return NextResponse.json(metadata, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return rankError(error, '暂时无法补充榜单资料', chain);
  }
}
