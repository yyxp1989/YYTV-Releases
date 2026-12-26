const { randomUUID } = require('node:crypto');
const { compareProgress } = require('./hongguo/account-progress.cjs');
const { episodeNumber } = require('./hongguo/episode-directory.cjs');
const { id } = require('./hongguo-library.cjs');

const timestamp = value => Number(value) > 0 ? Number(value) * (Number(value) < 1e10 ? 1000 : 1) : 0;

function historyRows(data) {
  if (!Array.isArray(data?.items)) throw new Error('红果账号历史格式异常');
  // Core history uses zero-based episodeIndex. The separate progress endpoint is one-based.
  return [...data.items, ...(data.progress || [])].flatMap(row => {
    const seriesId = id(row?.seriesId);
    if (!seriesId) return [];
    const value = row.episodeIndex == null ? Number(row.index) : row.episodeIndex + 1;
    const index = Number.isSafeInteger(value) && value > 0 && value <= 10000 ? value : 0;
    const positionMs = Number(row.positionMs) || 0;
    if (!Number.isSafeInteger(positionMs) || positionMs < 0 || positionMs > 86400_000) throw new Error('红果播放位置异常');
    return [{ seriesId, vid: id(row.vid), index, positionMs, at: timestamp(row.time),
      title: row.title, cover: row.cover, episodeCount: Number(row.episodeCount) || 0 }];
  });
}

function furthest(rows, catalog) {
  const best = new Map();
  for (const row of rows) {
    const key = row.seriesId;
    const series = catalog?.series(key);
    const next = { ...row, index: episodeNumber(series, row.vid, row.index) };
    const prior = best.get(key);
    if (!prior) { best.set(key, next); continue; }
    const diff = compareProgress(next, prior, series);
    const winner = diff > 0 || (!diff && next.at > prior.at) ? next : prior;
    best.set(key, { ...winner, title: prior.title || next.title, cover: prior.cover || next.cover,
      episodeCount: Math.max(prior.episodeCount || 0, next.episodeCount || 0) });
  }
  return best;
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
      getCatalog,
      readCloud: (accountId, signal, seriesIds) => this.withAccount(accountId, async () => {
        signal.throwIfAborted();
        const rows = historyRows(await this.rpc('history.cloud', { seriesIds }, signal));
        const catalog = await this.getCatalog?.();
        signal.throwIfAborted();
        const cloud = furthest(rows.filter(row => seriesIds.includes(row.seriesId)), catalog);
        this.progress.remember(cloud.values(), catalog);
        this.historyAt = 0;
        return cloud;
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

  history({ refresh = false, seriesId } = {}) {
    return this.run(async () => {
      const account = await this.current();
      if (!account) return { success: true, signedIn: false, account, results: [] };
      let rows = this.rows;
      if (seriesId) {
        // Resume always checks this title, including titles beyond the history list limit.
        try {
          rows = historyRows(await this.rpc('history.cloud', { seriesIds: [seriesId] }));
        } catch (error) {
          if (this.account?.id !== account.id) throw error;
          // Offline playback can still use confirmed checkpoints for this account.
        }
        rows = rows.filter(row => row.seriesId === seriesId);
      } else if (refresh || Date.now() - (this.historyAt || 0) >= 15_000) {
        this.rows = rows = historyRows(await this.rpc('history.cloud'));
        this.historyAt = Date.now();
      }
      const catalog = await this.getCatalog?.();
      const remote = furthest(rows, catalog);
      this.progress.remember(remote.values(), catalog);
      const checkpoints = this.progress.checkpoints().filter(row => !seriesId || row.seriesId === seriesId);
      // A historical maximum is a floor for an existing row, not a reason to repopulate cleared history.
      const keys = new Set([...remote.keys(), ...checkpoints.map(row => row.seriesId)]);
      if (seriesId) keys.add(seriesId);
      const saved = Array.from(keys, key => this.progress.best(key)).filter(Boolean);
      const latest = furthest([...remote.values(), ...checkpoints, ...saved], catalog);
      const results = [...latest.values()].flatMap(row => {
        const series = catalog?.series(row.seriesId);
        const title = row.title || series?.series_title;
        if (!title && !seriesId) return [];
        return [{ series_id: row.seriesId, series_title: title, cover: row.cover || series?.cover,
          episode_id: row.vid, vid_index: row.index, episode_count: row.episodeCount || series?.total || row.index,
          currentTime: row.positionMs / 1000, updatedAt: row.at }];
      }).sort((a, b) => b.updatedAt - a.updatedAt || a.series_id.localeCompare(b.series_id));
      return { success: true, signedIn: true, account, results };
    });
  }

  saveYYTVProgress(...args) { try { this.progress.capture(...args); } catch { /* Local playback still succeeds. */ } }
  finishYYTVProgress() { return this.progress.close(); }
}

module.exports = { LvguoAccount, isReservationSessionExpired };
