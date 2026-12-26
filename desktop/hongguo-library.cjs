const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { atomicJSON } = require('./updater.cjs');

const POLL_MS = 2 * 60 * 60 * 1000;
const KINDS = ['favorites', 'pending', 'online', 'reservations'];
const idPattern = /^\d{1,30}$/;
const text = value => typeof value === 'string' ? value.trim() : '';
const id = value => {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return '';
  const s = String(value);
  return idPattern.test(s) && /[1-9]/.test(s) ? s : '';
};
const timestamp = value => {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0 || time > 8.64e15) return 0;
  return time < 1e10 ? time * 1000 : time;
};

function coverUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}

function dramaCard(row) {
  const seriesId = id(row?.series_id);
  const title = text(row?.series_title).slice(0, 200);
  if (!seriesId || !title) return null;
  return {
    id: seriesId, seriesId, title, cover: coverUrl(row.cover),
    description: text(row.description).slice(0, 1500),
    tags: Array.isArray(row.tags) ? row.tags.filter(tag => typeof tag === 'string' && tag.trim()).slice(0, 8).map(tag => tag.trim().slice(0, 30)) : [],
    total: Number(row.episode_count ?? row.total) || 0,
    episode: Number(row.vid_index) || 0, seconds: Number(row.currentTime) || 0,
  };
}

function parseLibrary(payload, kind) {
  const field = kind === 'favorites' ? 'video_shelf_info' : 'subscribe_items';
  const data = payload?.data;
  if (payload?.code == null || Number(payload.code) !== 0 || !data || !Object.hasOwn(data, field)) {
    throw new Error('红果账号接口暂不可用');
  }
  const rows = data[field] === null ? [] : data[field];
  if (!Array.isArray(rows)) throw new Error('红果账号列表格式已变化');
  const seen = new Set();
  return rows.flatMap(row => {
    const online = kind === 'online';
    const video = row?.subscribe_data || row?.video_data || row;
    const seriesId = id(video?.series_id) || id(row?.series_id) || id(row?.book_id);
    const itemId = kind === 'favorites' ? '' : id(row?.item_id);
    const title = (text(row?.series_title) || text(video?.title) || text(video?.book_name) || text(row?.book_name) || text(row?.name)).slice(0, 200);
    const key = seriesId || (itemId && !online && 'reservation:' + itemId);
    if (!key || !title) throw new Error('红果账号列表条目格式已变化');
    if (kind !== 'favorites' && row.is_online != null) {
      const explicit = [true, 1, 'true', '1'].includes(row.is_online) ? true
        : [false, 0, 'false', '0'].includes(row.is_online) ? false : null;
      if (explicit !== online) throw new Error('红果预约分类与返回状态不一致');
    }
    if (seen.has(key)) return [];
    seen.add(key);
    return [{
      id: key, seriesId, itemId, title,
      cover: [row.series_cover_url, video.cover, video.cover_url, video.thumb_url, row.thumb_url].map(coverUrl).find(Boolean) || '',
      description: (text(row.series_intro) || text(video.video_desc) || text(row.abstract) || text(row.item_desc)).slice(0, 1500),
      total: Number(video.episode_cnt ?? video.episode_count ?? row.episode_cnt) || 0,
      date: kind === 'favorites' ? timestamp(row.collect_time)
        : (online ? timestamp(video.first_visible_time) || timestamp(row.first_visible_time) : 0) || timestamp(row.schedule_publish_time),
      expected: text(row.expected_rec_text).slice(0, 120),
    }];
  });
}

function reservationKeys(row) {
  return [row.seriesId && 'series:' + row.seriesId, row.itemId && 'item:' + row.itemId].filter(Boolean);
}

function reservationState(snapshot, candidate) {
  if (!snapshot.signedIn) return 'login';
  const matches = row => row.itemId === candidate.itemId || row.seriesId === candidate.seriesId;
  if (snapshot.online.some(matches)) return 'online';
  if (snapshot.pending.some(matches)) return 'reserved';
  return snapshot.error ? 'unavailable' : 'available';
}

