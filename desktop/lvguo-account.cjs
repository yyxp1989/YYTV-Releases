const { randomUUID } = require('node:crypto');
const { episodeNumber } = require('./hongguo/episode-directory.cjs');
const { id } = require('./hongguo-library.cjs');

const timestamp = value => Number(value) > 0 ? Number(value) * (Number(value) < 1e10 ? 1000 : 1) : 0;

function historyRows(data) {
  return (data?.items || []).flatMap(row => {
    const seriesId = id(row.seriesId);
    if (!seriesId || !row.title) return [];
    // lvguo-core Entry and LocalProgressRow use zero-based indices. YYTV stores episode numbers.
    const index = row.episodeIndex;
    const number = Number.isSafeInteger(index) && index >= 0 && index < 10000 ? index + 1 : 0;
    return [{ series_id: seriesId, series_title: row.title, cover: row.cover, episode_id: id(row.vid),
      vid_index: number, episode_count: row.episodeCount, currentTime: (Number(row.positionMs) || 0) / 1000,
      updatedAt: timestamp(row.time) }];
  });
}

function isReservationSessionExpired(error) {
  const status = Number(error?.mediaStatus ?? error?.status ?? error?.response?.status);
  if (status === 401) return true;
  if ((status >= 400 && status !== 403) || Number(error?.code) === 0) return false;
  const data = error?.data || error?.response?.data;
  return [error?.code, error?.error_code, error?.message, data?.error_msg, data?.code].some(value =>
    typeof value === 'string' && /HTTP\s+401\b|(?:cookie|session|login)_(?:invalid|expired)|invalid session|登录凭证已失效|请重新登录/i.test(value));
}

class LvguoAccount {
  constructor(core, { AccountProgress, directory, onExpired, getCatalog }) {
    Object.assign(this, { core, onExpired, getCatalog });
    this.queue = Promise.resolve();
    this.generation = 0;
    this.rows = [];
    this.progress = new AccountProgress({ directory,
      readCloud: (accountId, signal) => this.withAccount(accountId, async () => {
        signal.throwIfAborted();
        const rows = historyRows(await this.rpc('history.cloud', {}, signal));
        this.rows = rows;
        this.historyAt = Date.now();
        const times = new Map();
        for (const row of rows) times.set(row.series_id, Math.max(row.updatedAt, times.get(row.series_id) || 0));
        return times;
      }),
      upload: (accountId, entries, signal) => this.withAccount(accountId, async () => {
        signal.throwIfAborted();
        const catalog = await this.getCatalog?.();
        const rows = entries.map(row => ({
          seriesId: row.seriesId, vid: row.vid, pos: row.positionMs, ts: row.at,
          index: episodeNumber(catalog?.series(row.seriesId), row.vid, row.index) - 1,
          title: '', cover: '', episodeCount: 0, dirty: true, deleted: false,
        }));
        await this.rpc('progress.upload', { rows }, signal);
        this.historyAt = 0;
      }),
    });
  }

  run(work) {
    const task = this.queue.then(work);
    this.queue = task.catch(() => {});
    return task;
  }

  async rpc(action, params = {}, signal) {
    if (['history.cloud','progress.upload','favorites.list','favorite.set','reservations.list','reservation.set'].includes(action)) {
      params = { ...params, expectedUid: this.account?.id };
    }
    const deadline = AbortSignal.timeout(27_000);
    try {
      return (await this.core.call(action, params, signal ? AbortSignal.any([signal, deadline]) : deadline)).data;
    } catch (error) {
      const expired = isReservationSessionExpired(error);
      if (expired) {
        this.setAccount(null);
        await this.core.call('logout', {}, AbortSignal.timeout(2000)).catch(() => {});
        this.onExpired();
      }
      throw new Error(expired ? '红果登录已过期，请重新扫码登录' : '红果账号服务暂不可用，请稍后重试', { cause: error });
    }
  }

  setAccount(account) {
    if (account?.id !== this.account?.id) {
      this.rows = [];
      this.historyAt = 0;
      this.generation++;
      this.progress.setAccount(account?.id, this.generation);
    }
    this.account = account;
    this.statusAt = Date.now();
  }

  async current(force = false) {
    if (!force && Date.now() - (this.statusAt || 0) < 30_000) return this.account;
    const result = await this.rpc('me');
    const accountId = result.loggedIn && id(result.profile?.uid);
    if (result.loggedIn && !accountId) throw new Error('红果账号信息不完整');
    this.setAccount(accountId ? { id: accountId, nickname: result.profile.name || '红果用户' } : null);
    return this.account;
  }

  async withAccount(accountId, work) {
    return this.run(async () => {
      if ((await this.current())?.id !== accountId) throw new Error('红果账号已变化');
      return work();
    });
  }

  status() {
    return this.run(async () => {
      const account = await this.current();
      return { success: true, signedIn: !!account, account };
    });
  }

