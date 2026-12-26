const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const { episodeNumber } = require('./episode-directory.cjs');

// Compare only records for the same account and series. An identical video ID outranks stale numbering.
function compareProgress(a, b, series) {
  if (!b) return 1;
  if (!a.vid || a.vid !== b.vid) {
    const delta = episodeNumber(series, a.vid, a.index) - episodeNumber(series, b.vid, b.index);
    if (delta) return delta;
  }
  return a.positionMs - b.positionMs;
}

const INTERVAL = 15_000;
const MAX_DELAY = 5 * 60_000;
const BATCH_LIMIT = 20;
const RECOMMENDATION_MIN_EPISODES = 5;
const MEDIA_ID = /^[1-9]\d{0,18}$/;
const ACCOUNT_ID = /^[1-9]\d{0,29}$/;
const WATCH_ID = /^[0-9a-f-]{36}$/i;
const signed64 = id => typeof id === 'string' && MEDIA_ID.test(id) && BigInt(id) <= 9223372036854775807n;

function validRow(row) {
  return signed64(row?.seriesId) && signed64(row.vid) &&
    [row.index, row.at, row.positionMs].every(Number.isSafeInteger) &&
    row.index > 0 && row.index <= 10000 && row.at > 0 && row.positionMs >= 0 && row.positionMs <= 86400_000;
}

