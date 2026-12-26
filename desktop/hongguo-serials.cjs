const fs = require('node:fs/promises');
const { atomicJSON } = require('./updater.cjs');
const { POLL_MS, dramaCard, id } = require('./hongguo-library.cjs');

// Never retire a follow on conflicting evidence or a stale, shorter directory.
function serialInfo(key, detail, core) {
  const info = detail?.success && id(detail.series_id) === key ? detail : null;
  if (!core || core.id !== key || !core.serialStatus) return info;
  const count = value => Number.isSafeInteger(value) && value > 0 && value <= 10000 ? value : 0;
  const aired = count(info?.aired_episode_count);
  const total = count(core.count);
  const state = core.serialStatus === 'finished' ? 1 : core.serialStatus === 'ongoing' ? 0 : undefined;
  const conflicting = [0, 1].includes(info?.series_status) && info.series_status !== state;
  const uncertain = conflicting || (state === 1 && aired && total && aired !== total);
  return { ...info, success:true, series_id:key, series_title: info?.series_title || core.title,
    cover: info?.cover || core.cover, aired_episode_count: Math.max(aired, total),
    series_status: uncertain ? undefined : state, episode_label: info?.episode_label || core.statusText };
}

// Track the last episode actually covered by a finish or manual mark, independently
// of both the current directory length and whether the user opened a notification.
class ShortDramaSerials {
  constructor({ file, watched, lookup, publish, notify }) {
    Object.assign(this, { file, watched, lookup, publish, notify });
    this.queue = Promise.resolve();
    this.checks = new Map();
  }

  load() {
    if (this.state) return this.state;
    this.loading ??= this.read().finally(() => { this.loading = null; });
    return this.loading;
  }

  async read() {
    try {
      this.state = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const rows = {};
      for (const card of await this.watched()) {
        if (card.total > 0) rows[card.seriesId] = this.candidate(card, card.total);
      }
      const initial = { rows, dismissed: {} };
      await atomicJSON(this.file, initial);
      this.state = initial;
    }
    return this.state;
  }

  candidate(card, episode) {
    return { id: card.seriesId, seriesId: card.seriesId, title: card.title, cover: card.cover,
      total: episode, through: episode, status: 'pending', unread: false };
  }

  change(edit) {
    const result = this.queue.then(async () => {
      const state = await this.load();
      const next = { rows: { ...state.rows }, dismissed: { ...state.dismissed } };
      if (!edit(next)) return;
      await atomicJSON(this.file, next);
      this.state = next;
      this.publish();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  async snapshot() {
    await this.queue;
    const { rows } = await this.load();
    return Object.values(rows).filter(row => row.status !== 'pending')
      .sort((a, b) => Number(b.unread) - Number(a.unread));
  }

  async follow(key) {
    const info = await this.lookup(key);
    const card = dramaCard({ ...info, episode_count: info?.aired_episode_count });
    if (this.closed || !info?.success || card?.seriesId !== key || info.series_status !== 0 ||
        !Number.isSafeInteger(card.total) || card.total < 1 || card.total > 10000) {
      throw new Error('暂时无法确认短剧连载状态');
    }
    await this.change(({ rows, dismissed }) => {
      if (this.closed) throw new Error('短剧模块正在关闭');
      const previous = rows[key];
      if (previous?.status === 'ongoing') return false;
      if (previous?.status === 'completed') throw new Error('短剧已完结');
      rows[key] = { ...this.candidate(card, card.total), status: 'ongoing', checkedAt: Date.now(),
        through: previous?.through ?? dismissed[key]?.through ?? 0 };
      delete dismissed[key];
      return true;
    });
  }

  async track(card, episode, finished) {
    if (!Number.isSafeInteger(episode) || episode <= 0 || episode > 10000) return;
    const key = card.seriesId;
    let changed = false;
    await this.change(({ rows, dismissed }) => {
      if (dismissed[key]) return false;
      const row = rows[key];
      if (row && (episode <= row.through || (!finished && episode <= row.total))) return false;
      changed = true;
      const through = finished ? episode : row?.through || 0;
      if (row?.status === 'completed' && through >= row.total) delete rows[key];
      else if (row) rows[key] = { ...row, through, total: Math.max(row.total, episode),
        unread: episode < row.total && row.unread };
      else rows[key] = { ...this.candidate(card, episode), through };
      return true;
    });
    if (changed) await this.check(key, true);
  }

  update(key, remove) {
    return this.change(({ rows, dismissed }) => {
      if (!rows[key]) return false;
      if (remove) {
        dismissed[key] = { through: rows[key].through };
        delete rows[key];
      } else {
        if (!rows[key].unread) return false;
        rows[key] = { ...rows[key], unread: false };
      }
      return true;
    });
  }

  async poll(force = false) {
    await this.queue;
    const { rows } = await this.load();
    for (const key of Object.keys(rows)) {
      if (this.closed) return;
      await this.check(key, force);
    }
  }

  check(key, force) {
    const row = this.state.rows[key];
    if (this.closed || !row || row.status === 'completed') return;
    if (!force && Date.now() - (row.checkedAt || 0) < POLL_MS) return;
    if (!this.checks.has(key)) {
      const request = this.refresh(key).finally(() => this.checks.delete(key));
      this.checks.set(key, request);
    }
    return this.checks.get(key);
  }

  async refresh(key) {
    const info = await this.lookup(key).catch(() => null);
    if (this.closed || !info?.success || id(info.series_id) !== key) return;
    const count = info.aired_episode_count;
    if (!Number.isSafeInteger(count) || count < 1 || count > 10000) return;
    const completed = info.series_status === 1;
    const ongoing = info.series_status === 0;
    let notice;
    await this.change(({ rows }) => {
      const row = rows[key];
      if (!row || this.closed || count < row.total) return false;
      // A verified new episode still matters when the two status fields disagree.
      if (!completed && !ongoing && (row.status !== 'ongoing' || count <= row.total)) return false;
      if (completed && ((row.status === 'pending' && count === row.total) || row.through >= count)) {
        delete rows[key];
      } else {
        const increased = count > row.total;
        rows[key] = { ...row, total: count, status: completed ? 'completed' : 'ongoing',
          unread: increased || row.unread, checkedAt: Date.now(), cover: info.cover || row.cover };
        if (increased) notice = rows[key];
      }
      return true;
    });
    if (notice && !this.closed) this.notify(notice);
  }

  async close() {
    this.closed = true;
    await this.queue;
  }
}

module.exports = { ShortDramaSerials, serialInfo };
