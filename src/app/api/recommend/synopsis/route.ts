import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { sameTitle } from '@/lib/catalog';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { DOUBAN_HEADERS } from '@/lib/recommend-providers';
import { matchDoubanSuggestion } from '@/lib/recommend-ratings';
import { plainSynopsis } from '@/lib/synopsis';

export const runtime = 'nodejs';
const providerId = /^\d{1,12}$/;
const cacheTtl = 24 * 60 * 60_000;

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const params = new URL(req.url).searchParams;
  const title = params.get('title')?.trim() || '';
  const originalTitle = params.get('originalTitle')?.trim() || undefined;
  const year = params.get('year') || undefined;
  const doubanId = params.get('doubanId') || undefined;
  const bangumiId = params.get('bangumiId') || undefined;
  if (!title || title.length > 200 || (originalTitle && originalTitle.length > 200) ||
      (year && !/^(?:18|19|20)\d{2}$/.test(year)) ||
      [doubanId, bangumiId].some(id => id && !providerId.test(id))) {
    return NextResponse.json({ error: '影片身份信息无效' }, { status: 400 });
  }

  const key = 'synopsis:' + JSON.stringify([title, originalTitle, year, doubanId, bangumiId]);
  const cached = getCache<{ synopsis?: string; provider?: 'douban' | 'bangumi' }>(key);
  if (cached) return NextResponse.json(cached);
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(6500)]);
  const get = async (url: string, headers: Record<string, string>) => {
    const response = await fetchUpstream(url, { signal, headers });
    if (!response.ok) { await response.body?.cancel(); throw new Error('条目简介暂不可用'); }
    return response.json();
  };
  const matchesTitle = (...names: unknown[]) => names.some(name => typeof name === 'string' &&
    (sameTitle(name, title) || (originalTitle && sameTitle(name, originalTitle))));
  const result = (synopsis: string, provider: 'douban' | 'bangumi') => {
    const payload = { synopsis, provider };
    setCache(key, payload, cacheTtl);
    return NextResponse.json(payload);
  };

  try {
    if (bangumiId) {
      try {
        const subject = await get(`https://api.bgm.tv/v0/subjects/${bangumiId}`, { 'User-Agent': 'YYTV', Accept: 'application/json' });
        const synopsis = plainSynopsis(subject.summary);
        if (String(subject.id) === bangumiId && subject.type === 2 && matchesTitle(subject.name_cn, subject.name) && synopsis) {
          return result(synopsis, 'bangumi');
        }
      } catch { signal.throwIfAborted(); }
    }
    let id = doubanId;
    if (!id && year) {
      const matches = await get(`https://movie.douban.com/j/subject_suggest?${new URLSearchParams({ q: title })}`, DOUBAN_HEADERS);
      if (Array.isArray(matches)) id = matchDoubanSuggestion(matches, { title, originalTitle, year });
    }
    if (id && providerId.test(id)) {
      const subject = await get(`https://m.douban.com/rexxar/api/v2/movie/${id}`, DOUBAN_HEADERS);
      const synopsis = plainSynopsis(subject.intro) || plainSynopsis(subject.summary);
      if (String(subject.id) === id && matchesTitle(subject.title, subject.original_title) &&
          (doubanId || String(subject.year) === year) && synopsis) return result(synopsis, 'douban');
    }
    setCache(key, {}, 5 * 60_000);
    return NextResponse.json({});
  } catch {
    return NextResponse.json({});
  }
}