  startLogin() {
    return this.run(async () => {
      const result = await this.rpc('login.qr.start');
      if (typeof result.token !== 'string' || !result.token || typeof result.qr !== 'string') throw new Error('红果二维码无效');
      const loginId = randomUUID();
      this.login = { loginId, token: result.token };
      return { success: true, loginId, image: result.qr };
    });
  }

  pollLogin(loginId) {
    return this.run(async () => {
      const login = this.login;
      if (login?.loginId !== loginId) return { success: true, status: 'cancelled' };
      const result = await this.rpc('login.qr.poll', { token: login.token });
      if (result.state === 'waiting' || result.state === 'scanned') return { success: true, status: 'pending' };
      this.login = null;
      if (result.state !== 'confirmed') return { success: true, status: result.state === 'expired' ? 'expired' : 'cancelled' };
      this.setAccount(null);
      this.statusAt = 0;
      if (!await this.current(true)) throw new Error('红果扫码未完成');
      return { success: true, status: 'signed-in' };
    });
  }

  cancelLogin(loginId) {
    const login = this.login;
    if (!login || (loginId && login.loginId !== loginId)) return { success: true, ignored: true };
    this.login = null;
    void this.run(() => this.rpc('login.qr.cancel', { token: login.token })).catch(() => {});
    return { success: true };
  }

  logout() {
    this.cancelLogin();
    return this.run(async () => {
      await this.rpc('logout');
      this.setAccount(null);
      return { success: true };
    });
  }

  readYYTVLibrary(kind, accountId) {
    return this.withAccount(accountId, async () => {
      const favorite = kind === 'favorites';
      if (!favorite && kind !== 'online' && kind !== 'pending') throw new Error('红果列表类型无效');
      const { items } = await this.rpc(favorite ? 'favorites.list' : 'reservations.list', { online: kind === 'online' });
      if (!Array.isArray(items)) throw new Error('红果账号列表格式无效');
      const rows = favorite ? items.map(row => ({ series_id: row.seriesId, series_title: row.title,
        series_cover_url: row.cover, collect_time: row.time, episode_cnt: row.episodeCount }))
        : items.map(row => ({ item_id: row.itemId || (row.online ? undefined : row.seriesId), is_online: row.online,
          schedule_publish_time: row.time, expected_rec_text: row.publishText, subscribe_data: {
            series_id: row.actualSeriesId || (row.online ? row.seriesId : undefined), title: row.title,
            cover: row.cover, video_desc: row.desc, episode_cnt: row.episodeCount,
          } }));
      return { success: true, accountId, payload: { code: 0, data: { [favorite ? 'video_shelf_info' : 'subscribe_items']: rows } } };
    });
  }

  writeYYTVLibrary(kind, accountId, seriesId, add) {
    return this.withAccount(accountId, async () => {
      if (!id(seriesId) || typeof add !== 'boolean' || !['favorites', 'reserve'].includes(kind)) throw new Error('红果账号操作无效');
      await this.rpc(kind === 'favorites' ? 'favorite.set' : 'reservation.set', { seriesId, add, itemType: 3 });
      return { success: true, accountId };
    });
  }

  history({ refresh = false } = {}) {
    return this.run(async () => {
      const account = await this.current();
      if (account && (refresh || Date.now() - (this.historyAt || 0) >= 15_000)) {
        this.rows = historyRows(await this.rpc('history.cloud'));
        this.historyAt = Date.now();
      }
      const catalog = account && await this.getCatalog?.();
      const latest = new Map();
      for (const row of this.rows) {
        if (!latest.has(row.series_id) || latest.get(row.series_id).updatedAt < row.updatedAt) latest.set(row.series_id, row);
      }
      // Only merge checkpoints accepted by this account's upload queue, never guest history.
      for (const row of account ? this.progress.checkpoints() : []) {
        const prior = latest.get(row.seriesId);
        if (prior && prior.updatedAt >= row.at) continue;
        const title = prior?.series_title || row.title;
        if (!title) continue;
        latest.set(row.seriesId, { series_id: row.seriesId, series_title: title, cover: prior?.cover || row.cover,
          episode_id: row.vid, vid_index: row.index, episode_count: Math.max(row.episodeCount || 0, prior?.episode_count || 0, row.index),
          currentTime: row.positionMs / 1000, updatedAt: row.at });
      }
      // Recheck cached rows too: opening details may have just supplied a missing directory.
      // Core merges rows through a HashMap, so ties can reorder after a refresh.
      const results = [...latest.values()].map(row => ({
        ...row, vid_index: episodeNumber(catalog?.series(row.series_id), row.episode_id, row.vid_index),
      })).sort((a, b) => b.updatedAt - a.updatedAt || a.series_id.localeCompare(b.series_id));
      return { success: true, signedIn: !!account, account, results };
    });
  }

  saveYYTVProgress(...args) { try { this.progress.capture(...args); } catch { /* Local playback still succeeds. */ } }
  finishYYTVProgress() { return this.progress.close(); }
}

module.exports = { LvguoAccount, isReservationSessionExpired };
