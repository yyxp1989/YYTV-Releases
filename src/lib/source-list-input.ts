import { describeParseStats, parseSubscriptionJson, parseSubscriptionPayload, withSkipped } from './tvbox-parser';
import { hgPayloadFromPackage } from './hg-source';
import { checkLiveUrlAllowed, isValidProxyUrl } from './ssrf';
import { SOURCE_IMPORT_MAX_BYTES } from './source-import';
import type { SourceListPayload } from './types';
import { readVodCollections } from './vod-collection-format';

/** Bound both local uploads and remote subscription bodies, even without Content-Length. */
export async function readSourceListText(input: { body: ReadableStream<Uint8Array> | null; headers: Headers }): Promise<string> {
  const declared = Number(input.headers.get('content-length'));
  if (declared > SOURCE_IMPORT_MAX_BYTES) throw new Error('源 JSON 文件不能超过 2 MB');
  if (!input.body) throw new Error('源 JSON 内容为空');
  const reader = input.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > SOURCE_IMPORT_MAX_BYTES) throw new Error('源 JSON 文件不能超过 2 MB');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
}
export async function parseSourceListText(text: string, options: { sourceUrl?: string } = {}): Promise<SourceListPayload> {
  if (new TextEncoder().encode(text).byteLength > SOURCE_IMPORT_MAX_BYTES) throw new Error('源 JSON 文件不能超过 2 MB');
  // hg.json（HGhub 插件包）不是源列表：解析 manifest 后作为单条 hg 源导入，code 不在此执行。
  const hg = hgPayloadFromPackage(text, options.sourceUrl);
  if (hg) return hg;
  const data = parseSubscriptionJson(text);
  const parsed = readVodCollections(data) ?? parseSubscriptionPayload(data);
  const sources = parsed.sources.filter(source => isValidProxyUrl(source.url) && (!source.hg || isValidProxyUrl(source.hg.origin)));
  const liveSources: SourceListPayload['liveSources'] = [];
  for (let start = 0; start < parsed.liveSources.length; start += 16) {
    const checked = await Promise.all(parsed.liveSources.slice(start, start + 16).map(async source => {
      if (!(await checkLiveUrlAllowed(source.url)).ok) return null;
      return source.epg && !(await checkLiveUrlAllowed(source.epg)).ok ? { ...source, epg: undefined } : source;
    }));
    for (const source of checked) if (source) liveSources.push(source);
  }
  const stats = withSkipped(parsed.stats, 'invalidUrl', parsed.sources.length - sources.length + parsed.liveSources.length - liveSources.length);
  if (!sources.length && !liveSources.length) {
    const detail = describeParseStats(stats);
    throw new Error(detail ? `未找到可导入的源：${detail}` : '源列表为空');
  }
  return { ...parsed, sources, liveSources, stats };
}
