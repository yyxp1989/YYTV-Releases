import { load } from 'cheerio';
import { plainSynopsis } from './synopsis';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { animeAdapter, isAnimeEpisodeReference } from './source-policy';
import { checkUpstreamAllowed } from './ssrf';
import { artworkUrl } from './artwork-url';
import type { SourceConfig, SearchResultItem, VideoDetail } from './types';

const XIFAN = 'https://api.xifanacg.com';
const TWO_K = 'https://www.2kdm.com';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(row) : [];
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const idOf = (value: unknown): string => /^\d{1,15}$/.test(String(value)) && Number(value) > 0 ? String(value) : '';
const positive = (value: unknown): number | undefined => Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 10000 ? Number(value) : undefined;
function cleanText(value: unknown): string { return load(`<div>${text(value)}</div>`)('div').text().trim().slice(0, 20000); }
async function bodyText(res: Response, max = 2 * 1024 * 1024): Promise<string> {
  if (!res.ok) { await res.body?.cancel(); throw new Error(`动漫源请求失败（HTTP ${res.status}）`); }
  const reader = res.body?.getReader(); if (!reader) throw new Error('动漫源返回空内容');
  let size = 0; const chunks: Uint8Array[] = [];
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > max) throw new Error('动漫源返回内容过大'); chunks.push(value); } }
  finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(url: string, init: RequestInit = {}): Promise<unknown> {
  return JSON.parse(await bodyText(await fetchUpstream(url, { ...init, timeoutMs: 12000 })));
}
let publicKey: { value: string; expiresAt: number } | undefined;
let keyRequest: Promise<string> | undefined;
async function xifanPublicKey(): Promise<string> {
  if (publicKey && Date.now() < publicKey.expiresAt) return publicKey.value;
  // This is the site's published browser key, loaded at runtime; no maintainer or user credentials are bundled.
  keyRequest ??= (async () => {
    const data = row(await readJson('https://sub.creamycake.org/v1/css1.json'));
    const config = rows(data.mediaSources).find(s => s.id === 'xifan-dongman-next');
    const headers = text(row(row(config?.arguments).searchConfig).headers);
    const key = headers.match(/^apikey:\s*(sb_publishable_[A-Za-z0-9_-]{8,300})\s*$/m)?.[1];
    if (!key) throw new Error('稀饭动漫接口配置暂不可用');
    publicKey = { value: key, expiresAt: Date.now() + 86400000 }; return key;
  })().finally(() => { keyRequest = undefined; });
  return keyRequest;
}
async function xifanRequest(endpoint: 'search_animes' | 'get_anime_detail' | 'play', body: Row, signal?: AbortSignal): Promise<unknown> {
  const key = await xifanPublicKey();
  const url = endpoint === 'play' ? `${XIFAN}/functions/v1/issue-web-playback` : `${XIFAN}/rest/v1/rpc/${endpoint}`;
  const res = await fetchUpstream(url, { method: 'POST', signal, timeoutMs: 12000, headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}`, Origin: 'https://next.xifanacg.com' }, body: JSON.stringify(body) });
  if (res.status === 401 || res.status === 403) { publicKey = undefined; await res.body?.cancel(); throw new Error('稀饭动漫暂时拒绝请求，请稍后重试'); }
  return JSON.parse(await bodyText(res));
}
function sourceFields(source: SourceConfig) { return { sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, typeName: '动漫' }; }
export async function searchAnimeSource(source: SourceConfig, keyword: string, signal?: AbortSignal): Promise<SearchResultItem[]> {
  if (animeAdapter(source) === 'xifan-next') {
    const data = await xifanRequest('search_animes', { search_term: keyword, page_number: 1, items_per_page: 50, sort_by: 'bangumi_score', sort_order: 'desc', filter_only_published: true }, signal);
    if (!Array.isArray(data)) throw new Error('稀饭动漫搜索返回格式异常');
    return rows(data).filter(item => idOf(item.id) && text(item.title)).map(item => ({ ...sourceFields(source), vodId: idOf(item.id), name: text(item.title), pic: artworkUrl(item.cover_url, XIFAN), year: String(item.release_year || item.year || '').match(/(?:19|20)\d{2}/)?.[0], remarks: text(item.remarks) || undefined, isEnd: item.is_finished === true, totalEpisodes: positive(item.total_episodes) }));
  }
  const data = row(await readJson(`${TWO_K}/index.php/ajax/suggest?mid=1&wd=${encodeURIComponent(keyword)}`, { signal, headers: { 'User-Agent': UA } }));
  if (!Array.isArray(data.list)) throw new Error('2k 动漫搜索返回格式异常');
  return rows(data.list).filter(item => idOf(item.id) && text(item.name)).map(item => ({ ...sourceFields(source), vodId: idOf(item.id), name: text(item.name), pic: artworkUrl(item.pic, TWO_K) }));
}
export async function detailAnimeSource(source: SourceConfig, id: string, signal?: AbortSignal): Promise<VideoDetail> {
  if (!idOf(id)) throw new Error('无效的动漫影片编号');
  if (animeAdapter(source) === 'xifan-next') {
    const data = row(await xifanRequest('get_anime_detail', { p_id: Number(id) }, signal)), anime = row(data.anime);
    if (!text(anime.title)) throw new Error('稀饭动漫未找到影片详情');
    const groups = rows(data.sources).sort((a, b) => Number(/备用/.test(text(a.name))) - Number(/备用/.test(text(b.name))) || rows(b.episodes).length - rows(a.episodes).length);
    const entries = rows(groups[0]?.episodes).filter(ep => idOf(ep.id)).slice(0, 1000);
    const episodes = entries.map(ep => `https://next.xifanacg.com/anime/${id}/play/${idOf(ep.id)}`);
    const episodeLabels = entries.map(ep => {
      const name = text(ep.title), number = positive(ep.episode_number), kind = text(ep.kind);
      if (kind === 'main') return number ? `第${number}集` : name || '正片';
      if (kind === 'movie') return name || '正片';
      if (/pv|trailer|preview/i.test(kind)) return `PV / 预告${name ? ` · ${name}` : ''}`;
      return `${kind.toUpperCase() || '特别篇'}${number ? ` ${number}` : ''}${name ? ` · ${name}` : ''}`;
    });
    return { episodes, episodeLabels, videoInfo: { ...sourceFields(source), title: text(anime.title), year: String(anime.release_year || '').match(/(?:19|20)\d{2}/)?.[0], cover: artworkUrl(anime.cover_url, XIFAN), desc: cleanText(anime.description), area: text(anime.region), remarks: text(anime.remarks), totalEpisodes: positive(anime.total_episodes), isEnd: anime.is_finished === true } };
  }
  const html = await bodyText(await fetchUpstream(`${TWO_K}/voddetail/${id}.html`, { signal, timeoutMs: 12000, headers: { 'User-Agent': UA } }));
  return parseTwoKDetail(html, source, id);
}
export function parseTwoKDetail(html: string, source: SourceConfig, id: string): VideoDetail {
  const $ = load(html), title = $('.module-info-heading h1').first().text().trim();
  if (!title) throw new Error('2k 动漫详情返回格式异常');
  const episodeLists = $('.module-play-list-content').toArray();
  const channelNames = $('#y-playList .module-tab-item').map((_, el) => $(el).text()).get();
  const preferred = channelNames.findIndex(name => /网页/.test(name));
  const list = episodeLists[preferred >= 0 ? preferred : 0];
  const episodes: string[] = [], episodeLabels: string[] = [], seen = new Set<string>();
  if (list) $(list).find('a').each((_, el) => {
    const link = $(el).attr('href') || ''; const match = link.match(/^\/vodplay\/(\d+)-\d+-\d+\.html$/);
    if (!match || match[1] !== id || seen.has(link) || episodes.length >= 1000) return;
    seen.add(link); episodes.push(TWO_K + link); episodeLabels.push($(el).text().trim());
  });
  const info = $('.module-info-item').map((_, el) => $(el).text().trim()).get(), remarks = info.find(value => /^备注[：:]/.test(value))?.replace(/^备注[：:]\s*/, '');
  const total = remarks?.match(/^(?:全)?(\d+)\s*集(?:全|完结)?$/)?.[1];
  const tags = $('.module-info-tag').text();
  return { episodes, episodeLabels, videoInfo: { ...sourceFields(source), title, year: tags.match(/(?:19|20)\d{2}/)?.[0], cover: artworkUrl($('.module-info-poster img').attr('data-original') || $('.module-info-poster img').attr('src'), TWO_K), desc: plainSynopsis($('.module-info-introduction-content').html()) || plainSynopsis(info[0]), remarks, totalEpisodes: positive(total), isEnd: !!total && /全|完结/.test(remarks || '') } };
}
export function readTwoKPlayer(html: string): Row {
  const $ = load(html), script = $('script:not([src])').map((_, el) => $(el).text()).get().find(value => /\bvar\s+player_\w+\s*=/.test(value));
  const json = script?.replace(/^[\s\S]*?\bvar\s+player_\w+\s*=\s*/, '').trim().replace(/;$/, '');
  if (!json) throw new Error('2k 动漫播放页面尚未提供地址');
  return row(JSON.parse(json));
}
function mediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 16384) return;
  try { const u = new URL(value); if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && /\.(mp4|m3u8)$/i.test(u.pathname)) return u.href; } catch {}
}
export async function resolveAnimeEpisode(reference: string, signal?: AbortSignal, fresh = false): Promise<string> {
  if (!isAnimeEpisodeReference(reference)) throw new Error('无效的动漫分集地址');
  const key = `anime-media:${reference}`, cached = fresh ? undefined : getCache<string>(key); if (cached) return cached;
  let resolved: string | undefined;
  const target = new URL(reference);
  if (target.hostname === 'next.xifanacg.com') {
    const episodeId = target.pathname.split('/').pop()!;
    const data = row(await xifanRequest('play', { action: 'fallback', episode_id: Number(episodeId) }, signal));
    resolved = rows(data.candidates).map(candidate => mediaUrl(candidate.url)).find(Boolean) || mediaUrl(data.url);
  } else {
    const html = await bodyText(await fetchUpstream(reference, { signal, timeoutMs: 12000, headers: { 'User-Agent': UA } }));
    const player = readTwoKPlayer(html); let encoded = text(player.url);
    if (Number(player.encrypt) === 1) encoded = decodeURIComponent(encoded);
    if (Number(player.encrypt) === 2) encoded = decodeURIComponent(Buffer.from(encoded, 'base64').toString('utf8'));
    resolved = mediaUrl(encoded);
    if (!resolved) {
      const id = target.pathname.match(/^\/vodplay\/(\d+)-/)?.[1];
      if (!id || String(player.id) !== id || !/^[a-z\d_]{1,30}$/i.test(text(player.from)) || encoded.length > 12000) throw new Error('2k 动漫播放信息不完整');
      let nested = new URL('/addons/dp/player/index.php', TWO_K); nested.search = new URLSearchParams({ key: '0', id, from: text(player.from), url: encoded }).toString();
      for (let hop = 0; hop < 3 && !resolved; hop++) {
        const content = await bodyText(await fetchUpstream(nested.href, { signal, timeoutMs: 12000, headers: { 'User-Agent': UA, Referer: TWO_K + '/' } }));
        const value = content.match(/\bvar\s+config\s*=\s*\{[\s\S]*?"url"\s*:\s*("(?:\\.|[^"\\])*")/)?.[1];
        if (value) resolved = mediaUrl(JSON.parse(value));
        if (resolved) break;
        const redirect = content.match(/window\.location\.href\s*=\s*("(?:\\.|[^"\\])*")/)?.[1];
        if (!redirect) break;
        const next = new URL(JSON.parse(redirect), nested);
        if (next.origin !== TWO_K || !/^\/addons\/dp\/player\/(?:index|dp)\.php$/.test(next.pathname)) throw new Error('动漫解析页面跳转无效');
        nested = next;
      }
    }
  }
  if (!resolved) throw new Error('动漫源暂未提供可用播放地址');
  const verdict = await checkUpstreamAllowed(resolved); if (!verdict.ok) throw new Error(verdict.reason);
  // Signed media URLs are resolved on demand and retained for only one minute, never persisted as episode identity.
  setCache(key, resolved, 60000); return resolved;
}
