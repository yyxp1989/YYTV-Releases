const fs = require('node:fs/promises');
const path = require('node:path');
const { dramaCard, id } = require('./hongguo-library.cjs');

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

/** Project local history without initializing the short-drama module or migrating its files. */
async function readLocalShortDramaHistory(directory) {
  const data = await readHistoryFile(directory, 'data.json', 32 * 1024 * 1024);
  const playback = await readHistoryFile(directory, 'data.playback.json', 16 * 1024 * 1024);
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

module.exports = { readLocalShortDramaHistory };
