const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { readLocalPlayback, shortFileLimits } = require('./hongguo-history.cjs');
const { atomicJSON } = require('./updater.cjs');
const { parseCoreEpisodeDirectory } = require('./hongguo/episode-directory.cjs');
const { progressIndex, seriesCompletion, episodeCompletions, setManualCompletion, didFinishEpisode } = require('./hongguo-playback.cjs');
const { isLvguoDenied } = require('./lvguo-core.cjs');

class ShortStore {
  // Progress must not wait for a large directory or download-task snapshot.
  writes = { data: Promise.resolve(), playback: Promise.resolve() };
  get queue() { return Promise.all(Object.values(this.writes)); }
  requests = new Map();
  constructor(host) { this.host = host; }
  async load() {
    const [data, playback] = await readLocalPlayback(this.host.data);
    data.series ??= [];
    data.settings ??= {};
    data.tasks ??= [];
    if (!Array.isArray(data.series) || !Array.isArray(data.tasks) || typeof data.settings !== 'object' ||
        Array.isArray(data.settings)) throw Error('短剧资料损坏，已停止写入');
    data.settings.cache_next_episode ??= false;
    data.settings.auto_delete_watched ??= true;
    if (data.settings.picture_in_picture_mode !== 'custom') data.settings.picture_in_picture_mode = 'native';
    for (const [key, value] of Object.entries(data.playback || {})) {
      if (!playback[key] || Number(value?.updatedAt) > (Number(playback[key].updatedAt) || 0)) playback[key] = value;
    }
    this.data = data;
    this.playback = playback;
    return this;
  }
  ready() { return this.loading ??= this.load().catch(error => { this.loading = null; throw error; }); }
  change(field, apply) {
    const transaction = this.writes[field].then(async () => {
      await this.ready();
      const next = { ...this[field] };
      const result = apply(next);
      const file = field === 'playback' ? 'data.playback.json' : 'data.json';
      await atomicJSON(path.join(this.host.data, file), next, shortFileLimits[field]);
      this[field] = next;
      return result;
    });
    this.writes[field] = transaction.catch(() => {});
    return transaction;
  }
  series(key) { return this.data.series.find(row => row.series_id === key && !row.forgotten); }
  async resolve(key, offline) {
    await this.ready();
    const prior = this.series(key);
    if (prior && Number.isSafeInteger(offline) && await this.host.downloadQueue?.local(key, offline || this.playback[key]?.vid_index || 1)) return prior;
    if (!this.requests.has(key)) {
      const job = this.fetchSeries(key).finally(() => this.requests.delete(key));
      this.requests.set(key, job);
    }
    return this.requests.get(key);
  }
  async fetchSeries(key) {
    let fresh;
    try {
      const detail = await this.host.lvguo.directoryFor(key, { limit: 5500 });
      fresh = parseCoreEpisodeDirectory(detail, key);
    } catch (error) {
      if (isLvguoDenied(error) || !this.series(key)?.episodes?.length) throw error;
      return this.series(key);
    }
    const prior = this.series(key);
    if (prior && Object.keys(fresh).every(k => isDeepStrictEqual(prior[k], fresh[k]))) return prior;
    return this.change('data', data => {
      const row = { ...this.series(key), ...fresh, forgotten: false, updatedAt: Date.now() };
      data.series = [row, ...data.series.filter(item => item.series_id !== key)];
      return row;
    });
  }
  history() {
    const results = this.data.series.flatMap(series => {
      const position = this.playback[series.series_id];
      return !series.forgotten && position?.vid_index && (position.watched || position.currentTime > 0)
        ? [{ ...series, vid_index: position.vid_index, currentTime: position.currentTime, updatedAt: position.updatedAt }] : [];
    }).sort((a,b) => b.updatedAt - a.updatedAt);
    return { success: true, results };
  }
  async completion(key, watched) {
    const series = this.series(key);
    if (watched === undefined) return seriesCompletion(series, this.playback[key]);
    if (!series) throw Error('请先加载短剧分集');
    const result = await this.change('playback', records => {
      const updated = setManualCompletion(series, records[key], watched);
      records[key] = updated || {};
      return seriesCompletion(series, updated);
    });
    if (result.markedWatched) void this.host.trackSerial(series, Math.max(...result.episodes), true);
    return result;
  }
  async progress(key, index, seconds, metadata) {
    const series = this.series(key);
    const playable = series?.episodes.filter(item => !item.locked) || [];
    if (!playable.some(item => item.vid_index === index) || !Number.isFinite(seconds) || seconds < 0) throw Error('无效的短剧播放位置');
    const finished = didFinishEpisode(index, seconds, metadata);
    const atSeasonEnd = index === playable.at(-1).vid_index;
    if (seconds > 0) await this.change('playback', records => {
      const prior = records[key];
      const next = { ...prior, owner: metadata?.owner, vid_index: index, updatedAt: Date.now(), currentTime: seconds, watched: true, knownTotal: series.total };
      if (finished) {
        next.completedEpisode = Math.max(index, prior?.completedEpisode || 0);
        next.yytvCompletedEpisodes = [...new Set([...(prior?.yytvCompletedEpisodes || []), index])];
      }
      records[key] = next;
    });
    if (seconds > 0 && atSeasonEnd) void this.host.trackSerial(series, index, finished);
    return { success: true, atSeasonEnd };
  }
  register(services) {
    const completed = key => episodeCompletions(this.playback[key]);
    for (const [channel, run] of Object.entries({
      'search-resolve': async (key, offline) => ({ success: true, data: await this.resolve(key, offline) }),
      'get-series-episodes': async key => ({ success: true, data: this.series(key) || await this.resolve(key) }),
      'get-watch-history': () => this.history(),
      'yytv-season-episodes': async key => ({ episodes: (await this.resolve(key)).episodes, completedEpisodes: completed(key) }),
      'yytv-progress-index': () => progressIndex(this.data.series, this.playback),
      'yytv-series-completion': (key, watched) => this.completion(key, watched),
      'yytv-episode-completions': completed,
      'get-settings': () => this.data.settings,
      'yytv-playback-prefs': async patch => {
        if (patch) await this.change('data', data => { data.settings = { ...data.settings, ...patch }; });
        const prefs = this.data.settings;
        return { playback_codec: prefs.playback_codec === 'h264' ? 'h264' : 'h265',
          cache_next_episode: prefs.cache_next_episode !== false, auto_delete_watched: !!prefs.auto_delete_watched,
          show_reservations_tab: prefs.show_reservations_tab === true, show_history_tab: prefs.show_history_tab === true,
          picture_in_picture_mode: prefs.picture_in_picture_mode };
      },
    })) services.set(channel, async (...args) => { await this.ready(); return run(...args); });
  }
}
module.exports = { ShortStore };
