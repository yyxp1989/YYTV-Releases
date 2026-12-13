const fs = require('node:fs');
const path = require('node:path');

// The upstream compatibility cache stores completed episodes as <stem>_<episode>[_quality].mp4.
const COMPAT_EPISODE = /^(?!\.tmp_)(.+)_(\d{3,})(?:_(?:720p|1080p))?\.mp4$/;

function cacheFileSize(file) {
  if (!file) return 0;
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? stat.size : 0;
  } catch { return 0; }
}

function findPlaybackCache({ seriesId, vid, vidIndex, quality, automatic, onlineCache, onlineCacheKey, compatPathFor }) {
  const qualities = automatic ? [...new Set([quality, '1080p', '720p', 'auto'])] : [quality];
  for (const variant of qualities) {
    const key = onlineCacheKey(vid, variant);
    const entry = onlineCache.get(key);
    if (entry?.complete && entry.seriesId === seriesId && entry.vidIndex === vidIndex
      && (entry.buffer?.byteLength > 0 || cacheFileSize(entry.filePath) > 0)) return { key, entry };
    const file = compatPathFor(seriesId, vidIndex, variant);
    const size = cacheFileSize(file);
    if (size > 1024 * 100) return { file, size };
  }
  return null;
}

function manageCompatCache(profile, clear = false, titles = new Map()) {
  const directory = path.join(profile, 'compat-cache');
  const result = { bytes: 0, count: 0, removed: 0, failed: 0 };
  let entries;
  try {
    if (!fs.lstatSync(directory).isDirectory()) throw new Error('短剧兼容缓存目录无效');
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return result;
    throw error;
  }
  for (const entry of entries) {
    const match = COMPAT_EPISODE.exec(entry.name);
    const episode = Number(match?.[2]);
    if (!entry.isFile() || !Number.isSafeInteger(episode) || episode < 1 || String(episode).padStart(3, '0') !== match[2]) continue;
    const file = path.join(directory, entry.name);
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile()) continue;
      if (clear) {
        try { fs.unlinkSync(file); result.removed++; continue; }
        catch (error) { if (error.code === 'ENOENT') continue; result.failed++; }
      }
      result.bytes += info.size;
      result.count++;
      recordCache(result, titles.get(match[1]), episode, info.size);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return result;
}

function manageOnlineCache(cache, sessions, discard, clear, titles = new Map()) {
  const activeKeys = new Set(), activeEntries = new Set();
  for (const session of sessions.values()) {
    activeKeys.add(session.cacheKey);
    activeEntries.add(session.entry);
  }
  const online = { bytes: 0, count: 0, protectedCount: 0, removed: 0, failed: 0 };
  for (const [key, entry] of [...cache]) {
    const inUse = activeKeys.has(key) || activeEntries.has(entry) || entry.disk?.readers > 0;
    if (inUse) online.protectedCount++;
    else if (clear) {
      discard(key);
      if (!entry.filePath || !fs.existsSync(entry.filePath)) { online.removed++; continue; }
      cache.set(key, entry);
      online.failed++;
    }
    online.bytes += entry.size;
    online.count++;
    recordCache(online, titles.get(String(entry.seriesId)), Number(entry.vidIndex), entry.size);
  }
  return online;
}

function createOnlineCacheCleanup(cleanup) {
  const pending = new Map();
  return {
    queue(seriesId, episode) {
      const key = `${seriesId}:${episode}`;
      if (pending.has(key)) return;
      const deadline = Date.now() + 4000;
      const schedule = () => {
        const timer = setTimeout(async () => {
          try {
            const result = await cleanup(seriesId, episode);
            if (pending.get(key) === timer && result?.busy && Date.now() < deadline) schedule();
          } catch { /* Cache cleanup must not interrupt the next episode. */ }
          finally { if (pending.get(key) === timer) pending.delete(key); }
        }, 200);
        timer.unref();
        pending.set(key, timer);
      };
      schedule();
    },
    close() {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}

function recordCache(result, title, episode, bytes) {
  if (typeof title !== 'string' || !title.trim()) return;
  const items = result.items ??= [];
  const name = title.trim().slice(0, 200);
  let item = items.find(item => item.title === name);
  if (!item) { item = { title: name, episodes: [], bytes: 0, count: 0 }; items.push(item); }
  if (Number.isSafeInteger(episode) && episode > 0 && !item.episodes.includes(episode)) item.episodes.push(episode);
  item.bytes += bytes;
  item.count++;
}

module.exports = { createOnlineCacheCleanup, findPlaybackCache, manageCompatCache, manageOnlineCache };