function writeSnapshot(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function progressPayloads(rows) {
  return {
    progress: { books: rows.map(row => ({
      book_id: row.seriesId, book_type: 2, item_id: row.vid, read_timestamp_ms: row.at,
      current_play_time: row.positionMs, vid_index: row.index, check_timestamp: true,
    })) },
    history: { update_datas: rows.map(row => ({
      book_id: JSON.rawJSON(row.seriesId), book_type: 2, vid: JSON.rawJSON(row.vid),
      is_delete: false, read_timestamp_ms: row.at, update_timestamp_ms: row.at,
      current_play_position: row.positionMs, player_accumulate_total_time: row.positionMs,
      vid_index: row.index, use_soft_delete: false,
    })) },
  };
}

class AccountProgress {
  constructor({ directory, readCloud, getCatalog, upload, now = Date.now }) {
    Object.assign(this, { directory, readCloud, getCatalog, upload, now });
    this.bindings = new WeakMap();
  }

  setAccount(id, generation) {
    if (this.closed || (id === this.active?.id && generation === this.active?.generation)) return;
    this.active?.controller.abort();
    clearTimeout(this.timer);
    this.timer = null;
    this.active = typeof id === 'string' && ACCOUNT_ID.test(id) ? {
      id, generation, controller: new AbortController(), delay: INTERVAL, nextAt: this.now(),
      recommendationEpisodes: new Map(), recent: new Map(), best: new Map(),
      file: path.join(this.directory, createHash('sha256').update(id).digest('hex') + '.json'),
    } : null;
    this.schedule();
  }

  read(state) {
    if (!state.rows) {
      try {
        const best = JSON.parse(fs.readFileSync(state.file + '.best', 'utf8'));
        for (const row of best) {
          if (signed64(row?.seriesId) && Number.isSafeInteger(row.index) && row.index > 0 && row.index <= 10000 &&
              Number.isSafeInteger(row.positionMs) && row.positionMs >= 0 && row.positionMs <= 86400_000) state.best.set(row.seriesId, row);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      try {
        const data = JSON.parse(fs.readFileSync(state.file, 'utf8'));
        if (data.version !== 1 || !Array.isArray(data.pending) || !data.pending.every(validRow)) throw new Error('短剧同步记录格式无效');
        state.rows = new Map(data.pending.map(row => [row.seriesId, row]));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        state.rows = new Map();
      }
    }
    return state.rows;
  }

  save(state, rows) {
    writeSnapshot(state.file, { version: 1, pending: [...rows.values()] });
    state.rows = rows;
  }

  best(seriesId) {
    if (!this.active) return;
    this.read(this.active);
    return this.active.best.get(seriesId);
  }

  remember(entries, catalog) {
    const state = this.active;
    if (!state) return;
    this.read(state);
    let changed = false;
    for (const row of entries) {
      if (!row.index || !signed64(row.seriesId)) continue;
      const prior = state.best.get(row.seriesId);
      if (compareProgress(row, prior, catalog?.series(row.seriesId)) <= 0) continue;
      const { seriesId, vid, index, positionMs, at } = row;
      state.best.set(seriesId, { seriesId, vid, index, positionMs, at });
      changed = true;
    }
    // Keep maxima separate so normal position ticks only rewrite the small upload queue.
    if (changed) writeSnapshot(state.file + '.best', [...state.best.values()]);
  }

  capture(sender, series, index, seconds, metadata, origin = 'regular') {
    const watchId = metadata?.yytvWatchId;
    if (!sender || typeof watchId !== 'string' || !WATCH_ID.test(watchId)) return;
    const seriesId = series?.series_id;
    const vid = series?.episodes?.find(episode => Number(episode.vid_index) === index && !episode.locked)?.vid;
    if (!signed64(seriesId) || !signed64(vid)) return;
    if (metadata.yytvWatchStart === true) {
      this.bindings.set(sender, { watchId, seriesId, vid, index, state: this.active, origin });
    }
    const binding = this.bindings.get(sender);
    const state = binding?.state;
    if (!state || state !== this.active || binding.watchId !== watchId ||
        binding.seriesId !== seriesId || binding.vid !== vid || binding.index !== index) return;
    if (!Number.isFinite(seconds) || seconds < 3) return;
    const duration = metadata.duration;
    const positionMs = Math.round((Number.isFinite(duration) && duration > 0 ? Math.min(seconds, duration) : seconds) * 1000);
    const row = { seriesId, vid, index, positionMs, at: this.now() };
    if (!validRow(row) || binding.origin === null) return;
    if (binding.origin === 'recommendation') {
      let watched = state.recommendationEpisodes.get(seriesId);
      if (!watched) state.recommendationEpisodes.set(seriesId, watched = new Set());
      if (watched.size < RECOMMENDATION_MIN_EPISODES) {
        if (Number.isFinite(metadata.yytvPlayedSeconds) && metadata.yytvPlayedSeconds >= 3) watched.add(vid);
        if (watched.size < RECOMMENDATION_MIN_EPISODES) return;
      }
    }
    const rows = this.read(state);
    const previous = rows.get(seriesId);
    if (compareProgress(row, previous, series) <= 0 || compareProgress(row, state.best.get(seriesId), series) <= 0) return;
    const threshold = metadata.paused || metadata.ended ? 1 : 1000;
    if ((previous?.vid === vid && Math.abs(previous.positionMs - positionMs) < threshold) ||
        Math.abs(binding.positionMs - positionMs) < threshold) return;
    row.title = series.series_title;
    row.cover = series.cover;
    row.episodeCount = series.total || series.episodes.length;
    this.save(state, new Map(rows).set(seriesId, row));
    binding.positionMs = positionMs;
    this.schedule();
  }

  checkpoints() {
    const state = this.active;
    if (!state) return [];
    // A successful upload can precede the updated cloud history by several reads.
    for (const [key, entry] of state.recent) {
      if (entry.until <= this.now()) state.recent.delete(key);
    }
    const latest = new Map([...state.recent].map(([key, entry]) => [key, entry.row]));
    try {
      for (const [key, row] of this.read(state)) latest.set(key, row);
    } catch { /* A damaged pending file must not hide cloud history. */ }
    return [...latest.values()];
  }

  schedule() {
    const state = this.active;
    if (!state || this.closed || this.timer || this.flight || state.blocked) return;
    try { if (!this.read(state).size) return; }
    catch { return; }
    const wait = Math.max(INTERVAL, state.nextAt - this.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
    this.timer.unref?.();
  }

  flush({ final = false } = {}) {
    if (this.flight) return this.flight;
    const state = this.active;
    if (!state || this.closed || state.blocked) return Promise.resolve();
    const wait = state.nextAt - this.now();
    if (wait > 0 && !(final && state.delay === INTERVAL && wait <= INTERVAL - 3000)) return Promise.resolve();
    let batch;
    try { batch = [...this.read(state).values()].slice(0, BATCH_LIMIT); }
    catch { return Promise.resolve(); }
    if (!batch.length) return Promise.resolve();
    clearTimeout(this.timer);
    this.timer = null;
    this.flight = this.send(state, batch).catch(error => {
      if (state !== this.active) return;
      const status = Number(error?.status);
      state.blocked = status === 400 || status === 403;
      state.delay = status === 429 ? MAX_DELAY : Math.min(MAX_DELAY, state.delay * 2);
    }).finally(() => {
      state.nextAt = this.now() + state.delay;
      this.flight = null;
      this.schedule();
    });
    return this.flight;
  }

  async send(state, batch) {
    const signal = state.controller.signal;
    const cloud = await this.readCloud(state.id, signal, batch.map(row => row.seriesId));
    signal.throwIfAborted();
    const rows = this.read(state);
    const checked = batch.map(row => rows.get(row.seriesId)).filter(row =>
      row && (!cloud.has(row.seriesId) || cloud.get(row.seriesId).index > 0));
    const catalog = await this.getCatalog?.();
    signal.throwIfAborted();
    const selected = checked.filter(row => {
      const remote = cloud.get(row.seriesId);
      const series = catalog?.series(row.seriesId);
      if (compareProgress(row, state.best.get(row.seriesId), series) <= 0) return false;
      if (!remote) return true;
      return compareProgress(row, remote, series) > 0;
    });
    if (selected.length) await this.upload(state.id, selected, signal);
    signal.throwIfAborted();
    for (const [key, entry] of state.recent) {
      if (entry.until <= this.now() || rows.has(key)) state.recent.delete(key);
    }
    this.remember(selected, catalog);
    for (const row of selected) state.recent.set(row.seriesId, { row, until: this.now() + 60_000 });
    const remaining = new Map(this.read(state));
    for (const row of checked) if (remaining.get(row.seriesId) === row) remaining.delete(row.seriesId);
    if (checked.length) this.save(state, remaining);
    state.delay = INTERVAL;
  }

  async close() {
    if (this.closed) return;
    const delivery = this.flush({ final: true });
    this.closed = true;
    clearTimeout(this.timer);
    let timer;
    try {
      await Promise.race([delivery, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
    } finally {
      clearTimeout(timer);
      this.active?.controller.abort();
      this.active = null;
    }
  }
}

module.exports = { AccountProgress, compareProgress, progressPayloads };
