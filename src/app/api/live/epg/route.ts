import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { checkLiveUrlAllowed } from '@/lib/ssrf';
import { fetchSharedUpstream } from '@/lib/native-upstream';
import { getLiveCache, setLiveCache } from '@/lib/live-cache';
import { currentAndNext } from '@/lib/xmltv';
import { parseXmltvBody } from '@/lib/xmltv-stream';
import type { EpgProgram } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** XMLTV 文件较大，放宽抓取超时 */
const FETCH_TIMEOUT_MS = 30_000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const loads = new Map<string, Promise<Map<string, EpgProgram[]>>>();

function loadSchedule(url: string, key: string) {
  const pending = loads.get(key);
  if (pending) return pending;
  const loading = (async () => {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const res = await fetchSharedUpstream(url, { timeoutMs: FETCH_TIMEOUT_MS, retries: 0, allowPrivate: true, signal }, 'live-data');
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw Error(String(res.status));
    }
    const { programmes, cacheBytes } = await parseXmltvBody(res.body, WINDOW_MS, signal);
    setLiveCache(key, programmes, CACHE_TTL_MS, cacheBytes);
    return programmes;
  })().finally(() => { loads.delete(key); });
  loads.set(key, loading);
  return loading;
}

/**
 * 拉取并解析 XMLTV 节目单（支持 gzip）。
 * GET /api/live/epg?url=<xmltv>&channel=<tvgId>&force=1
 * 解析结果（按频道索引、24h 时间窗裁剪）整体缓存 6 小时；单频道按需查询。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = new URL(req.url).searchParams;
  const url = sp.get('url')?.trim();
  const channel = sp.get('channel')?.trim();
  if (!url || !channel) return jsonError('缺少 url 或 channel 参数', 400);
  const force = sp.get('force') === '1';

  // 直播专用校验 + allowPrivate：与 playlist/stream/probe 同一把尺子，
  // LIVE_ALLOW_PRIVATE=1 时内网自建 IPTV 的 XMLTV 节目单才能拉取
  const verdict = await checkLiveUrlAllowed(url);
  if (!verdict.ok) return jsonError(verdict.reason, 403);

  const key = `live:epg:${url}`;
  let programMap: Map<string, EpgProgram[]> | undefined = force ? undefined : getLiveCache(key);
  if (!programMap) {
    try {
      programMap = await loadSchedule(url, key);
    } catch (err) {
      return jsonError(`节目单地址请求失败: ${err instanceof Error ? err.message : '未知错误'}`, 502);
    }
  }

  const programs = programMap.get(channel) ?? [];
  const { current, next } = currentAndNext(programs);

  return NextResponse.json(
    { channelId: channel, current, next, programs },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
