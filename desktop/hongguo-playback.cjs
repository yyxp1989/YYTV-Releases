const { dramaCard, id } = require('./hongguo-library.cjs');

const permittedDownloadActions = { stop: 'stop-download', retry: 'retry-task', reveal: 'open-folder', merge:'merge-downloads', 'reveal-merged':'reveal-merged' };
const downloadStates = new Set(['pending', 'downloading', 'stopped', 'failed', 'completed']);
const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const validIndex = value => Number.isSafeInteger(value) && value > 0 && value <= 10000;

function didFinishEpisode(index, time, metadata) {
  const duration = metadata?.duration;
  return validIndex(index) && metadata?.ended === true && Number.isFinite(time)
    && Number.isFinite(duration) && duration > 0
    && time >= duration - Math.min(1, duration * 0.01) && time <= duration + 1;
}

function manualEpisodes(record) {
  return Array.isArray(record?.yytvManualCompletedEpisodes) ? record.yytvManualCompletedEpisodes : [];
}

function episodeCompletions(record) {
  const episodes = Array.isArray(record?.yytvCompletedEpisodes) ? record.yytvCompletedEpisodes : [];
  return [...new Set([...episodes, record?.completedEpisode, ...manualEpisodes(record)].filter(validIndex))];
}

function seriesEpisodeIndices(series) {
  return [...new Set(playbackEpisodes(series?.episodes).map(episode => episode.index).filter(validIndex))];
}

function seriesCompletion(series, record) {
  const indices = seriesEpisodeIndices(series);
  const manual = new Set(manualEpisodes(record));
  return {
    episodes: episodeCompletions(record),
    markedWatched: indices.length > 0 && indices.every(index => manual.has(index)),
    total: Math.max(Number(series?.total) || 0, Number(record?.knownTotal) || 0, indices.length),
  };
}

function progressIndex(seriesRegistry, playback) {
  const progress = {};
  for (const series of seriesRegistry) {
    const seriesId = id(series?.series_id);
    const record = seriesId && playback[seriesId];
    if (!record) continue;
    const watched = (record.watched === true || Number(record.currentTime) > 0)
      && Number.isFinite(record.updatedAt) && Number.isSafeInteger(record.vid_index) && record.vid_index > 0;
    if (watched) {
      const total = Math.max(Number(series.total) || 0, Number(series.episode_count) || 0, series.episodes?.length || 0, record.knownTotal || 0);
      progress[seriesId] = { episode: record.vid_index, total,
        completed: total > 0 && Number.isInteger(record.completedEpisode) && record.completedEpisode >= total };
    }
    if (!series.forgotten && manualEpisodes(record).length) {
      const { markedWatched, total } = seriesCompletion(series, record);
      if (markedWatched) progress[seriesId] = { episode: watched ? record.vid_index : 0, total, completed: true };
    }
  }
  return progress;
}

function setManualCompletion(series, record, watched) {
  const { yytvManualCompletedEpisodes: _manual, ...original } = record || {};
  const indices = seriesEpisodeIndices(series);
  if (watched && !indices.length) throw new Error('请先加载短剧分集');
  if (watched) return { ...original, yytvManualCompletedEpisodes: indices };
  return Object.keys(original).length ? original : undefined;
}

function playbackEpisodes(rows) {
  return Array.isArray(rows) ? rows.flatMap(row => {
    const index = Number(row?.vid_index);
    return Number.isSafeInteger(index) && index > 0
      ? [{ index, vid: id(row.vid), title: text(row.title, 120), locked: row.locked === true }]
      : [];
  }) : [];
}

function normalizeDownloads(tasks, seasonTitle) {
  return Array.isArray(tasks) ? tasks.flatMap(task => {
    if (typeof task?.id !== 'string' || !downloadStates.has(task.status)) return [];
    const info = task.hongguoInfo;
    const seriesTitle = text(info?.series_title, 200);
    const seriesId = id(info?.series_id);
    const episode = Number(info?.vid_index);
    const series = seriesTitle && seriesId && validIndex(episode) && seasonTitle
      ? { seriesTitle, seriesId, episode, season: parseSeason(seriesTitle, seasonTitle).season || 1 } : {};
    return [{ id: task.id, title: text(task.title || task.filename, 200), status: task.status,
      progress: Math.max(0, Math.min(100, Number(task.progress) || 0)), error: text(task.error, 240), ...series }];
  }) : [];
}

