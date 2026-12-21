const fs = require('node:fs/promises');
const path = require('node:path');
const { dramaCard, id } = require('./hongguo-library.cjs');
const { progressIndex } = require('./hongguo-playback.cjs');

// A long series can contain thousands of titles and cover URLs.
const shortFileLimits = { data: 128 * 1024 * 1024, playback: 16 * 1024 * 1024 };

async function readHistoryFile(directory, name, maxBytes) {
  const file = await fs.open(path.join(directory, name), 'r').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!file) return {};
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('短剧观看记录无法读取');
    const data = JSON.parse(await file.readFile('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('短剧观看记录格式无效');
    return data;
  } finally {
    await file.close();
  }
}

async function readLocalPlayback(directory) {
  return Promise.all([
    readHistoryFile(directory, 'data.json', shortFileLimits.data),
    readHistoryFile(directory, 'data.playback.json', shortFileLimits.playback),
  ]);
}

/** Project local history without initializing the short-drama module or migrating its files. */
async function readLocalShortDramaHistory(directory) {
  const [data, playback] = await readLocalPlayback(directory);
  if (!Array.isArray(data.series)) return [];
  const seen = new Set();
  return data.series.flatMap(series => {
    const seriesId = id(series?.series_id);
    if (!seriesId || series.forgotten || seen.has(seriesId)) return [];
    const current = playback[seriesId];
    const legacy = data.playback?.[seriesId];
    const row = !current || Number(legacy?.updatedAt) > (Number(current.updatedAt) || 0) ? legacy : current;
    const episode = row?.vid_index, timestamp = row?.updatedAt, seconds = Number(row?.currentTime);
    if (!Number.isSafeInteger(episode) || episode <= 3 || !Number.isFinite(timestamp) || timestamp <= 0 ||
        timestamp > 8.64e15 || (row.watched !== true && !(seconds > 0))) return [];
    const card = dramaCard({ ...series, total: Math.max(Number(series.total) || 0, series.episodes?.length || 0, Number(row.knownTotal) || 0, episode) });
    if (!card) return [];
    seen.add(seriesId);
    return [{ ...card, episode, seconds: Number.isFinite(seconds) ? Math.max(0, seconds) : 0, timestamp }];
  }).sort((a, b) => b.timestamp - a.timestamp).slice(0, 100);
}

async function readLocalShortDramaWatched(directory) {
  const [data, playback] = await readLocalPlayback(directory);
  if (!Array.isArray(data.series)) return [];
  const progress = progressIndex(data.series, { ...data.playback, ...playback });
  const cards = new Map();
  for (const series of data.series) {
    const seriesId = id(series?.series_id);
    if (!seriesId || series.forgotten || cards.has(seriesId)) continue;
    const watched = progress[seriesId];
    if (!watched?.completed) continue;
    const card = dramaCard({ ...series, episode_count: Math.max(watched.total, Number(series.episode_count) || 0) });
    if (card) cards.set(seriesId, card);
  }
  return [...cards.values()];
}

function accountShortDramaHistory(results) {
  const byId = new Map();
  for (const row of results) {
    const card = dramaCard(row);
    const timestamp = row?.updatedAt;
    if (!card || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > 8.64e15) continue;
    const episode = Number.isSafeInteger(card.episode) && card.episode > 0 ? card.episode : 0;
    if (!episode && !id(row.episode_id)) continue;
    if (byId.get(card.seriesId)?.timestamp >= timestamp) continue;
    const seconds = Number.isFinite(card.seconds) && card.seconds > 0 ? card.seconds : 0;
    byId.set(card.seriesId, { ...card, episode, seconds, timestamp });
  }
  return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp);
}

module.exports = { shortFileLimits, readLocalPlayback, accountShortDramaHistory, readLocalShortDramaHistory, readLocalShortDramaWatched };
