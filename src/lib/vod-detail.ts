import { cmsApiUrl, cmsRequestHeaders, parseDetail, parseDetailPageHtml } from './cms-parser';
import { fetchUpstream } from './fetch-utils';
import { checkUpstreamAllowed } from './ssrf';
import type { SourceConfig } from './types';

export class BlockedDetailAddress extends Error {}

export function requestCmsDetail(source: SourceConfig, id: string, signal: AbortSignal, timeoutMs = 10000) {
  return fetchUpstream(cmsApiUrl(source.url.replace(/\/+$/, ''), { ac: 'videolist', ids: id }), {
    timeoutMs, signal, headers: cmsRequestHeaders(),
  });
}

export async function resolveCmsDetail(source: SourceConfig, id: string, detailRoot: string, signal: AbortSignal) {
  const response = await requestCmsDetail(source, id, signal);
  let upstreamDetail;
  if (response.ok) {
    const data = await response.json();
    try {
      upstreamDetail = parseDetail(data, source);
      if (upstreamDetail.episodes.length) return upstreamDetail;
    } catch { /* Some sources only list episodes on their detail page. */ }
  } else await response.body?.cancel().catch(() => {});

  if (!/^https?:\/\//.test(detailRoot)) return null;
  const verdict = await checkUpstreamAllowed(detailRoot);
  if (!verdict.ok) throw new BlockedDetailAddress(verdict.reason);
  const page = await fetchUpstream(`${detailRoot}/index.php/vod/detail/id/${id}.html`, {
    timeoutMs: 10000, signal, headers: { 'User-Agent': cmsRequestHeaders()['User-Agent'] },
  });
  if (page.ok) {
    const detail = parseDetailPageHtml(await page.text(), source);
    if (upstreamDetail?.videoInfo.isAdult) {
      // 备用网页只补播放地址，保留 JSON 已提供的片目资料。
      const metadata = Object.fromEntries(Object.entries(upstreamDetail.videoInfo).filter(([, value]) => value !== undefined));
      detail.videoInfo = { ...detail.videoInfo, ...metadata };
    }
    if (source.isAdult || source.adultOnly) detail.videoInfo.isAdult = true;
    return detail;
  }
  await page.body?.cancel().catch(() => {});
  return null;
}