const finaleSuffix = /([季部])?[\s:：·—-]*(?:完结篇?|\(完结篇?\)|【完结篇?】|\[完结篇?\])$/u;
const isSeasonFinale = title => typeof title === 'string' && finaleSuffix.test(title.normalize('NFKC').trim());

function parseSeason(title, seasonTitle) {
  const normalized = typeof title === 'string' ? title.normalize('NFKC').trim() : '';
  const seasonName = finaleSuffix.exec(normalized)?.[1] ? normalized.replace(finaleSuffix, '$1') : title;
  const parsed = seasonTitle(seasonName);
  if (parsed.explicit || parsed.invalid || typeof title !== 'string') return parsed;
  const compact = title.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const suffix = /^(.{3,}[^\d])([2-9]|[1-9]\d)$/.exec(compact);
  return suffix ? { base: suffix[1], season: Number(suffix[2]), explicit: true } : parsed;
}

function seasonGroup(detail, expectedId) {
  if (!detail?.success || id(detail.series_id) !== expectedId) return undefined;
  if (detail.series_group_id === null) return null;
  return id(detail.series_group_id) || undefined;
}

const comparableTitle = value => value.replace(/[\s\p{P}\p{S}]+/gu, '');
const MAX_SEASON_SEARCH_PAGES = 6;
const MAX_SEASON_CANDIDATES = 40;

function coreSeasonRows(items, current, seasonTitle, links) {
  if (!id(current?.relatedAlbumId) || !current.multiSeason) return null;
  // Within a Core album, a finale without a number gets its season from the album row.
  const parseAlbumTitle = title => parseSeason(text(title, 200).normalize('NFKC').trim().replace(finaleSuffix, '$1'), seasonTitle);
  const parsed = parseAlbumTitle(current.title);
  const base = comparableTitle(parsed.base || '');
  if (!base || parsed.invalid) return null;
  const pending = new Set(links.filter(row => row.pending).map(row => row.seriesId));
  const linked = new Map(links.filter(row => row.playable && !row.pending && validIndex(row.season))
    .map(row => [row.seriesId, row.season]));
  const rows = new Map();
  const seasonById = new Map();
  for (const row of items) {
    if (!id(row?.id) || pending.has(row.id) || !validIndex(row.number) || !validIndex(row.episodes)) continue;
    const card = dramaCard({ series_id: row.id, series_title: row.title, cover: row.cover, total: row.episodes });
    if (!card) continue;
    const part = parseAlbumTitle(card.title);
    const linkedSeason = linked.get(row.id);
    if (part.invalid || comparableTitle(part.base || '') !== base) {
      if (linkedSeason != null) return null;
      continue;
    }
    if ((linkedSeason != null && linkedSeason !== row.number) || (part.explicit && part.season !== row.number)) return null;
    const prior = rows.get(row.number);
    if (prior && prior.id !== card.id) return null;
    if (seasonById.has(card.id) && seasonById.get(card.id) !== row.number) return null;
    rows.set(row.number, { ...card, season: row.number });
    seasonById.set(card.id, row.number);
  }
  if (rows.size < 2 || !seasonById.has(current.id)) return null;
  return [...rows.values()].sort((a, b) => a.season - b.season);
}

