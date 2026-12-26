const { randomUUID, createHash } = require('node:crypto');
const path = require('node:path');
const { isLvguoDenied } = require('./lvguo-core.cjs');
const { episodeNumber } = require('./hongguo/episode-directory.cjs');
const { didFinishEpisode } = require('./hongguo-playback.cjs');

class ShortPlayer {
  constructor(host, electron) {
    this.host = host;
    this.electron = electron;
    this.warm = new Map();
    this.failedCache = new Set();
    this.cache = new (require('./short-cache.cjs').ShortCache)(host);
    this.sequence = 0;
    host.services.set('play-series', options => this.play(options));
    host.services.set('play-account-history', seriesId => this.play({ seriesId, resume: true, requireAccount: true }));
    host.services.set('yytv-small-window-pin', pinned => {
      this.small?.setAlwaysOnTop(!!pinned);
      return { success: !!this.small };
    });
  }

  async mount(css) {
    const { session, WebContentsView, View } = this.electron;
    const h = this.host;
    const ses = this.session = session.fromPath(path.resolve(h.data, 'Web'));
    ses.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
    ses.protocol.handle('hongguo-stream', async request => {
      const media = this.media;
      if (!media || request.url !== media.src || !['HEAD', 'GET'].includes(request.method)) return new Response(null, { status: 404 });
      const args = [request.method, request.headers.get('range'), request.signal, () => {}];
      try {
        const response = await (media.file ? h.lvguo.offline(media.file, media.size, ...args) : h.lvguo.stream(media, ...args));
        response.headers.set('Access-Control-Allow-Origin', '*');
        return response;
      } catch (error) {
        if (isLvguoDenied(error)) media.denied = true;
        return new Response(null, { status: media.denied ? 403 : 502 });
      }
    });
    h.root = new View();
    const view = h.view = new WebContentsView({ webPreferences: {
      session: ses, preload: path.join(__dirname, 'short-preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    } });
    h.root.addChildView(view);
    h.root.on('bounds-changed', () => this.fit());
    const wc = this.wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    wc.ipc.handle('short:action', (event, name, value) => {
      if (event.senderFrame !== wc.mainFrame) throw Error('短剧窗口无效');
      return this.action(name, value);
    });
    await wc.loadFile(path.join(__dirname, 'short-player/index.html'));
    await wc.insertCSS(css);
    const filters = path.join(h.resources, 'short-filters', 'anime4k.js');
    await wc.executeJavaScript(require('node:fs').readFileSync(filters, 'utf8') + '\nvoid 0;');
    await wc.executeJavaScript(require('node:fs').readFileSync(path.join(__dirname, 'hongguo-player-overlay.cjs'), 'utf8'));
  }
  fit() {
    const { width, height } = (this.small?.contentView || this.host.root).getBounds();
    this.host.view.setBounds({ x: 0, y: 0, width, height });
  }
  resizeMini({ width, height } = {}) {
    const win = this.small;
    if (!win || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return;
    const ratio = width / height;
    if (ratio === this.miniRatio) return;
    const bounds = win.getBounds();
    const content = win.getContentBounds();
    const work = this.electron.screen.getDisplayMatching(bounds).workArea;
    // Keep the user's approximate viewing area when the next video changes orientation.
    // The title bar belongs to the window, not to the video.
    const maxWidth = work.width - (bounds.width - content.width);
    const maxHeight = work.height - (bounds.height - content.height);
    const area = content.width * content.height;
    const target = Math.min(Math.sqrt(area / ratio), maxHeight, maxWidth / ratio);
    const w = Math.max(1, Math.round(target * ratio));
    const h = Math.max(1, Math.round(target));
    win.setAspectRatio(0);
    win.setMinimumSize(Math.min(260, w), Math.min(180, h));
    win.setContentSize(w, h);
    win.setAspectRatio(ratio);
    const frame = win.getBounds();
    const x = Math.max(work.x, Math.min(bounds.x, work.x + work.width - frame.width));
    const y = Math.max(work.y, Math.min(bounds.y, work.y + work.height - frame.height));
    win.setPosition(x, y);
    this.miniRatio = ratio;
    this.fit();
  }
  mini(enable, size) {
    const h = this.host;
    if (enable && !this.small) {
      h.leavePlayerFullscreen();
      h.setStageCrop(0, 0);
      this.miniRatio = null;
      const win = this.small = new this.electron.BaseWindow({ width: 360, height: 580, show: false, useContentSize: true, minWidth: 260, minHeight: 180,
        alwaysOnTop: true, title: 'YYTV', backgroundColor: '#090909' });
      h.root.removeChildView(h.view);
      win.contentView.addChildView(h.view);
      win.on('resize', () => this.fit());
      win.on('close', () => {
        win.contentView.removeChildView(h.view);
        this.small = null;
        h.root.addChildView(h.view);
        if (!h.stopping) {
          h.layout();
          this.fit();
          this.wc.send('short:mini', { enabled: false });
          if (!h.window) h.navigate();
        }
      });
      this.resizeMini(size);
      this.fit();
      win.show();
      this.wc.send('short:mini', { enabled: true });
    } else if (!enable) this.small?.close();
    return !!this.small;
  }
  async play({ seriesId, vidIndex, recommendation = false, resume, requireAccount = false, fresh = false }) {
    const h = this.host;
    const ticket = ++this.sequence;
    await h.savingProgress;
    await h.store.ready();
    const series = h.store.series(seriesId) || await h.store.resolve(seriesId);
    let cloud;
    const account = h.coreAccount;
    // Only a confirmed guest may inherit unscoped, legacy device progress.
    let guest = !account || (account.account === null && !!account.statusAt);
    if (resume && !vidIndex && !recommendation && account?.history) {
      const history = await account.history({ seriesId }).catch(error => {
        if (requireAccount) throw error;
        return null;
      });
      if (ticket !== this.sequence || h.stopping) return { success: false };
      guest = history?.signedIn === false || (!history && guest && !account.account);
      if (history?.signedIn) cloud = history.results.find(item => item.series_id === seriesId);
      if (requireAccount && !cloud) throw Error('红果观看记录已变化，请刷新后重试');
    }
    const generation = account?.generation;
    const owner = account?.account?.id && createHash('sha256').update(String(account.account.id)).digest('hex');
    const local = h.store.playback?.[seriesId];
    const pos = cloud ? { ...cloud, vid_index: episodeNumber(series, cloud.episode_id, cloud.vid_index) }
      : guest ? local : recommendation && owner && local?.owner === owner ? local : undefined;
    const wanted = vidIndex || (resume && pos?.vid_index);
    const playable = series.episodes.filter(ep => !ep.locked);
    const selected = playable.find(ep => ep.vid_index === wanted) || (!vidIndex && !cloud && playable[0]);
    if (!selected || ticket !== this.sequence || h.stopping) return { success: false };
    const episode = selected.vid_index;
    const start = resume && pos?.vid_index === episode && pos.completedEpisode !== episode ? pos.currentTime || 0 : 0;
    if (this.watch) await this.flush();
    if (ticket !== this.sequence || h.stopping || generation !== account?.generation) return { success:false };
    this.watchGeneration = generation;
    this.watchOwner = owner;
    if (this.series?.series_id !== seriesId) this.releaseSession();
    else {
      this.releaseEpisode();
      this.cancel();
    }
    this.series = series;
    this.failedCache.clear();
    this.watch = randomUUID();
    const target = h.playerTarget = { id: seriesId, episode, recommendation };
    this.wc.send('yytv:player-target', { ...target, autoplay: h.autoplayEnabled !== false });
    h.send({ kind: 'episode', ...target });
    this.wc.send('short:play', { ...target, total: Math.max(series.total || 0, series.episodes.length, episode), start, fresh, watch: this.watch, title: series.series_title,
      previous: playable.filter(ep=>ep.vid_index<episode).at(-1)?.vid_index,
      mode: h.store.data.settings.picture_in_picture_mode, next: playable.find(ep => ep.vid_index > episode)?.vid_index });
    return { success: true };
  }
  cancel() {
    this.controller?.abort();
    this.media = null;
  }
  async flush() {
    if (!this.wc || this.wc.isDestroyed()) return;
    await this.wc.executeJavaScript('window.yytvCloseShortPlayback?.()').catch(() => {});
  }
  nextEpisodes(target) {
    return this.series.episodes.filter(ep => !ep.locked && ep.vid_index > target.episode).slice(0, 2);
  }
  releaseEpisode() {
    const { playerTarget:target, store } = this.host;
    if (!target || !store.data?.settings.auto_delete_watched || (this.media?.file && !this.media.cached)) return;
    this.cache.cleanup.queue(target.id,target.episode);
  }
  releaseSession() {
    const { playerTarget:target, store } = this.host;
    const offline = this.media?.file && !this.media.cached;
    this.warm.clear();
    this.cancel();
    void this.cache.cancel();
    this.host.playerTarget = null;
    this.watch = null;
    if (!target || !store.data?.settings.auto_delete_watched) return;
    try { this.cache.init(); }
    catch { this.host.log('Short drama cache unavailable during cleanup.'); return; }
    if (!offline) this.cache.clearEpisode(target.id,target.episode);
    for (const ep of this.nextEpisodes(target)) this.cache.clearEpisode(target.id,ep.vid_index);
  }
  stop() {
    this.sequence++;
    this.releaseSession();
    this.wc?.send('short:stop');
  }
  get codec() { return this.host.store.data.settings.playback_codec === 'h264' ? 'h264' : 'h265'; }
  async source({ quality, fresh, exact720, exact1080, retry }) {
    if (!['1080p','720p','auto'].includes(quality)) throw Error('无效画质');
    if (this.media?.denied && fresh) return { denied: true };
    const recovering = fresh && (retry === 'reconnect' || retry === 'downgraded');
    // A network failure may race a completed prefetch. Never reopen a file
    // that already failed in this playback session, or delete a user download.
    if (recovering && this.media?.cached) this.failedCache.add(this.media.file);
    this.cancel();
    const h = this.host;
    const target = h.playerTarget;
    const { signal } = this.controller = new AbortController();
    const codec = this.codec;
    this.fixed1080 = exact1080 === true;
    const { vid } = this.series.episodes.find(row => row.vid_index === target.episode);
    try {
      const cached = () => {
        if (fresh && !recovering) return;
        const choices = !exact720 && !exact1080 && quality === '1080p' ? [quality, '720p'] : [quality];
        for (const q of choices) {
          const hit = this.cache.file(target.id,target.episode,vid,q,codec);
          if (hit && !this.failedCache.has(hit.file)) return hit;
        }
      };
      let media = !fresh && await h.downloadQueue?.local(target.id, target.episode, exact720 || exact1080 ? quality : undefined);
      signal.throwIfAborted();
      media ||= cached();
      const key = vid + ':' + quality + ':' + codec;
      const pre = this.warm.get(key);
      if (!media && !fresh && pre?.until > Date.now()) {
        const prepared = await pre.job;
        signal.throwIfAborted();
        media = cached() || prepared;
      }
      signal.throwIfAborted();
      if ((exact720 || exact1080) && media && !media.file && media.quality !== quality) media = null;
      if (!media || (media.child && media.child !== h.lvguo.child)) {
        try {
          media = await h.preparePlayerMedia(vid, quality, signal, { fresh, exact720, exact1080, codec });
        } catch (error) {
          if (signal.aborted || isLvguoDenied(error)) throw error;
          media = cached();
          if (!media) throw error;
        }
        signal.throwIfAborted();
        if (!media?.file) media = cached() || media;
      }
      signal.throwIfAborted();
      if (!media || (!media.file && ((exact720 && media.quality !== '720p') || (exact1080 && media.quality !== '1080p')))) throw Error('画质不可用');
      h.playerQuality = quality;
      const src = 'hongguo-stream://play/' + randomUUID() + '.mp4';
      this.media = { ...media, src };
      return { src, quality: media.file && !media.cached ? '本地' : media.quality || quality };
    } catch (e) { return { denied: isLvguoDenied(e), failed: true }; }
  }
  prefetch() {
    const h = this.host;
    const target = h.playerTarget;
    const quality = h.playerQuality || '1080p';
    const codec = this.codec;
    for (const row of this.nextEpisodes(target)) {
      const key = row.vid + ':' + quality + ':' + codec;
      if (this.warm.get(key)?.until > Date.now()) continue;
      if (this.cache.file(target.id,row.vid_index,row.vid,quality,codec)) continue;
      this.warmEpisode(target.id, row, key, quality, codec, this.fixed1080);
    }
  }
  warmEpisode(id, row, key, quality, codec, exact1080, retry = false) {
    const h = this.host;
    const job = h.lvguo.prepare(row.vid, quality, AbortSignal.timeout(7000),
      { prefetch:true, fresh:retry, codec, exact1080, exact720:quality === '720p' }).catch(error => {
        if (isLvguoDenied(error) && this.warm.get(key)?.job === job) this.warm.delete(key);
        return null;
      });
    this.warm.set(key, { job, until:Date.now() + 60000 });
    if (this.warm.size > 5) this.warm.delete(this.warm.keys().next().value);
    const current = () => this.warm.get(key)?.job === job && !this.cache.closed &&
      h.playerTarget?.id === id && codec === this.codec && (h.playerQuality || '1080p') === quality &&
      this.fixed1080 === exact1080 && this.nextEpisodes(h.playerTarget).includes(row);
    void job.then(async entry => {
      if (!current()) return;
      if (entry) {
        const saved = await this.cache.schedule(id,row,entry,codec);
        if (saved !== false) return;
      }
      if (!current()) return;
      if (retry) return void this.warm.delete(key);
      // A failed warm-up must not suppress the next attempt for the full TTL.
      setTimeout(() => {
        if (current()) this.warmEpisode(id,row,key,quality,codec,exact1080,true);
      }, 800).unref();
    }).catch(() => { if (this.warm.get(key)?.job === job) this.warm.delete(key); });
  }
  async exportText(target, reviews) {
    const episode = this.series.episodes.find(e => e.vid_index === target.episode);
    const { canceled, filePath } = await this.electron.dialog.showSaveDialog({
      defaultPath:reviews ? '剧评.txt' : '第' + target.episode + '集评论与弹幕.txt', filters:[{name:'文本',extensions:['txt']}],
    });
    if (canceled || !filePath) return;
    if (reviews) {
      const page = await this.host.public.detail(target.id);
      if (!page.reviews.length) throw Error('暂无剧评');
      await require('node:fs/promises').writeFile(filePath,[page.series_title,...page.reviews].join('\n\n'));
      return true;
    }
    const query = { seriesId:target.id, vid:episode.vid, episodeId:episode.vid };
    const [comments, bullets] = await Promise.all([this.host.lvguo.episodeComments(query),this.host.lvguo.episodeDanmaku(query)]);
    const texts = comments.items.map(c => c.content);
    const seen = new Set();
    let page = comments;
    while (page.has_more && page.items.length && !seen.has(page.next_cursor) && seen.size < 99) {
      seen.add(page.next_cursor);
      page = await this.host.lvguo.episodeComments({ ...query, cursor:page.next_cursor });
      texts.push(...page.items.map(c => c.content));
    }
    const lines = ['评论',...texts,'','弹幕',...bullets.items.map(c=>'['+c.time+'s] '+c.text)];
    await require('node:fs/promises').writeFile(filePath,lines.join('\n'));
    return true;
  }
  async action(name, value) {
    const h = this.host;
    const target = h.playerTarget;
    if (!target) return null;
    if (name === 'mini' || name === 'mini-size') {
      if (value?.watch !== this.watch) return null;
      return name === 'mini' ? this.mini(!this.small, value) : this.resizeMini(value);
    }
    if (name === 'export' && value?.watch === this.watch) return this.exportText(target, value.reviews);
    const { id, episode, recommendation } = target;
    if (name === 'comments' || name === 'danmaku') {
      const vid = this.series.episodes.find(e => e.vid_index === episode).vid;
      return name === 'comments' ? h.lvguo.episodeComments({ seriesId: id, episodeId: vid, cursor: value?.cursor }) :
        h.lvguo.episodeDanmaku({ seriesId: id, vid });
    }
    if (!['source','progress','warm','advance'].includes(name)) return h.playerAction(name, value);
    if (value?.watch !== this.watch) return null;
    if (name === 'source') return this.source(value);
    if (name === 'warm') {
      if (value.enabled) return this.prefetch();
      this.warm.clear();
      return this.cache.cancel();
    }
    if (name === 'advance') {
      if (h.autoplayEnabled === false) return;
      const next = this.series.episodes.find(ep => !ep.locked && ep.vid_index > episode);
      if (next) return this.play({ seriesId: id, vidIndex: next.vid_index, recommendation });
      return h.advanceSeason(target);
    }
    const meta = { owner: this.watchOwner, duration: value.duration, ended: value.ended === true, yytvWatchId: this.watch,
      paused: !!value.paused, yytvWatchStart: !!value.start, yytvPlayedSeconds: value.played };
    const series = this.series;
    const generation = h.coreAccount.generation;
    const result = await h.store.progress(id, episode, value.time, meta);
    // A slow local write can finish after a cut, account switch or player teardown.
    if (this.watch !== value.watch || target !== h.playerTarget || this.wc?.isDestroyed?.()) return true;
    if (generation === this.watchGeneration && generation === h.coreAccount.generation) {
      h.coreAccount.saveYYTVProgress(this.wc, series, episode, value.time, meta, recommendation ? 'recommendation' : 'regular');
    }
    if (value.time > 0 && Date.now() - (this.presence || 0) > 45000) {
      this.presence = Date.now();
      h.send({ kind:'playing', id });
    }
    if (meta.ended || value.start || value.paused) h.send({ kind: 'progress' });
    if (didFinishEpisode(episode, value.time, meta)) {
      this.releaseEpisode();
      this.wc.send('yytv:player-target', { id, completedEpisode: episode });
      if (result.atSeasonEnd) void h.recordSeasonCompletion(target, episode).catch(() => {});
    } else if (result.atSeasonEnd && h.isActivePlayer(target)) h.prepareSeasonHandoff(target, episode);
    return true;
  }
  close() {
    this.small?.close();
    this.cancel();
    this.session?.protocol.unhandle('hongguo-stream');
    if (this.wc && !this.wc.isDestroyed()) this.wc.close();
  }
}
module.exports = { ShortPlayer };
