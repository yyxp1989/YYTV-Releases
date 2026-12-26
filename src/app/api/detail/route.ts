import { detailAnimeSource } from '@/lib/anime-provider';
import { animeAdapter, isAnimeOnlySource } from '@/lib/source-policy';
import { isAdultContent } from '@/lib/cms-parser';
import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { BlockedDetailAddress, resolveCmsDetail } from '@/lib/vod-detail';
import { isAdultHgCatalog, isHgSource } from '@/lib/hg-source';
import { hgDetail } from '@/lib/hg-edge';
import { hgDetailToVideoDetail } from '@/lib/hg-mapping';
import { isAdultSection } from '@/lib/adult-catalog';
import { belongsToHSection, sourceSupportsHSection } from '@/lib/adult-source-policy';
import type { SourceConfig, VideoDetail } from '@/lib/types';

export const runtime = 'nodejs';

/** 详情结果短缓存：换源测速/多人观看同一影片时避免重复打上游 */
const DETAIL_CACHE_TTL = 60 * 1000;

function parseSource(raw: string | null): SourceConfig | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw) as SourceConfig;
    if (!obj || !/^https?:\/\//.test(obj.url || '')) return null;
    return obj;
  } catch {
    return null;
  }
}

/**
 * 视频详情：优先走列表接口 ?ac=videolist&ids=，
 * 拿不到播放地址时（部分源需要爬详情页）降级到 detail 页 HTML 提取。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const url = new URL(req.url);
  const id = (url.searchParams.get('id') || '').trim();
  const source = parseSource(url.searchParams.get('source'));
  const baseUrl = (url.searchParams.get('baseUrl') || '').trim(); // 可选：详情页根地址
  const fresh = url.searchParams.get('fresh') === '1';

  if (!id || !/^[\w-]+$/.test(id)) {
    return NextResponse.json({ error: '无效的视频ID' }, { status: 400 });
  }
  if (!source) {
    return NextResponse.json({ error: '无效的点播源配置' }, { status: 400 });
  }

  const kind = url.searchParams.get('kind');
  const adult = kind === 'adult';
  const requestedSection = url.searchParams.get('hSection');
  const hSection = adult && isAdultSection(requestedSection) ? requestedSection : undefined;
  if (requestedSection !== null && !hSection) return NextResponse.json({ error: 'H 分类无效' }, { status: 400 });
  if ((adult && !sourceSupportsHSection(source, hSection)) || (!adult && (source.isAdult || source.adultOnly || isAdultHgCatalog(source.hg)))) {
    return NextResponse.json({ error: '点播源不符合当前分类' }, { status: 403 });
  }
  if (isAnimeOnlySource(source) && kind !== 'anime' && !adult) return NextResponse.json({ error: '此点播源仅用于动漫' }, { status: 400 });

  try {
    const inScope = (detail: VideoDetail) => {
      const isAdult = Boolean(source.isAdult || source.adultOnly || detail.videoInfo.isAdult || isAdultContent(detail.videoInfo.typeName));
      return isAdult === adult && (!hSection || belongsToHSection({ ...detail.videoInfo, isAdult }, source, hSection));
    };
    const outsideScope = () => NextResponse.json({ error: '片目不符合当前分类' }, { status: 403 });
    if (isHgSource(source)) {
      const verdict = await checkUpstreamAllowed(source.hg.origin);
      if (!verdict.ok) return NextResponse.json({ error: verdict.reason }, { status: 400 });
      const cacheKey = `hg-detail:${source.url}|${source.hg.origin}|${source.hg.version}|${adult}|${id}`;
      const cached = fresh ? undefined : getCache<VideoDetail>(cacheKey);
      if (cached) return inScope(cached) ? NextResponse.json(cached) : outsideScope();
      const detail = hgDetailToVideoDetail(await hgDetail(source.hg.origin, id, req.signal), source);
      if (!detail) return NextResponse.json({ error: '未找到播放资源' }, { status: 404 });
      if (!inScope(detail)) return outsideScope();
      setCache(cacheKey, detail, DETAIL_CACHE_TTL);
      return NextResponse.json(detail);
    }
    if (animeAdapter(source)) {
      const cacheKey = `anime-detail:${source.url}|${id}`;
      const cached = fresh ? undefined : getCache<VideoDetail>(cacheKey); if (cached) return inScope(cached) ? NextResponse.json(cached) : outsideScope();
      const detail = await detailAnimeSource(source, id, req.signal);
      if (!inScope(detail)) return outsideScope();
      if (!detail.episodes.length) return NextResponse.json({ error: '动漫源尚未更新可用剧集' }, { status: 404 });
      setCache(cacheKey, detail, DETAIL_CACHE_TTL); return NextResponse.json(detail);
    }
    // 详情页根地址：显式 detail 优先，其次 baseUrl 参数，最后用接口地址的 origin 推导
    // （Apple CMS 的详情页通常与接口同域）。脏 URL 会让 new URL 抛错，由外层 catch 兜底
    const detailRoot = (source.detail || baseUrl || new URL(source.url).origin).replace(/\/+$/, '');
    const catalogIdentity = JSON.stringify([Boolean(source.isAdult || source.adultOnly), source.adultCatalog]);
    const cacheKey = `detail:${source.url}|${detailRoot}|${id}|${catalogIdentity}`;
    const cached = fresh ? undefined : getCache<VideoDetail>(cacheKey);
    if (cached) {
      return inScope(cached) ? NextResponse.json(cached) : outsideScope();
    }

    // 用户可控地址发起服务端请求，先过 SSRF 校验（协议白名单 + 内网/保留地址）
    const listVerdict = await checkUpstreamAllowed(source.url);
    if (!listVerdict.ok) {
      return NextResponse.json({ error: listVerdict.reason }, { status: 400 });
    }

    const resolved = await resolveCmsDetail(source, id, detailRoot, req.signal, { native: !adult });

    if (resolved && !inScope(resolved)) return outsideScope();
    if (!resolved || resolved.episodes.length === 0) {
      return NextResponse.json({ error: '未找到播放资源' }, { status: 404 });
    }
    setCache(cacheKey, resolved, DETAIL_CACHE_TTL);
    return NextResponse.json(resolved);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '获取详情失败' },
      { status: err instanceof BlockedDetailAddress ? 400 : 502 }
    );
  }
}
