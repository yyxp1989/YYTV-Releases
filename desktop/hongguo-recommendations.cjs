const { dramaCard, id } = require('./hongguo-library.cjs');
const { parseSeason } = require('./hongguo-playback.cjs');

const FORMATS = ['comic-drama', 'ai-drama', 'real-drama'];
const formatLabels = new Map([
  ['漫剧', 'comic-drama'], ['ai漫剧', 'comic-drama'], ['ai短剧', 'ai-drama'], ['ai剧', 'ai-drama'],
  ['真人短剧', 'real-drama'], ['真人剧', 'real-drama'],
]);
const contextTags = new Set(['短剧', '剧情', '都市', '现代', '古代', '当代']);
const plotDevices = new Set(['系统', '穿越', '重生', '逆袭', '异能', '大男主', '大女主']);
const aliases = new Map([['末日', '末世'], ['逃生', '求生'], ['绝地逃生', '求生']]);
const relatedGenres = new Map([['求生', '冒险'], ['无限流', '脑洞'], ['规则怪谈', '惊悚']]);
const MAX_TOPIC_PAGE = 8;
const PLAYER_CATALOG_BUDGET_MS = 5500;

function pacedCatalog(browse, interval = 450) {
  const queue = [];
  const pending = new Map();
  let active = 0, nextStart = 0, timer = null;
  const dispatch = () => {
    const now = Date.now();
    for (let index = queue.length - 1; index >= 0; index--) {
      if (queue[index].deadline <= Math.max(now, nextStart)) queue.splice(index, 1)[0].resolve(null);
    }
    if (timer || active >= 2 || !queue.length) return;
    const wait = nextStart - now;
    if (wait > 0) {
      timer = setTimeout(() => { timer = null; dispatch(); }, wait);
      return;
    }
    const job = queue.shift();
    active++;
    nextStart = Date.now() + interval;
    void Promise.resolve().then(() => browse(job.options)).then(result => {
      if (/\b(?:403|429)\b|请求过于频繁/.test(result?.error || '')) nextStart = Math.max(nextStart, Date.now() + 30_000);
      job.resolve(result);
    }, job.reject).finally(() => {
      active--;
      dispatch();
    });
    dispatch();
  };
  return (options, deadline = Infinity) => {
    const key = JSON.stringify(options);
    if (pending.has(key)) return pending.get(key);
    if (queue.length >= 32 || deadline <= Date.now() || deadline <= nextStart) return Promise.resolve(null);
    const request = new Promise((resolve, reject) => queue.push({ options, deadline, resolve, reject }))
      .finally(() => pending.delete(key));
    pending.set(key, request);
    dispatch();
    return request;
  };
}

function tagKey(tag) {
  const key = tag.normalize('NFKC').trim().toLowerCase();
  return aliases.get(key) || key;
}

function distinct(values) { return [...new Set(values)]; }