async function readJSON(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

class HongguoLibrary {
  constructor({ directory, invoke, readLegacy, publish, notify, reserved = () => {}, now = Date.now }) {
    Object.assign(this, { directory, invoke, readLegacy, publish, notify, reserved, now });
    this.jobs = new Map();
    this.localQueue = Promise.resolve();
    this.accountQueue = Promise.resolve();
    this.closed = false;
  }

  local(work) {
    const operation = this.localQueue.then(work);
    this.localQueue = operation.catch(() => {});
    return operation;
  }

  async localItems(change) {
    return this.local(async () => {
      const file = path.join(this.directory, 'local.json');
      const saved = await readJSON(file);
      let rows = saved?.items;
      if (!saved) {
        const legacy = await this.readLegacy();
        rows = legacy.filter(row => row?.favorite === true).map(row => dramaCard({
          series_id: row.id, series_title: row.title, cover: row.cover,
        })).filter(Boolean);
      }
      if (!Array.isArray(rows)) throw new Error('短剧本机收藏资料无法读取');
      if (change) {
        const card = dramaCard(change);
        if (!card) throw new Error('短剧收藏信息无效');
        const exists = rows.some(row => row.id === card.id);
        rows = exists ? rows.filter(row => row.id !== card.id) : [card, ...rows];
      }
      if (!saved || change) await atomicJSON(file, { items: rows });
      return rows;
    });
  }

  async status() {
    const status = await this.invoke('get-account-status');
    if (!status?.success) throw new Error('红果登录状态暂时无法读取');
    const accountId = status.signedIn && id(status.account?.id);
    const account = accountId ? { ...status.account, id: accountId } : null;
    if (this.accountId !== account?.id) this.accountChanged(account?.id);
    return account;
  }

  accountChanged(next) {
    if (this.accountId === next) return;
    this.accountId = next;
    this.generation = (this.generation || 0) + 1;
    this.lastPoll = 0;
  }

  accountFile(accountId, name) {
    return path.join(this.directory, createHash('sha256').update(accountId).digest('hex'), name + '.json');
  }

  async data(kind, force = false) {
    if (!KINDS.includes(kind)) throw new Error('短剧列表类型无效');
    const account = await this.status();
    if (!account || this.closed) return { signedIn: false, rows: [] };
    const key = kind === 'favorites' ? kind : 'reservations';
    const file = this.accountFile(account.id, key);
    const generation = this.generation;
    const before = await readJSON(file);
    if (this.generation !== generation || this.closed) return { signedIn: false, rows: [] };
    const flightKey = generation + ':' + key;
    if (!this.jobs.has(flightKey)) {
      if (!force && before?.at && this.now() - before.at < POLL_MS) return this.result(before, kind);
      const pending = this.refresh(key, account.id, file, before, generation).finally(() => this.jobs.delete(flightKey));
      this.jobs.set(flightKey, pending);
    }
    try {
      const current = await this.jobs.get(flightKey);
      if (this.closed || this.generation !== generation) return { signedIn: false, rows: [] };
      return this.result(current, kind);
    } catch {
      if (this.closed || this.generation !== generation) return { signedIn: false, rows: [] };
      return { ...this.result(before, kind), error: '暂时无法刷新红果账号数据，请稍后重试。' };
    }
  }

  result(snapshot, kind) {
    const online = snapshot?.online || [];
    const seen = new Set(snapshot?.seen || []);
    const unread = online.filter(row => reservationKeys(row).some(key => snapshot.notified?.includes(key))
      && !reservationKeys(row).some(key => seen.has(key)));
    const pending = () => (snapshot?.pending || []).map(row => ({ ...row, reservationGeneration: this.generation }));
    if (kind === 'reservations') return { signedIn: true, at: snapshot?.at || 0, pending: pending(),
      online, newIds: unread.map(row => row.id) };
    return {
      signedIn: true, rows: kind === 'pending' ? pending() : snapshot?.[kind] || [], at: snapshot?.at || 0,
      ...(kind === 'favorites' ? { favoriteGeneration: this.generation } : {}),
      limited: kind !== 'favorites',
      newIds: kind === 'online' ? unread.map(row => row.id) : [],
    };
  }

  async refresh(key, accountId, file, before, generation) {
    const fetchList = async kind => {
      const response = await this.invoke('yytv-account-library-read', kind, accountId);
      if (!response?.success || response.accountId !== accountId || generation !== this.generation) {
        throw new Error('红果账号已变化或请求失败');
      }
      return parseLibrary(response.payload, kind);
    };
    let snapshot, newlyOnline = [];
    if (key === 'favorites') {
      snapshot = { at: this.now(), favorites: await fetchList('favorites') };
    } else {
      const [pending, online] = await Promise.all([fetchList('pending'), fetchList('online')]);
      const remembered = new Set(before?.pendingKeys || (before?.pending || []).flatMap(reservationKeys));
      const notified = new Set(before?.notified || []);
      newlyOnline = online.filter(row => {
        const keys = reservationKeys(row);
        const isNew = keys.some(value => remembered.has(value)) && !keys.some(value => notified.has(value));
        for (const value of keys) remembered.delete(value);
        if (isNew) for (const value of keys) notified.add(value);
        return isNew;
      });
      for (const row of pending) for (const value of reservationKeys(row)) remembered.add(value);
      snapshot = { at: this.now(), pending, online, pendingKeys: Array.from(remembered).slice(-1000), notified: Array.from(notified).slice(-2000) };
    }
    if (this.closed || generation !== this.generation || (await this.status())?.id !== accountId) {
      throw new Error('红果账号已变化');
    }
    let confirmed = [];
    await this.local(async () => {
      if (this.closed || this.generation !== generation) return;
      if (key === 'reservations') snapshot.seen = (await readJSON(file))?.seen || [];
      await atomicJSON(file, snapshot);
      if (key === 'reservations' && (snapshot.pending.length || snapshot.online.length)) {
        confirmed = await this.confirmReservations(accountId, [...snapshot.pending, ...snapshot.online]).catch(() => []);
      }
    });
    if (this.closed || generation !== this.generation) return snapshot;
    this.publish(key);
    if (newlyOnline.length) this.notify(newlyOnline, accountId);
    for (const row of confirmed) this.reserved(row);
    return snapshot;
  }

  async confirmReservations(accountId, pending) {
    const file = this.accountFile(accountId, 'auto-reservations');
    const attempts = (await readJSON(file))?.items || [];
    const rows = [];
    const next = attempts.map(entry => {
      if (entry.cancelled || entry.confirmed || this.now() - entry.at > POLL_MS * 12) return entry;
      const match = pending.find(row => row.itemId === entry.itemId || row.seriesId === entry.seriesId);
      if (!match) return entry;
      rows.push(match);
      return { ...entry, confirmed: true };
    });
    if (rows.length) await atomicJSON(file, { items: next });
    return rows;
  }

  async markSeen(seriesId) {
    const account = await this.status();
    if (!account || this.closed) return;
    const generation = this.generation;
    const file = this.accountFile(account.id, 'reservations');
    const changed = await this.local(async () => {
      const snapshot = await readJSON(file);
      const row = snapshot?.online?.find(row => row.id === seriesId);
      if (!row || this.generation !== generation || this.closed) return;
      const seen = new Set(snapshot.seen || []);
      const keys = reservationKeys(row);
      if (keys.every(key => seen.has(key))) return;
      snapshot.seen = [...new Set([...seen, ...keys])].slice(-2000);
      await atomicJSON(file, snapshot);
      return true;
    });
    if (changed && this.generation === generation && !this.closed) this.publish('reservations');
  }

  accountAction(work) {
    const operation = this.accountQueue.then(work);
    this.accountQueue = operation.catch(() => {});
    return operation;
  }

  async refreshAfterWrite(kind) {
    await this.jobs.get(this.generation + ':' + kind)?.catch(() => {});
    return this.data(kind, true);
  }

  async removeFavorite(seriesId, generation) {
    if (typeof seriesId !== 'string' || !id(seriesId) || !Number.isSafeInteger(generation)) throw new Error('无效的收藏信息');
    return this.setFavorite(seriesId, false, this.accountId, generation);
  }

  setFavorite(seriesId, enabled, expectedAccount, expectedGeneration) {
    return this.accountAction(async () => {
      const account = await this.status();
      if (this.closed || !account || account.id !== expectedAccount) throw new Error('红果账号已变化，请重试');
      const generation = this.generation;
      if (expectedGeneration !== undefined && generation !== expectedGeneration) throw new Error('红果账号已变化，请刷新收藏');
      const before = await this.data('favorites', true);
      if (!before.signedIn || before.error || this.generation !== generation) throw new Error('暂时无法读取红果账号收藏');
      const saved = before.rows.some(row => row.id === seriesId);
      const next = enabled ?? !saved;
      if (saved === next) return { favorite: saved, cloud: true };
      const response = await this.invoke('yytv-account-library-write', 'favorites', account.id, seriesId, next).catch(() => null);
      if (this.closed || this.generation !== generation) throw new Error('红果账号已变化');
      const result = await this.refreshAfterWrite('favorites');
      if (!result.signedIn || result.error || this.generation !== generation || result.rows.some(row => row.id === seriesId) !== next) {
        throw new Error(response?.success ? '红果暂未同步收藏，请刷新确认' : '红果账号收藏未能保存');
      }
      return { favorite: next, cloud: true };
    });
  }

  importLocalFavorites() {
    return this.accountAction(async () => {
      const account = await this.status();
      if (!account || this.closed) throw new Error('请先登录红果账号');
      const generation = this.generation;
      const isCurrent = () => !this.closed && this.generation === generation;
      const ids = [...new Set((await this.localItems()).map(row => id(row.seriesId)).filter(Boolean))];
      if (!ids.length) return { added: 0, already: 0, pending: 0 };
      const before = await this.data('favorites', true);
      if (!before.signedIn || before.error || !isCurrent()) throw new Error('暂时无法读取红果账号收藏');
      const saved = new Set(before.rows.map(row => row.id));
      const missing = ids.filter(seriesId => !saved.has(seriesId));
      for (const [index, seriesId] of missing.entries()) {
        if (index) await delay(350);
        if (!isCurrent()) throw new Error('红果账号已变化，请刷新收藏');
        await this.invoke('yytv-account-library-write', 'favorites', account.id, seriesId, true).catch(() => null);
      }
      const result = missing.length ? await this.refreshAfterWrite('favorites') : before;
      if (!isCurrent()) throw new Error('红果账号已变化，请刷新收藏');
      const confirmed = new Set(result.signedIn && !result.error ? result.rows.map(row => row.id) : []);
      const added = missing.filter(seriesId => confirmed.has(seriesId)).length;
      return { added, already: ids.length - missing.length, pending: missing.length - added };
    });
  }

  async reservationState(candidate) {
    try { return reservationState(await this.data('reservations'), candidate); }
    catch { return 'unavailable'; }
  }

  cancelReservation(itemId, generation) {
    return this.accountAction(async () => {
      if (!id(itemId) || typeof itemId !== 'string' || !Number.isSafeInteger(generation)) throw new Error('无效的预约信息');
      const account = await this.status();
      const current = () => !!account && !this.closed && this.generation === generation;
      if (!current()) throw new Error('红果账号已变化，请刷新');
      const before = await this.data('reservations', true);
      const row = before.pending?.find(entry => entry.itemId === itemId);
      const matches = entry => entry.itemId === itemId || (row?.seriesId && entry.seriesId === row.seriesId);
      if (!current() || !before.signedIn || before.error || !row || before.online.some(matches)) {
        throw new Error('请刷新后确认该剧仍在待上线列表');
      }
      const response = await this.invoke('yytv-account-library-write', 'reserve', account.id, itemId, false).catch(() => null);
      if (!current()) throw new Error('红果账号已变化，请刷新');
      const after = await this.refreshAfterWrite('reservations');
      if (!current() || !after.signedIn || after.error || after.pending.some(matches) || after.online.some(matches)
          || !response?.success || response.accountId !== account.id) {
        throw new Error('暂未确认取消成功，请刷新预约列表');
      }
      await this.local(async () => {
        const attemptsFile = this.accountFile(account.id, 'auto-reservations');
        const items = (await readJSON(attemptsFile))?.items || [];
        const prior = items.find(entry => entry.itemId === itemId);
        const cancelled = { itemId, seriesId: row.seriesId || prior?.seriesId, cancelled: true, at: this.now() };
        await atomicJSON(attemptsFile, { items: [...items.filter(entry => entry.itemId !== itemId), cancelled] });
        const file = this.accountFile(account.id, 'reservations');
        const snapshot = await readJSON(file);
        if (!snapshot || snapshot.pending.some(matches)) return;
        const keys = reservationKeys(cancelled);
        snapshot.pendingKeys = snapshot.pendingKeys.filter(key => !keys.includes(key));
        await atomicJSON(file, snapshot);
      });
      return true;
    });
  }

  async reserve(candidate, expectedAccount, stillPlaying) {
    const status = await this.submitReservation(candidate, expectedAccount, stillPlaying, true);
    return status === 'reserved';
  }

  submitReservation(candidate, expectedAccount, allowedToSubmit, automatic = false) {
    return this.accountAction(async () => {
      const account = await this.status();
      if (!account || account.id !== expectedAccount || this.closed || !allowedToSubmit()) return 'unavailable';
      const generation = this.generation;
      const before = await this.data('reservations', true);
      if (this.closed || !allowedToSubmit()) return 'unavailable';
      if (!before.signedIn) return 'login';
      if (this.generation !== generation) return 'unavailable';
      const current = reservationState(before, candidate);
      if (current === 'reserved') return 'already-reserved';
      if (current !== 'available') return current;
      const file = this.accountFile(account.id, 'auto-reservations');
      const attempt = { itemId: candidate.itemId, seriesId: candidate.seriesId, at: this.now() };
      const allowed = await this.local(async () => {
        const attempts = (await readJSON(file))?.items || [];
        const prior = attempts.find(entry => entry.itemId === candidate.itemId);
        if ((prior && (!prior.cancelled || automatic)) || this.generation !== generation || this.closed || !allowedToSubmit()) return false;
        // A timeout can occur after the server has applied the write. Never replay it.
        const retained = attempts.filter(entry => entry !== prior);
        await atomicJSON(file, { items: [...retained.filter(entry => entry.cancelled),
          ...retained.filter(entry => !entry.cancelled).slice(-199), attempt] });
        return true;
      });
      if (this.closed || this.generation !== generation) return 'unavailable';
      if (!allowed) return 'unconfirmed';
      const response = await this.invoke('yytv-account-library-write', 'reserve', account.id, candidate.itemId, true).catch(() => null);
      if (response?.sessionExpired && response.accountId === account.id) {
        // An explicit rejection leaves this reservation available after signing in again.
        await this.local(async () => {
          const attempts = (await readJSON(file))?.items || [];
          await atomicJSON(file, { items: attempts.filter(entry => entry.confirmed || entry.itemId !== attempt.itemId || entry.at !== attempt.at) });
        });
        return 'login';
      }
      if (this.closed || this.generation !== generation) return 'unavailable';
      const result = await this.refreshAfterWrite('reservations');
      if (this.closed || this.generation !== generation) return 'unavailable';
      const confirmed = reservationState(result, candidate);
      return !result.error && ['reserved', 'online'].includes(confirmed) ? confirmed : 'unconfirmed';
    });
  }

  playlist(change = {}) {
    return this.local(async () => {
      const file = path.join(this.directory, 'playlist.json');
      const saved = await readJSON(file);
      const rows = Array.isArray(saved?.rows) ? saved.rows : [];
      const next = { enabled: saved?.enabled !== false, rows };
      if (typeof change.enabled === 'boolean') next.enabled = change.enabled;
      if (change.add && !rows.some(row => row.id === change.add.id)) next.rows = [...rows, change.add].slice(0, 100);
      if (change.remove?.length) next.rows = rows.filter(row => !change.remove.includes(row.id));
      if (next.enabled !== (saved?.enabled !== false) || next.rows !== rows) await atomicJSON(file, next);
      return next;
    });
  }

  prefetchOverride(seriesId, enabled, onlyIfUnset = false) {
    return this.local(async () => {
      const file = path.join(this.directory, 'prefetch.json');
      const overrides = (await readJSON(file)) || {};
      if (onlyIfUnset && typeof overrides[seriesId] === 'boolean') return overrides[seriesId];
      if (typeof enabled === 'boolean' && overrides[seriesId] !== enabled) {
        overrides[seriesId] = enabled;
        await atomicJSON(file, overrides);
      }
      return typeof overrides[seriesId] === 'boolean' ? overrides[seriesId] : null;
    });
  }

  poll() {
    if (this.closed || this.now() - this.lastPoll < POLL_MS) return Promise.resolve();
    if (!this.polling) this.polling = this.data('online').then(result => {
      if (result?.signedIn) this.lastPoll = this.now();
    }).finally(() => { this.polling = null; });
    return this.polling;
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([this.localQueue, this.accountQueue, this.polling, ...this.jobs.values()]);
  }
}

module.exports = { HongguoLibrary, POLL_MS, id, dramaCard, parseLibrary, coverUrl };
