const { publicFeed, publicRecommendations } = require('./hongguo/public-recommendations.cjs');
const { groups } = require('./hongguo/rankings.json');
const origin = 'https://hongguoduanju.com';
const boards = new Set(Object.entries(groups).flatMap(([name, group]) =>
  group.boards.map(board => board + (name === 'all' ? '' : '-' + name) + '-drama')));
function pageData(html) {
  const match = /_ROUTER_DATA\s*=\s*/.exec(html);
  if (!match) throw Error('官网页面资料缺失');
  const offset = match.index + match[0].length;
  const end = html.indexOf('</script>', offset);
  if (end < 0) throw Error('官网页面资料不完整');
  const json = html.slice(offset, end).split(/;\s*(?:function\s|$)/, 1)[0];
  // Parse only the serialized data. Never run downloaded scripts.
  const page = Object.values(JSON.parse(json).loaderData).find(row => row && !row.redirect);
  if (!page || page.isSuccess === false) throw Error('官网页面不可用');
  return page;
}

function catalog(html, { category, page = 1 }) {
  const data = pageData(html);
  if (category === 'yytv-feed') return publicFeed(html, data);
  const ranked = boards.has(category);
  const content = ranked ? data.content : data;
  if ((!ranked && data.categoryRoute?.contentType !== category) ||
      (ranked && new URL(data.canonicalUrl, origin).pathname !== '/rank/' + category) ||
      content?.pagination?.pageNum !== page || content.isSuccess === false) throw Error('官网目录不匹配');
  const rows = ranked ? content.rankList : content.recommendList;
  const results = rows.flatMap(row => {
    const series_id = row.seriesId || row.series_id;
    if (typeof series_id !== 'string' || !/^\d{6,30}$/.test(series_id)) return [];
    const upcoming = row.reservationOnly === true;
    if (!upcoming && row.accessible_episode_cnt === 0) return [];
    const tags = (Array.isArray(row.tags) ? row.tags : []).filter(tag => typeof tag === 'string')
      .flatMap(tag => ranked ? tag.split(' · ') : [tag]).slice(0,4);
    return [{ series_id, series_title: row.title || row.series_name, cover: row.cover || row.series_cover,
      description: ranked ? row.description : '', tags, episode_count: ranked ? 0 : row.episode_cnt,
      rank: row.rank, heat: row.heatText || row.primaryMetricText, upcoming, expected: row.expectedPublishText }];
  });
  const genres = (data.selectorList || []).flatMap(section => section.items.map(item => ({
    label: item.show_name, slug: item.selector_item_id,
  })));
  return { success: true, page, totalPages: content.pagination.totalPages, results, genres };
}

function details(html, key) {
  const page = pageData(html);
  const row = page.seriesDetail;
  if (!row || row.series_id !== key) throw Error('官网剧集编号不匹配');
  const info = row.series_episode_info;
  const time = Number(row.first_visible_time);
  return { success: true, series_id: key, series_title: row.series_name,
    series_group_id: row.season_info?.series_group_id ?? null, series_status: info?.series_status,
    aired_episode_count: info?.episode_cnt ?? row.episode_cnt, episode_label: row.episode_right_text,
    tags: row.tags, cover: row.series_cover, description: row.series_intro,
    cast: (row.celebrities || []).map(p => p.nickname), rating: Number(page.seriesSocialInfo?.rating),
    published_at: time > 0 ? time * (time < 1e12 ? 1000 : 1) : 0,
    reviews: (page.seriesSocialInfo?.reviews?.reviews || []).flatMap(row =>
      typeof row?.content === 'string' ? [row.content] : []),
    ...publicRecommendations(html, page) };
}

class ShortPublic {
  pending = new Map();
  constructor(request = fetch) { this.request = request; }
  async get(path, parse) {
    const cached = this.pending.get(path);
    if (cached?.expires > Date.now()) return cached.promise;
    const entry = { expires: Infinity };
    entry.promise = (async () => {
      const response = await this.request(origin + path, {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/132.0 Safari/537.36' },
      });
      if (!response.ok) throw Error('官网目录 HTTP ' + response.status);
      const parts = [];
      let size = 0;
      for await (const chunk of response.body) {
        if ((size += chunk.length) > 8388608) throw Error('官网页面过大');
        parts.push(chunk);
      }
      const value = parse(Buffer.concat(parts).toString());
      entry.expires = Date.now() + 30000;
      return value;
    })().catch(error => { this.pending.delete(path); throw error; });
    if (this.pending.size >= 96) this.pending.delete(this.pending.keys().next().value);
    this.pending.set(path, entry);
    return entry.promise;
  }
  detail(key) {
    if (!/^\d{1,30}$/.test(key)) throw Error('无效的剧集编号');
    return this.get('/detail?series_id=' + key, html => details(html, key));
  }
  browse(options) {
    const { category, page = 1, genre = '' } = options;
    const rank = boards.has(category);
    if (category === 'yytv-feed') return this.get('/', html => catalog(html, options));
    if ((!rank && !/^(comic|real|ai)-drama$/.test(category)) || !/^[a-z0-9-]{0,64}$/.test(genre) ||
        !Number.isInteger(page) || page < 1 || page > 50) throw Error('无效的目录');
    return this.get((rank ? '/rank/' : '/category/') + category + (genre ? '/' + genre : '') +
      (page > 1 ? '?page=' + page : ''), html => catalog(html, options));
  }
}
module.exports = { ShortPublic, catalog, details };
