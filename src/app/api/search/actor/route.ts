import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { SESSION_COOKIE } from '@/lib/auth';
import { ActorSearchExpired, actorSourceConfigs, beginActorSearch, nextActorPage } from '@/lib/actor-search';

export const runtime = 'nodejs';
export async function POST(req: Request) {
  const guarded = guardRequest(req); if (guarded) return guarded;
  let body: { wd?: unknown; sources?: unknown; cursor?: unknown };
  try {
    const text = await req.text();
    if (Buffer.byteLength(text) > 262144) return jsonError('搜索参数过大', 400);
    body = JSON.parse(text);
    if (!body || typeof body !== 'object') return jsonError('搜索参数无效', 400);
  } catch { return jsonError('搜索参数无效', 400); }
  const cookie = req.headers.get('cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(`${SESSION_COOKIE}=`)) || '';
  const owner = crypto.createHash('sha256').update(cookie).digest('hex');
  try {
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(20000)]);
    if (body.cursor !== undefined) {
      if (typeof body.cursor !== 'string' || body.cursor.length > 40) return jsonError('分页参数无效', 400);
      return NextResponse.json(await nextActorPage(body.cursor, owner, signal));
    }
    if (typeof body.wd !== 'string' || !body.wd.trim() || body.wd.trim().length > 100) return jsonError('搜索关键词无效', 400);
    let sources;
    try { sources = actorSourceConfigs(body.sources); } catch { return jsonError('点播源参数无效', 400); }
    return NextResponse.json(await beginActorSearch(body.wd.trim(), sources, owner, signal));
  } catch (error) {
    return jsonError(error instanceof ActorSearchExpired ? error.message : '演员作品暂时无法查询，请稍后重试', error instanceof ActorSearchExpired ? 410 : 502);
  }
}