function workStem(title, seasonTitle) {
  const base = seasonTitle ? parseSeason(title, seasonTitle).base || title : title;
  return base.normalize('NFKC').replace(/^新(?=全球死考)|(?:3d版|真人版|漫剧版|动画版)$/gi, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
}

const deadExamStems = new Set(['全球死考刚下刑场你让我去考试', '全球死考刚下刑场你让我去考试啊', '全球死考罪名不朽', '罪名不朽']);

function sameWorkMatcher(current, seasonTitle) {
  const stem = workStem(current.title, seasonTitle);
  const original = current.original && workStem(current.original, seasonTitle);
  const knownAlias = deadExamStems.has(stem);
  return title => {
    const other = workStem(title, seasonTitle);
    return !!other && (other === stem || other === original || knownAlias && deadExamStems.has(other));
  };
}

function dramaVersions(current, related, seasons, seasonTitle, ip = []) {
  const excluded = new Set([current.seriesId, ...seasons.map(row => row.id)]);
  const sameWork = sameWorkMatcher(current, seasonTitle);
  // A different adaptation may have several seasons of its own. Show it once.
  const knownAlbums = new Set([current.albumId, ...ip.filter(row => excluded.has(row.id)).map(row => row.albumId)].filter(Boolean));
  const seen = new Set();
  const mapped = new Set(ip.filter(row => row.albumId || row.upcoming).map(row => row.id));
  const versions = [...ip].sort((a, b) => (a.seasonIndex || 1) - (b.seasonIndex || 1)).flatMap(row => {
    if (!row.albumId || knownAlbums.has(row.albumId) || excluded.has(row.id) || seen.has(row.id)
        || row.upcoming || !(row.episodes > 0) || !sameWork(row.title)) return [];
    const card = dramaCard({ series_id:row.id, series_title:row.title, cover:row.cover, total:row.episodes });
    if (!card) return [];
    knownAlbums.add(row.albumId);
    seen.add(row.id);
    return [card];
  });
  const others = related.filter(row => !mapped.has(row.seriesId)).flatMap(row => {
    if (row.pending || !row.playable || !row.total || excluded.has(row.seriesId) || seen.has(row.seriesId) || !sameWork(row.title)) return [];
    const card = dramaCard({ series_id: row.seriesId, series_title: row.title, cover: row.cover, description: row.description, total: row.total });
    if (!card) return [];
    seen.add(row.seriesId);
    return [card];
  });
  return [...versions, ...others].slice(0, 24);
}

function themeProfile(tags, description) {
  const keys = distinct(tags.map(tagKey)).filter(key => key && !formatLabels.has(key));
  const themes = keys.filter(key => !contextTags.has(key));
  const specific = themes.filter(key => key !== '脑洞' && !plotDevices.has(key));
  const extra = /末日|末世|尸潮|丧尸|天灾/.test(description) && !themes.includes('末世') ? ['末世'] : [];
  const genres = distinct([...themes, ...themes.map(key => relatedGenres.get(key)).filter(Boolean), ...extra, ...keys]);
  return { themes, primary: themes.slice(0, 3), specific, extra, genres };
}

function catalogFormats(pages, seriesIds) {
  const ids = new Set(seriesIds);
  return distinct(pages.filter(page => page.rows.some(row => ids.has(id(row?.series_id)))).map(page => page.category));
}

async function readCatalog(browse, category, genre, page = 1, deadline) {
  let result;
  try { result = await browse({ category, page, ...(genre ? { genre } : {}) }, deadline); } catch {}
  const available = result?.success === true && Array.isArray(result.results);
  return { category, genre, available, rows: available ? result.results : [],
    genres: available && Array.isArray(result.genres) ? result.genres : [],
    hasMore: available && (result.hasMore === true || result.totalPages > page) };
}

function genreSlug(genres, key) {
  return genres.find(genre => typeof genre?.label === 'string'
    && tagKey(genre.label) === key && /^[a-z0-9-]+$/.test(genre.slug))?.slug;
}

async function loadRecommendationCatalogs(browse, current, topic = '', onPartial) {
  const theme = themeProfile(current.tags, current.description);
  const declared = distinct(current.tags.map(tag => formatLabels.get(tagKey(tag))).filter(Boolean));
  if (!topic && !theme.specific.length && theme.themes.length < 2) return { theme, declared, pages: [] };
  const completed = [];
  const deadline = Date.now() + PLAYER_CATALOG_BUDGET_MS;
  const read = async (category, genre, page) => {
    if (!onPartial) return readCatalog(browse, category, genre, page);
    const remaining = deadline - Date.now();
    const empty = { category, genre, available: false, rows: [], genres: [], hasMore: false };
    if (remaining <= 0) return empty;
    let timer;
    const result = await Promise.race([
      readCatalog(browse, category, genre, page, deadline),
      new Promise(resolve => { timer = setTimeout(() => resolve(empty), remaining); }),
    ]).finally(() => clearTimeout(timer));
    if (result.available) {
      completed.push(result);
      onPartial({ theme, declared, pages: completed });
    }
    return result;
  };
  const base = await Promise.all((declared.length ? declared : FORMATS).map(category => read(category, '')));
  const known = catalogFormats(base, [current.seriesId]);
  const selected = known.length ? base.filter(page => known.includes(page.category)) : base;
  const filtered = await Promise.all(selected.flatMap(({ category, genres }) => {
    const keys = [topic, relatedGenres.get(topic), ...theme.genres].filter(Boolean);
    const slugs = distinct(keys.map(key => genreSlug(genres, key)).filter(Boolean)).slice(0, 3);
    return slugs.map(slug => read(category, slug));
  }));
  const pages = [...base, ...filtered];
  if (!topic) {
    const formats = declared.length ? declared : catalogFormats(pages, [current.seriesId]);
    if (formats.length === 1) {
      const future = filtered.filter(result => result.category === formats[0] && result.genre && result.hasMore);
      pages.push(...await Promise.all(future.map(source => read(source.category, source.genre, 2))));
    }
  }
  return { theme, declared, pages };
}

function recommendationFormats(current, { declared, pages }, seasons) {
  const exact = catalogFormats(pages, [current.seriesId]);
  return declared.length ? declared : exact.length ? exact : catalogFormats(pages, seasons.map(season => season.id));
}

function recommendDramas(current, catalogs, seasons, seasonTitle, versions = []) {
  const { theme, pages } = catalogs;
  const formats = recommendationFormats(current, catalogs, seasons);
  if (formats.length !== 1) return [];
  const excluded = new Set([current.seriesId, ...seasons.map(row => row.id), ...versions.map(row => row.id)]);
  const sameWork = sameWorkMatcher(current, seasonTitle);
  const matches = new Map();
  for (const { category, rows } of pages) {
    if (category !== formats[0]) continue;
    for (const item of rows) {
      const card = dramaCard(item);
      if (!card || excluded.has(card.id) || sameWork(card.title)) continue;
      const tags = card.tags.map(tagKey);
      const matching = theme.themes.filter(tag => tags.includes(tag));
      const specific = theme.specific.filter(tag => tags.includes(tag));
      if (matching.length < 2 && !specific.length) continue;
      const primary = theme.primary.filter(tag => tags.includes(tag)).length;
      const bonus = theme.extra.filter(tag => tags.includes(tag)).length;
      const score = primary * 1000 + matching.length * 100 + specific.length * 10 + bonus;
      if ((matches.get(card.id)?.score || 0) >= score) continue;
      const relevant = [...specific, ...matching, ...theme.extra];
      const prioritized = relevant.flatMap(key => card.tags.filter(tag => tagKey(tag) === key));
      card.tags = distinct([...prioritized, ...card.tags]);
      matches.set(card.id, { card, score });
    }
  }
  const seen = new Set();
  return [...matches.values()].sort((a, b) => b.score - a.score).flatMap(({ card }) => {
    const key = workStem(card.title, seasonTitle);
    if (seen.has(key)) return [];
    seen.add(key);
    return [card];
  }).slice(0, 18);
}

function mergePublicRecommendations(current, siteRows, catalogRows, seasonTitle) {
  const sameWork = sameWorkMatcher(current, seasonTitle);
  const seen = new Set([current.seriesId]);
  return [...siteRows.map(dramaCard), ...catalogRows].filter(card => {
    if (!card || seen.has(card.id) || sameWork(card.title)) return false;
    seen.add(card.id);
    return true;
  });
}

async function browseDramaTopic(browse, current, label, page) {
  const key = tagKey(label);
  const { declared, pages } = await loadRecommendationCatalogs(browse, current, key);
  const known = declared.length ? declared : catalogFormats(pages, [current.seriesId]);
  const formats = formatLabels.has(key) ? [formatLabels.get(key)] : known.length ? known : FORMATS;
  const sources = formats.flatMap(category => {
    const catalogs = pages.filter(catalog => catalog.category === category);
    const base = catalogs.find(catalog => !catalog.genre);
    const exact = genreSlug(base?.genres || [], key);
    const selected = exact ? catalogs.filter(catalog => catalog.genre === exact) : catalogs;
    return selected.map(catalog => ({ catalog, trusted: !!exact || formatLabels.has(key) }));
  });
  const loaded = await Promise.all(sources.filter(source => page === 1 || source.catalog.hasMore).map(async source => ({
    ...source, catalog: page === 1 ? source.catalog : await readCatalog(browse, source.catalog.category, source.catalog.genre, page),
  })));
  if (loaded.length && loaded.every(source => !source.catalog.available)) throw new Error('短剧标签暂时无法加载');
  const matches = new Map();
  for (const { catalog, trusted } of loaded) {
    for (const item of catalog.rows) {
      const card = dramaCard(item);
      if (!card || card.id === current.seriesId || matches.has(card.id)) continue;
      const matching = card.tags.filter(tag => tagKey(tag) === key);
      if (!trusted && !matching.length) continue;
      card.tags = distinct([...matching, ...card.tags]);
      matches.set(card.id, card);
    }
  }
  return { rows: [...matches.values()], hasMore: page < MAX_TOPIC_PAGE && loaded.some(source => source.catalog.hasMore) };
}

function recommendationFormatLabel(current, catalogs, seasons) {
  const formats = recommendationFormats(current, catalogs, seasons);
  if (formats.length !== 1) return '';
  return { 'comic-drama': '漫剧', 'ai-drama': 'AI剧', 'real-drama': '真人剧' }[formats[0]];
}

module.exports = { browseDramaTopic, dramaVersions, loadRecommendationCatalogs, MAX_TOPIC_PAGE, mergePublicRecommendations, pacedCatalog, recommendationFormatLabel, recommendDramas };
