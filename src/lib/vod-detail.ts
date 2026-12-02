import { cmsApiUrl, cmsRequestHeaders, parseDetail, parseDetailPageHtml } from './cms-parser';
import { fetchUpstream } from './fetch-utils';
import { checkUpstreamAllowed } from './ssrf';
import type { SourceConfig } from './types';

export class BlockedDetailAddress extends Error {}

export async function resolveCmsDetail(source: SourceConfig, id: string, detailRoot: string, signal: AbortSignal) {
  const response = await fetchUpstream(cmsApiUrl(source.url.replace(/\/+$/, ''), { ac: 'videolist', ids: id }), {
    timeoutMs: 10000, signal, headers: cmsRequestHeaders(),
  });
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
    if (source.isAdult || source.adultOnly || upstreamDetail?.videoInfo.isAdult) detail.videoInfo.isAdult = true;
    return detail;
  }
  await page.body?.cancel().catch(() => {});
  return null;
}
