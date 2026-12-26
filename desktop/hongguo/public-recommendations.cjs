const entities = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };

function decodeAttribute(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|quot|apos|amp|lt|gt);/gi, (entity, name) => {
    if (name[0] !== '#') return entities[name.toLowerCase()];
    const hex = name[1].toLowerCase() === 'x';
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function recommendationBlock(html, initial) {
  if (initial?.recommendationGroups?.related_list?.length || initial?.videoList?.length) return initial;
  // Read the SSR JSON argument as data. The script itself is never executed.
  for (const [, attrs] of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\bdata-fn-name=["']mergeLoaderData["']/.test(attrs)) continue;
    const encoded = /\bdata-fn-args=(?:"([^"]*)"|'([^']*)')/.exec(attrs);
    if (!encoded) continue;
    try {
      const [page, props] = JSON.parse(decodeAttribute(encoded[1] ?? encoded[2]));
      if (page !== 'detail_page' || !Array.isArray(props)) continue;
      const block = props.find(item => item?.key === 'recommendations' && item.routerDataFnName === 'p');
      if (typeof block?.routerDataFnArgs?.[0] === 'string') return JSON.parse(block.routerDataFnArgs[0]);
    } catch { /* The details remain useful if only the recommendation block changes. */ }
  }
  return initial;
}

function publicRecommendations(html, detail) {
  const recommendations = recommendationBlock(html, detail.recommendations);
  const list = recommendations?.recommendationGroups?.related_list ?? recommendations?.videoList;
  const format = /^(漫剧|真人剧|AI剧)(?:热播榜|榜)/i.exec(detail.seriesSocialInfo?.rank_label || '')?.[1];
  return {
    yytv_format: format || '',
    yytv_recommendations: Array.isArray(list) ? list.slice(0, 32).flatMap(row => {
      if (typeof row?.series_id !== 'string' || !/^\d{6,30}$/.test(row.series_id) || typeof row.series_name !== 'string') return [];
      const title = row.series_name.trim().slice(0, 200);
      if (!title) return [];
      return [{ series_id: row.series_id, series_title: title,
        cover: typeof row.series_cover === 'string' ? row.series_cover.slice(0, 4096) : '',
        episode_count: Number(row.episode_cnt) || 0,
        tags: Array.isArray(row.tags) ? row.tags.filter(tag => typeof tag === 'string').slice(0, 10) : [] }];
    }) : [],
  };
}

function publicFeed(html, page) {
  const entries = payload => payload?.response?.error_code === 'OK' && Array.isArray(payload.response.items)
    ? payload.response.items.map(item => item?.detail) : [];
  let initial = entries(page?.initialHomeFeed);
  if (!initial.length) {
    for (const [, attrs] of html.matchAll(/<script\b([^>]*)>/gi)) {
      if (!/\bdata-fn-name=["']r["']/.test(attrs)) continue;
      const args = /\bdata-fn-args=(?:"([^"]*)"|'([^']*)')/.exec(attrs);
      if (!args) continue;
      try {
        const [route, key, payload] = JSON.parse(decodeAttribute(args[1] ?? args[2]));
        if (route === 'page' && key === 'initialHomeFeed') initial = entries(payload);
        if (initial.length) break;
      } catch { /* The public homepage sections remain available. */ }
    }
  }
  const seen = new Set();
  const normalize = list => list.slice(0, 120).flatMap(row => {
    const title = row?.series_name || row?.series_title;
    if (typeof row?.series_id !== 'string' || !/^\d{6,30}$/.test(row.series_id) ||
        typeof title !== 'string' || !title.trim() || seen.has(row.series_id) ||
        row.accessible_episode_cnt === 0) return [];
    seen.add(row.series_id);
    return [{ series_id: row.series_id, series_title: title,
      cover: row.series_cover, description: row.series_intro,
      tags: Array.isArray(row.tags) ? row.tags : row.category_list?.map?.(tag => tag?.name), episode_count: row.episode_cnt }];
  });
  const results = normalize(initial);
  const sections = Array.isArray(page?.homeSections) ? page.homeSections : [];
  const reserve = normalize(sections.flatMap(section => Array.isArray(section?.video_list) ? section.video_list : []));
  if (!results.length && !reserve.length) throw new Error('红果官网推荐暂时无法读取');
  return { success: true, results, reserve };
}

module.exports = { publicRecommendations, publicFeed };
