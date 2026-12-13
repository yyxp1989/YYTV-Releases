import { cmsApiUrl, cmsRequestHeaders, parseDetail, parseDetailPageHtml } from './cms-parser';
import { fetchUpstream } from './fetch-utils';
import { cmsPageOk, readCmsPage } from './cms-service';
import { checkUpstreamAllowed } from './ssrf';
import type { SourceConfig } from './types';

export class BlockedDetailAddress extends Error {}

export function requestCmsDetail(source: SourceConfig, id: string, signal: AbortSignal, timeoutMs = 10000) {
  return fetchUpstream(cmsApiUrl(source.url.replace(/\/+$/, ''), { ac: 'videolist', ids: id }), {
    timeoutMs, signal, headers: cmsRequestHeaders(),
  });
}

export async function resolveCmsDetail(source: SourceConfig, id: string, detailRoot: string, signal: AbortSignal, options?: { timeoutMs?: number; allowInvalidJson?: boolean; native?: boolean }) {
  const native = options?.native !== false && !source.isAdult && !source.adultOnly;
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const url = cmsApiUrl(source.url.replace(/\/+$/, ''), { ac: 'videolist', ids: id });
  const response = await readCmsPage(url, 'detail', timeoutMs, signal, native);
  let upstreamDetail;
  if (response.error && !options?.allowInvalidJson) throw new Error(response.error);
  if (cmsPageOk(response) && !response.error) {
    try {
      upstreamDetail = parseDetail(response.body, source, response.episodes);
      if (upstreamDetail.episodes.length) return upstreamDetail;
    } catch { /* Some sources only list episodes on their detail page. */ }
  }

  if (!/^https?:\/\//.test(detailRoot)) return null;
  const verdict = await checkUpstreamAllowed(detailRoot);
  if (!verdict.ok) throw new BlockedDetailAddress(verdict.reason);
  const page = await readCmsPage(`${detailRoot}/index.php/vod/detail/id/${id}.html`, 'html', timeoutMs, signal, native);
  if (cmsPageOk(page) && typeof page.body === 'string') {
    const detail = parseDetailPageHtml(page.body, source, page.episodes);
    if (upstreamDetail?.videoInfo.isAdult) {
      // 备用网页只补播放地址，保留 JSON 已提供的片目资料。
      const metadata = Object.fromEntries(Object.entries(upstreamDetail.videoInfo).filter(([, value]) => value !== undefined));
      detail.videoInfo = { ...detail.videoInfo, ...metadata };
    }
    if (source.isAdult || source.adultOnly) detail.videoInfo.isAdult = true;
    return detail;
  }
  return null;
}