async function findVerifiedSeasons(current, { seasonTitle, publicDetails, search, detail, relatedSeasons }) {
  const group = seasonGroup(detail, current.id);
  const title = text(detail?.series_title, 200) || current.title;
  const parsed = parseSeason(title, seasonTitle);
  const rows = [{ ...current, title, season: parsed.season || 1 }];
  // A successful official detail with no group is an independent title.
  if (group === null) return { rows, partial: false };
  if (!group || !parsed.base || parsed.invalid) return { rows, partial: true };

  const related = relatedSeasons?.(current.id).catch(() => []);
  let page = await search(parsed.base, 1).catch(() => null);
  let partial = !page?.success || page.partial === true;
  const candidates = [...(page?.results || [])];
  for (let number = 2; page?.success && page.hasMore && number <= MAX_SEASON_SEARCH_PAGES; number++) {
    page = await search(parsed.base, number).catch(() => null);
    if (!page?.success || page.partial) partial = true;
    if (page?.success) candidates.push(...(page.results || []));
  }
  partial ||= page?.hasMore === true;

  // Official season links provide candidates even when titles change between seasons.
  // All candidates still need the same group ID on their own detail pages.
  const base = comparableTitle(parsed.base);
  const links = await related ?? [];
  const upcoming = new Set(links.filter(row => row.pending).map(row => id(row.seriesId)));
  const possible = new Map();
  for (const row of links) {
    const seriesId = id(row.seriesId);
    if (seriesId && seriesId !== current.id && !upcoming.has(seriesId) && row.playable && validIndex(row.season)) {
      possible.set(seriesId, { linked: row });
    }
  }
  for (const item of candidates) {
    const seriesId = id(item?.series_id);
    if (!seriesId || seriesId === current.id || upcoming.has(seriesId)) continue;
    const season = parseSeason(item.series_title, seasonTitle);
    if (season.invalid || comparableTitle(season.base || '') !== base) continue;
    const candidate = possible.get(seriesId);
    if (!candidate?.search) possible.set(seriesId, { ...candidate, search: dramaCard(item) });
  }
  if (possible.size > MAX_SEASON_CANDIDATES) partial = true;
  const candidateIds = [...possible.keys()].slice(0, MAX_SEASON_CANDIDATES);
  for (let offset = 0; offset < candidateIds.length; offset += 8) {
    const batch = candidateIds.slice(offset, offset + 8);
    const records = await Promise.all(batch.map(seriesId => publicDetails(seriesId).catch(() => null)));
    for (const [index, record] of records.entries()) {
      const seriesId = batch[index];
      const candidateGroup = seasonGroup(record, seriesId);
      if (candidateGroup === undefined) partial = true;
      if (candidateGroup !== group) continue;
      const card = dramaCard(record);
      if (!card) { partial = true; continue; }
      const officialSeason = parseSeason(card.title, seasonTitle);
      const { linked, search } = possible.get(seriesId);
      const season = linked?.season ?? (officialSeason.invalid ? null : officialSeason.season);
      if (!validIndex(season)) { partial = true; continue; }
      const related = linked && dramaCard({ series_id: seriesId, series_title: card.title, cover: linked.cover, total: linked.total });
      rows.push({ ...card, cover: card.cover || related?.cover || search?.cover || '',
        total: card.total || related?.total || search?.total || 0, season });
    }
  }
  return { rows: rows.sort((a, b) => a.season - b.season), partial };
}

function adjacentSeason(rows, seriesId) {
  const selected = rows.find(row => row.id === seriesId);
  if (!selected || rows.filter(row => row.season === selected.season).length !== 1) return null;
  const matches = rows.filter(row => row.season === selected.season + 1);
  return matches.length === 1 ? matches[0] : null;
}

function remainingSeasons(rows, seriesId, partial) {
  const current = rows.find(row => row.id === seriesId);
  if (!current || new Set(rows.map(row => row.season)).size !== rows.length) return null;
  if (partial) {
    const next = adjacentSeason(rows, seriesId);
    return next ? [next] : [];
  }
  return rows.filter(row => row.id !== seriesId)
    .sort((a, b) => Number(a.season < current.season) - Number(b.season < current.season) || a.season - b.season);
}

function nextUnfinishedEpisode(episodes, completed) {
  const playable = episodes.filter(row => !row.locked);
  if (!playable.length || completed.includes(Math.max(...playable.map(row => row.index)))) return null;
  return playable.find(row => !completed.includes(row.index)) || playable[0];
}

module.exports = { adjacentSeason, coreSeasonRows, didFinishEpisode, episodeCompletions, findVerifiedSeasons, isSeasonFinale, nextUnfinishedEpisode, normalizeDownloads, parseSeason, permittedDownloadActions, playbackEpisodes, progressIndex, remainingSeasons, seasonGroup, seriesCompletion, setManualCompletion };
