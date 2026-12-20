const electron = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { parseVersion } = require('./update-manifest.cjs');
const { HongguoLibrary, POLL_MS, dramaCard, id } = require('./hongguo-library.cjs');
const { accountShortDramaHistory, readLocalShortDramaHistory, readLocalShortDramaWatched } = require('./hongguo-history.cjs');
const { ShortDramaSerials } = require('./hongguo-serials.cjs');
const { ShortAchievementDetails } = require('./hongguo-achievements.cjs');
const { originalNovel } = require('./hongguo-original-novel.cjs');
const { PROTOCOL, bridgeCheck, hongguoBridge } = require('./hongguo-bridge.cjs');
const { createOnlineCacheCleanup, findPlaybackCache, manageCompatCache, manageOnlineCache } = require('./hongguo-cache.cjs');
const { coreSeasonRows, didFinishEpisode, episodeCompletions, findVerifiedSeasons, nextUnfinishedEpisode, normalizeDownloads, permittedDownloadActions, playbackEpisodes, progressIndex, remainingSeasons, seasonGroup, seriesCompletion, setManualCompletion } = require('./hongguo-playback.cjs');
const { browseDramaTopic, dramaVersions, loadRecommendationCatalogs, mergePublicRecommendations, pacedCatalog, recommendationFormatLabel, recommendDramas } = require('./hongguo-recommendations.cjs');
const { findUpcomingSeason, relatedWorks } = require('./hongguo-account-actions.cjs');
const { LvguoCore, isLvguoDenied } = require('./lvguo-core.cjs');
const { LvguoAccount } = require('./lvguo-account.cjs');
const { parseCoreEpisodeDirectory } = require('./hongguo/episode-directory.cjs');

const ROUTE = '/short-drama';
const SEASON_HANDOFF_TTL = 60_000;
const SCHEMES = ['hongguo-stream', 'hongguo-local'];
const labels = value => Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string')
  .map(item => item.trim().slice(0, 40)).filter(Boolean))].slice(0, 10) : [];
const metadataText = (value, limit = 80) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function dramaCredits(core, publicCast) {
  const credits = new Map();
  for (const member of Array.isArray(core?.cast) ? core.cast : []) {
    const name = metadataText(member?.name);
    const role = metadataText(member?.role);
    if (name && (!credits.has(name) || (!credits.get(name).role && role))) credits.set(name, { name, role });
  }
  for (const name of [...labels(core?.actors), ...labels(publicCast)]) {
    if (!credits.has(name)) credits.set(name, { name, role: '' });
  }
  return [...credits.values()];
}
// Only the presentation of the upstream player is scoped to the embedding view.
const PLAYER_CSS = `
  .yytv-embedded-player .app-layout { background: #101010; --accent: #168bff; --accent-soft: #152e48; color-scheme: dark; }
  .yytv-embedded-player .app-layout > .sidebar,
  .yytv-embedded-player .compact-navigation,
  .yytv-embedded-player .window-toolbar,
  .yytv-embedded-player .stealth-toolbar,
  .yytv-embedded-player .player-series-row,
  .yytv-embedded-player .player-online-quality-row,
  .yytv-embedded-player .player-header,
  .yytv-embedded-player .player-episode-panel,
  .yytv-embedded-player .player-management,
  .yytv-embedded-player .player-footer,
  .yytv-embedded-player .player-local-tools,
  .yytv-embedded-player .player-tips,
  .yytv-embedded-player .player-controls-selection button[aria-label="选集"],
  .yytv-embedded-player .player-controls-danmaku { display: none !important; }
  .yytv-embedded-player .main-wrapper { width: 100%; min-width: 0; }
  .yytv-embedded-player .main-content[data-page]:not([data-page="player"]) { visibility: hidden; }
  .yytv-embedded-player .main-content[data-page="player"] { padding: 0; overflow: hidden; background: #090909; color: #eee; }
  .yytv-embedded-player .player-container { display: flex; flex-direction: column; gap: 0; }
  .yytv-embedded-player .player-viewing-layout { order: -1; display: block; }
  .yytv-embedded-player .player-stage:not(:fullscreen) {
    height: var(--yytv-stage-height, 100vh); max-height: none; min-height: 0; margin: 0; border-radius: 0;
    top: calc(-1 * var(--yytv-stage-crop, 0px));
    aspect-ratio: auto; background: #090909;
  }
  .yytv-embedded-player .player-stage.player-window-fill { inset: 0; }
  .yytv-embedded-player.yytv-short-fullscreen .player-container { width: 100%; max-width: none; }
  .yytv-embedded-player.yytv-short-fullscreen .player-stage { width: 100%; height: 100vh; top: 0; }
  .yytv-embedded-player.yytv-short-fullscreen:not(.yytv-short-window-fullscreen) .player-stage
    :is(.player-video, .player-transition-frame, .video-enhancement-canvas) {
    position: absolute; inset: 50% auto auto 50%;
    width: var(--yytv-display-width, 100%); height: var(--yytv-display-height, 100%);
    transform: translate(-50%, -50%);
  }
  .yytv-embedded-player.yytv-short-fullscreen:not(.yytv-short-window-fullscreen) .player-stage[data-picture-mode="width"]
    :is(.player-video, .player-transition-frame, .video-enhancement-canvas) { height: auto; }
  .yytv-embedded-player:not(.yytv-short-fullscreen)[data-yytv-short-layout="portrait"] .player-stage
    :is(.player-video, .player-transition-frame, .video-enhancement-canvas) {
    position: absolute !important; inset: 0 !important;
    width: min(100%, calc(var(--yytv-stage-height, 100vh) * .5625)) !important;
    height: 100% !important; margin: auto !important;
    transform: none !important; translate: none !important; object-position: center; object-fit: contain !important;
  }
  .yy-short-overlay { position: absolute; inset: 0; z-index: 22; pointer-events: none; color: #f4f4f4; font: 14px system-ui, sans-serif; }
  .yy-short-overlay [hidden] { display: none !important; }
  .yy-short-rail {
    position: absolute; right: 14px; top: max(10px, calc(50% - 164px)); display: grid; gap: 8px; pointer-events: auto;
  }
  .yy-short-overlay button {
    color: inherit; border-radius: 6px; border: 1px solid transparent; background: transparent; cursor: pointer;
  }
  .yy-short-overlay button:hover { background: #ffffff16; }
  .yy-short-overlay button:focus-visible { outline: 2px solid #168bff; outline-offset: 1px; }
  .yy-short-overlay button[aria-pressed="true"], .yy-short-overlay button[aria-current="true"] { color: #93c9ff; background: #17436c; }
  .yy-short-overlay button:disabled { opacity: .45; cursor: default; }
  .yy-short-rail button {
    display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; background: #171717df; border-color: #ffffff32;
  }
  .yy-short-rail button:hover { background: #303030f0; }
  .yy-short-rail button { position: relative; }
  .yy-short-rail button span {
    display: none; position: absolute; right: calc(100% + 9px); top: 50%; translate: 0 -50%;
    white-space: nowrap; pointer-events: none; border: 1px solid #ffffff32;
    padding: 5px 8px; border-radius: 5px; background: #161616; color: #f4f4f4;
  }
  .yy-short-rail button:is(:hover, :focus-visible) span { display: block; }
  .yy-short-redundant-control { display: none !important; }
  .yy-short-rail button svg { width: 19px; height: 19px; }
  .yy-short-overlay svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  .yy-short-orientation svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.7; }
  .yy-short-orientation[aria-pressed="true"] { color: #93c9ff; }
  .yy-short-panel {
    position: absolute; top: 58px; bottom: 72px; right: 76px; width: min(310px, calc(100% - 94px));
    background: #151515f5; border: 1px solid #ffffff32; border-radius: 10px; pointer-events: auto;
    display: flex; flex-direction: column; overflow: hidden;
  }
  .yy-short-panel header { display: flex; align-items: center; justify-content: space-between; padding: 9px 13px; border-bottom: 1px solid #ffffff22; }
  .yy-short-close { font-size: 21px; min-width: 32px; min-height: 30px; }
  .yy-short-panel-body { overflow: auto; overscroll-behavior: contain; padding: 12px; line-height: 1.55; }
  .yy-short-download-panel {
    inset: 50% auto auto 50%; translate: -50% -50%; width: min(470px, calc(100% - 40px));
    max-height: calc(100% - 36px); z-index: 1; background: #151515;
  }
  .yy-short-download-panel .yy-short-panel-body { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .yy-short-download-panel .yy-short-episodes { overflow: auto; padding: 3px; margin: -3px; min-height: 34px; }
  .yy-short-download-panel .yy-short-muted { flex: none; }
  .yy-short-download-options { display: grid; gap: 9px; margin: 0 0 14px; border: 0; padding: 0; }
  .yy-short-download-options label { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .yy-short-download-options input { accent-color: #168bff; }
  .yy-short-download-error { color: #ffb8a8; }
  .yy-short-download-panel .yy-short-download-submit {
    display: block; flex: none; min-height: 36px; margin: 12px 0 0 auto; padding: 0 12px; background: #17436c;
  }
  .yy-short-download-panel .yy-short-download-submit:hover { background: #235984; }
  .yy-short-episodes { display: grid; grid-template-columns: repeat(auto-fill, minmax(38px, 1fr)); gap: 6px; }
  .yy-short-panel-body.yy-short-episode-picker { display: flex; flex-direction: column; min-height: 0; overflow: hidden; padding: 0; }
  .yy-short-episode-toolbar { flex: none; padding: 10px 12px 8px; border-bottom: 1px solid #ffffff22; }
  .yy-short-episode-scroll { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 12px; scrollbar-width: thin; }
  .yy-short-seasons { display: flex; gap: 5px; overflow-x: auto; overscroll-behavior-x: contain; padding: 2px; margin: -2px -2px 8px; scrollbar-width: thin; }
  .yy-short-episode-scroll, .yy-short-seasons { scrollbar-color: #5d5d5d transparent; }
  .yy-short-seasons:empty { display: none; }
  .yy-short-seasons button { flex: none; white-space: nowrap; }
  .yy-short-season-status { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; color: #b8b8b8; font-size: 12px; }
  .yy-short-season-spinner { width: 12px; height: 12px; flex: none; box-sizing: border-box; border: 2px solid #ffffff30; border-top-color: #93c9ff; border-radius: 50%; animation: yy-short-season-spin .8s linear infinite; }
  @keyframes yy-short-season-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .yy-short-season-spinner { animation: none; } }
  .yy-short-episode-sort { display: flex; align-items: center; justify-content: flex-end; gap: 3px; }
  .yy-short-episode-count { margin-right: auto; font-size: 12px; color: #b8b8b8; }
  .yy-short-episode-sort button { min-height: 30px; padding: 2px 10px; }
  .yy-short-episode-sort button[aria-pressed="true"] { color: #a8d4ff; background: #17436c; }
  .yy-short-episodes button, .yy-short-seasons button { min-height: 34px; padding: 3px 5px; border-color: #ffffff25; }
  .yy-short-seasons button[aria-current="true"][aria-pressed="false"] { background: transparent; border-color: #3697ff; }
  .yy-short-seasons .yy-short-season-reservation { color: #a8d4ff; padding-inline: 8px; border-color: #3697ff; }
  .yy-short-seasons .yy-short-season-reservation:disabled { opacity: 1; border-color: #ffffff32; }
  .yy-short-episodes [data-completed]:not([aria-current="true"]) { color: #9ae6b4; background: #164934; border-color: #31815a; }
  .yy-short-episodes [data-completed]:not([aria-current="true"]):hover { background: #205e43; }
  .yy-short-episodes [data-completed][aria-current="true"] { box-shadow: inset 0 -3px #57bf87; }
  .yy-short-comment { margin: 0; padding: 7px 0; white-space: pre-line; overflow-wrap: anywhere; border-bottom: 1px solid #ffffff22; }
  .yy-short-muted { color: #b8b8b8; font-size: 12px; padding-top: 8px; }
  .yy-short-status { position: absolute; bottom: 72px; left: 50%; translate: -50% 0; width: max-content; max-width: 82%; padding: 8px 11px; background: #171717; border-radius: 6px; }
  .yy-short-prefetch-tip {
    position: absolute; bottom: 74px; left: 14px; max-width: min(360px, calc(100% - 78px));
    padding: 8px 12px; border: 1px solid #ffffff30; border-radius: 6px; background: #171717f5;
    line-height: 1.45; animation: yy-short-prefetch-tip 6s both;
  }
  @keyframes yy-short-prefetch-tip { 0%, 100% { opacity: 0; } 3%, 93% { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .yy-short-prefetch-tip { animation: none; } }
  .yytv-short-mini .player-stage:not(:hover):not(:has(:focus-visible)) .player-controls {
    opacity: 0 !important; visibility: hidden; pointer-events: none !important;
  }
  .yytv-short-mini .player-stage:is(:hover, :has(:focus-visible)) .player-controls {
    opacity: 1 !important; visibility: visible;
  }
  .yytv-short-mini .player-stage:is(:hover, :has(:focus-visible)) .player-controls-bar { pointer-events: auto; }
  .yytv-short-mini .player-stage:hover, .yytv-short-mini .player-stage:hover .player-video { cursor: auto; }
  @media (max-width: 490px) {
    .yy-short-rail { right: 7px; }
    .yy-short-panel { right: 64px; width: min(290px, calc(100% - 76px)); }
  }
  @media (max-height: 390px) {
    .yy-short-rail { top: 8px; gap: 4px; --yy-short-tool-size: clamp(24px, calc((100vh - 96px) / 6), 37px); }
    .yy-short-rail button { width: var(--yy-short-tool-size); height: var(--yy-short-tool-size); }
    .yy-short-rail button svg { width: 17px; height: 17px; }
    .yy-short-panel:not(.yy-short-download-panel) { top: 8px; bottom: 60px; right: 58px; }
  }
`;
function registerHongguoSchemes() {
  electron.protocol.registerSchemesAsPrivileged(SCHEMES.map(scheme => ({
    scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  })));
}

class Hongguo {
  constructor({ bundled, directory, log = () => {}, onFollowChange = () => {}, onReservationOnline = () => {}, onReserved = () => {},
    onReservationLogin = () => {}, onSeriesFinished = null, onSerialUpdate = () => {} }) {
    this.bundled = bundled;
    this.data = path.join(directory, 'Profile');
    this.log = log;
    this.playbackTimingSamples = 0;
    this.lvguo = new LvguoCore(path.join(path.dirname(bundled), 'lvguo-core', 'yytv-lvguo'), path.join(directory, 'LvguoCore'));
    this.onFollowChange = onFollowChange;
    this.onReservationLogin = onReservationLogin;
    this.onSeriesFinished = onSeriesFinished;
    this.serials = new ShortDramaSerials({
      file: path.join(this.data, 'YYTVLibrary', 'serials.json'),
      watched: () => this.localWatched(),
      lookup: async key => {
        await this.ensureStarted();
        return this.invoke('get-public-details', key);
      },
      publish: () => onFollowChange('serial'),
      notify: onSerialUpdate,
    });
    this.reserving = new Set();
    this.historyDirectoryQueue = Promise.resolve();
    this.achievementDetails = new ShortAchievementDetails(path.join(this.data, 'YYTVLibrary', 'achievement-details.json'),
      (seriesId, formatOnly) => this.loadAchievementDetails(seriesId, formatOnly), () => this.stopping);
    this.library = new HongguoLibrary({
      directory: path.join(this.data, 'YYTVLibrary'),
      invoke: (...args) => this.invoke(...args),
      readLegacy: () => this.readLegacyFavorites(),
      publish: key => {
        this.send({ kind: 'library', list: key });
        if (key === 'reservations') onFollowChange();
      },
      notify: (rows, accountId) => {
        this.refreshPlayerSeasons();
        onReservationOnline(rows, accountId);
      },
      reserved: row => {
        const contents = this.view?.webContents;
        if (contents && !contents.isDestroyed()) contents.send('yytv:player-target', { reservationChanged: row.seriesId || row.itemId });
        if (contents && !contents.isDestroyed() && (this.playerFullscreen || this.owner?.contentView !== this.root)) {
          contents.send('yytv:player-target', { reservedTitle: row.title });
        } else onReserved(row);
      },
    });
  }

  async open(window, bounds) {
    this.window = window;
    this.bounds = bounds;
    await this.ensureStarted();
    this.layout();
  }

  ensureStarted() {
    if (!this.starting) this.starting = this.start().catch(async error => {
      await this.dispose();
      this.starting = null;
      throw error;
    });
    return this.starting;
  }

  async initialize() {
    this.autoplayEnabled = (await this.library.playlist().catch(() => null))?.enabled !== false;
    this.pollTimer = setInterval(() => { void this.pollReservations(true); }, POLL_MS);
    this.pollTimer.unref();
    void this.pollReservations();
  }

  async pollReservations(scheduled = false) {
    if (this.stopping) return;
    void this.serials.poll(scheduled).catch(() => this.log('Short drama update check failed.'));
    try {
      // A fresh install stays lazy until a user opens the short-drama page.
      if (!this.starting) await fs.access(path.join(this.lvguo.directory, 'session.json'));
      if (this.stopping) return;
      await this.ensureStarted();
      if (!this.stopping) await this.library.poll();
    } catch { /* A removed session or a temporary error is retried later. */ }
  }

  async followingReservations({ force = false, seenId } = {}) {
    if (this.stopping) return { signedIn: false };
    if (!this.starting) {
      try { await fs.access(path.join(this.lvguo.directory, 'session.json')); }
      catch { return { signedIn: false }; }
    }
    await this.ensureStarted();
    if (seenId) await this.library.markSeen(seenId);
    return this.library.data('reservations', force);
  }

  send(state) {
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send('libretv:hongguo-event', state);
  }

  accountUpdated(payload) {
    this.library.accountChanged();
    if (payload?.sessionExpired) this.onReservationLogin('expired');
    this.onFollowChange(true);
    this.send({ kind: 'account', error: payload?.error ? '红果登录暂未完成，请重试。' : '' });
    const contents = this.view?.webContents;
    if (contents && !contents.isDestroyed()) contents.send('yytv:player-target', { reservationAccountChanged: true });
    if (payload?.signedIn === true) void this.pollReservations();
  }

  invoke(channel, ...args) {
    const handler = this.scope?.handlers.get(channel);
    const sender = this.view?.webContents;
    if (!handler || !sender || sender.isDestroyed()) throw new Error('短剧原生接口暂不可用');
    return handler({ sender, senderFrame: sender.mainFrame }, ...args);
  }

  navigate(page) {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed()) throw new Error('短剧原生页面暂不可用');
    this.clearSeasonHandoff();
    this.playerTarget = null;
    contents.send('navigate', { page });
  }

  async watchingHistory() {
    const local = async () => ({ rows: await readLocalShortDramaHistory(this.data) });
    if (!this.starting) {
      try {
        await fs.access(path.join(this.lvguo.directory, 'session.json'));
      } catch (error) {
        if (error.code === 'ENOENT') return local();
        throw error;
      }
    }
    await this.ensureStarted();
    try {
      const { account, results } = await this.coreAccount.history();
      return account ? { accountId: account.id, rows: accountShortDramaHistory(results) } : local();
    } catch (error) {
      if (error.cause?.mediaStatus === 401) return local();
      throw error;
    }
  }

  localWatched() {
    return readLocalShortDramaWatched(this.data);
  }

  async loadAchievementDetails(seriesId, formatOnly) {
    await this.ensureStarted();
    if (this.stopping) return {};
    // directoryFor coalesces this with the season lookup, even for a cold cache.
    const directory = this.lvguo.directoryFor(seriesId, { limit: 5500 }).catch(() => null);
    if (formatOnly) return { core: await directory };
    const [detail, plan, core] = await Promise.all([
      Promise.resolve().then(() => this.invoke('get-public-details', seriesId)).catch(() => null),
      this.playerSeasons({ id: seriesId }),
      directory,
    ]);
    return { detail, plan, core };
  }

  historyEpisodeTotal(seriesId) {
    const check = this.historyDirectoryQueue.then(async () => {
      if (!this.window || this.stopping) return null;
      const detail = await this.lvguo.directoryFor(seriesId);
      return parseCoreEpisodeDirectory(detail, seriesId).total;
    }).catch(() => null);
    this.historyDirectoryQueue = check;
    return check;
  }

  async downloads(action, taskId) {
    if (!this.starting && !action) {
      try {
        const saved = JSON.parse(await fs.readFile(path.join(this.data, 'data.json'), 'utf8'));
        if (!Array.isArray(saved.tasks) || !saved.tasks.length) return [];
      } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    }
    await this.ensureStarted();
    if (!action) return normalizeDownloads(await this.invoke('get-download-tasks'), this.seasonTitle);
    const channel = Object.hasOwn(permittedDownloadActions, action) && permittedDownloadActions[action];
    if (!channel || typeof taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(taskId)) throw new Error('短剧下载操作无效');
    const result = await this.invoke(channel, taskId);
    if (!result?.success) throw new Error(result?.error || '短剧下载操作未完成');
    return normalizeDownloads(await this.invoke('get-download-tasks'), this.seasonTitle);
  }

  async downloadPrefs(patch) {
    await this.ensureStarted();
    return this.invoke('yytv-download-prefs', patch ?? null);
  }

  async downloadActivity() {
    if (!this.starting) return 0;
    await this.starting;
    const tasks = await this.invoke('get-download-tasks');
    return Array.isArray(tasks) ? tasks.filter(task =>
      typeof task?.id === 'string' && (task.status === 'pending' || task.status === 'downloading')
    ).length : 0;
  }

  async setWatched(seriesId, watched) {
    const completion = await this.invoke('yytv-series-completion', seriesId, watched);
    this.send({ kind: 'progress', marked: true });
    const contents = this.view?.webContents;
    if (contents && !contents.isDestroyed()) {
      contents.send('yytv:player-target', { id: seriesId, completedEpisodes: completion.episodes });
    }
    return completion;
  }

  async playerContext(target) {
    const result = await this.invoke('get-series-episodes', target.id);
    const data = result?.data;
    const card = dramaCard(data);
    if (!result?.success || !card) throw new Error('暂时无法读取短剧分集');
    const cloud = await this.library.data('favorites').catch(() => null);
    const favorites = cloud?.signedIn ? cloud.rows : await this.library.localItems();
    return { card, episodes: playbackEpisodes(data.episodes), favorite: favorites.some(row => row.id === target.id),
      favoriteCloud: cloud?.signedIn === true,
      completedEpisodes: await this.invoke('yytv-episode-completions', target.id) };
  }

  playerSeasons(target) {
    const requests = this.seasonRequests ??= new Map();
    const now = Date.now();
    const existing = requests.get(target.id);
    if (existing?.expires > now) return existing.request;
    for (const [key, cached] of requests) if (cached.expires <= now) requests.delete(key);
    const entry = { expires: Infinity };
    entry.request = this.loadVerifiedSeasons(target.id).catch(() => ({ rows: [], partial: true })).then(value => {
      const completedAt = Date.now();
      entry.expires = completedAt + 60000;
      for (const row of value.rows) {
        if (!(requests.get(row.id)?.expires > completedAt)) requests.set(row.id, entry);
      }
      return value;
    });
    requests.set(target.id, entry);
    return entry.request;
  }

  async loadVerifiedSeasons(seriesId) {
    const publicDetails = async id => this.invoke('get-public-details', id);
    const core = await this.lvguo.directoryFor(seriesId, { limit: 5500 }).catch(() => null);
    const relatedSeasons = async id => relatedWorks(await this.relatedPlan(id));
    let albumSeasons = [];
    if (core?.id === seriesId && core.multiSeason && id(core.relatedAlbumId)) {
      const [items, links] = await Promise.all([
        this.lvguo.seriesSeasons(seriesId).catch(() => []),
        relatedSeasons(seriesId).catch(() => []),
      ]);
      albumSeasons = items;
      const rows = coreSeasonRows(albumSeasons, core, this.seasonTitle, links);
      if (rows) return { rows, partial: false, key: 'album:' + core.relatedAlbumId, albumSeasons };
    }
    const detail = await publicDetails(seriesId).catch(() => null);
    const fromCore = core && dramaCard({ series_id: core.id, series_title: core.title, cover: core.cover, total: core.count });
    const card = fromCore || dramaCard(detail) || dramaCard((await this.invoke('get-series-episodes', seriesId))?.data);
    if (card?.id !== seriesId) return { rows: [], partial: true };
    const deadline = Date.now() + 12000;
    const result = await findVerifiedSeasons(card, {
      seasonTitle: this.seasonTitle, publicDetails, detail, relatedSeasons,
      search: async (title, page) => ({ success: true, ...await this.searchCatalog(title, page, { deadline }) }),
    });
    const group = seasonGroup(detail, seriesId);
    return { ...result, key: group ? 'group:' + group : undefined, albumSeasons };
  }

  async searchCatalog(query, page, options) {
    const { items, more } = await this.lvguo.searchCatalog(query, page, options);
    const seen = new Set();
    const results = items.flatMap(row => {
      if (!id(row?.id) || typeof row.title !== 'string' || !row.title.trim() || seen.has(row.id)) return [];
      seen.add(row.id);
      return [{ series_id: row.id, series_title: row.title, cover: row.cover, description: row.intro,
        total: row.episodes, tags: labels(typeof row.category === 'string' ? row.category.split(/[,，、|]/) : []) }];
    });
    return { results, hasMore: page < 50 && more && results.length > 0 };
  }

  refreshPlayerSeasons() {
    const contents = this.view?.webContents;
    if (contents && !contents.isDestroyed()) contents.send('yytv:player-target', { seasonsChanged: true });
  }

  findSeasonReservation(seriesId, { rows, albumSeasons }) {
    return findUpcomingSeason(seriesId, rows, {
      fetchRelated: id => this.relatedPlan(id),
      publicDetails: id => this.invoke('get-public-details', id),
      albumSeasons,
    });
  }

  isPlayingSeries(seriesId) {
    return this.playerTarget?.id === seriesId && this.isActivePlayer(this.playerTarget);
  }

  async upcomingSeason(seriesId) {
    const result = await this.playerSeasons({ id: seriesId });
    const { rows } = result;
    const latest = rows.at(-1);
    if (!latest || rows.filter(row => row.season === latest.season).length !== 1) return null;
    const requests = this.upcomingSeasonRequests ??= new WeakMap();
    if (!requests.has(result)) requests.set(result, this.findSeasonReservation(latest.id, result));
    return requests.get(result);
  }

  async seasonReservationInfo(seriesId) {
    const candidate = await this.upcomingSeason(seriesId);
    if (!candidate || this.stopping) return null;
    const status = await this.library.reservationState(candidate);
    const card = dramaCard({ series_id: candidate.seriesId, series_title: candidate.title, cover: candidate.cover, description: candidate.description });
    return { ...card, upcoming: true, season: candidate.season, status, refreshMs: POLL_MS };
  }

  async seasonReservation(target) {
    const result = await this.seasonReservationInfo(target.id);
    return this.isPlayingSeries(target.id) ? result : null;
  }

  async checkSeasonLaunch(target, seriesId) {
    if (!id(seriesId)) return false;
    const related = relatedWorks(await this.relatedPlan(target.id));
    const online = related.some(row => row.seriesId === seriesId && row.playable && !row.pending);
    return online && this.isPlayingSeries(target.id);
  }

  async reserveNextSeason(seriesId, nextId, isCurrent) {
    if (!id(nextId)) throw new Error('无效的预约剧集');
    const candidate = await this.upcomingSeason(seriesId);
    if (candidate?.seriesId !== nextId || !isCurrent()) throw new Error('预约状态已变化，请刷新季度列表');
    const account = await this.library.status();
    if (!isCurrent()) return 'unavailable';
    if (!account) {
      this.onReservationLogin('required');
      return 'login';
    }
    const result = await this.library.submitReservation(candidate, account.id, isCurrent);
    if (result === 'online') this.refreshPlayerSeasons();
    return result;
  }

  reserveDetailSeason(seriesId, nextId) {
    const window = this.window;
    return this.reserveNextSeason(seriesId, nextId, () => !this.stopping && this.window === window &&
      !!window && !window.isDestroyed() && new URL(window.webContents.getURL()).pathname === ROUTE);
  }

  relatedPlan(seriesId) {
    this.relatedRequests ??= new Map();
    const existing = this.relatedRequests.get(seriesId);
    if (existing?.expires > Date.now()) return existing.request;
    const entry = { expires: Infinity };
    entry.request = this.invoke('yytv-related-works', seriesId).then(payload => {
      entry.expires = Date.now() + 60000;
      return payload;
    }).catch(error => {
      if (this.relatedRequests.get(seriesId) === entry) this.relatedRequests.delete(seriesId);
      throw error;
    });
    this.relatedRequests.set(seriesId, entry);
    if (this.relatedRequests.size > 64) this.relatedRequests.delete(this.relatedRequests.keys().next().value);
    return entry.request;
  }

  async dramaMetadata(seriesId, includeOfficial = false) {
    const [core, publicResult] = await Promise.all([
      this.lvguo.directoryFor(seriesId, { limit: 5500 }).catch(() => null),
      Promise.resolve().then(() => this.invoke('get-public-details', seriesId)).catch(() => null),
    ]);
    const publicInfo = publicResult?.success && id(publicResult.series_id) === seriesId ? publicResult : {};
    const tags = labels([publicInfo.yytv_format, ...labels(publicInfo.tags)]);
    const description = [core?.intro, publicInfo.description].find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 1500) || '';
    const original = /(?:改编自|原著(?:小说)?[为：:]?)\s*[^。；;《]{0,24}《([^》]{1,80})》/.exec(description)?.[1] || '';
    const originalCredit = metadataText(core?.originalBook, 300);
    const originalTitle = /《([^》]{1,80})》/.exec(originalCredit)?.[1]?.trim()
      || (id(core?.bookId) && originalCredit.length <= 80 && !/[。！？]/.test(originalCredit) ? originalCredit : '');
    const author = metadataText(core?.author);
    const creditedNovel = originalNovel(seriesId, publicInfo, description)
      || originalNovel(seriesId, publicInfo, metadataText(publicInfo.description, 1500));
    const titleKey = title => title.normalize('NFKC').replace(/\s+/g, '');
    const novel = creditedNovel
      ? { ...creditedNovel, author: creditedNovel.author || (author && titleKey(creditedNovel.title) === titleKey(originalTitle) ? author : undefined) }
      : originalTitle ? { title: originalTitle, author: author || undefined } : undefined;
    const credits = dramaCredits(core, publicInfo.cast);
    const validRating = value => Number.isFinite(value) && value > 0 && value <= 10;
    const rating = [Number(metadataText(core?.rating).replace(/\s*分$/, '')), publicInfo.rating].find(validRating);
    // Hongguo's "全N集" label can also summarize the currently available episodes of a serial.
    const completionStatus = publicInfo.series_status === 0 ? 'ongoing'
      : publicInfo.series_status === 1 ? 'completed' : 'unknown';
    const episodeCount = [publicInfo.aired_episode_count, core?.count]
      .find(value => Number.isSafeInteger(value) && value > 0);
    return { seriesId, seriesGroupId: seasonGroup(publicInfo, seriesId),
      title: (typeof publicInfo.series_title === 'string' ? publicInfo.series_title : '') || core?.title?.trim() || '', tags, description,
      original, originalNovel: novel, credits, cast: credits.map(member => member.name),
      heat: metadataText(core?.heat, 40),
      rating,
      plays: Number.isSafeInteger(core?.plays) && core.plays > 0 ? core.plays : undefined,
      publishedAt: Number(publicInfo.published_at) || 0,
      episodeLabel: typeof publicInfo.episode_label === 'string' ? publicInfo.episode_label : '',
      completionStatus, episodeCount,
      ...(includeOfficial && publicInfo.success ? { official: Array.isArray(publicInfo.yytv_recommendations) ? publicInfo.yytv_recommendations : [] } : {}) };
  }

  publicCatalog = pacedCatalog(options => this.invoke('browse-list', { ...options, catalogScope: 'browse', catalogChannel: 'web' }));

  async playerInfo(seriesId) {
    const seasonRequest = this.playerSeasons({ id: seriesId }).catch(() => null);
    const relatedRequest = this.relatedPlan(seriesId).then(relatedWorks).catch(() => []);
    const current = await this.dramaMetadata(seriesId);
    const [related, works] = await Promise.all([seasonRequest, relatedRequest]);
    const seasons = related?.rows?.length > 1 ? related.rows : [];
    const versions = dramaVersions(current, works, seasons, this.seasonTitle);
    return { ...current, seasons, versions };
  }

  playerRecommendations(seriesId) {
    this.recommendationRequests ??= new Map();
    const existing = this.recommendationRequests.get(seriesId);
    if (existing?.expires > Date.now()) return existing.request;
    const entry = { expires: Infinity };
    entry.request = this.loadPlayerRecommendations(seriesId).then(result => {
      entry.expires = Date.now() + (result.rows.length && !result.unavailable ? 3 * 60 * 1000 : 12 * 1000);
      entry.result = result.unavailable && existing?.result?.rows.length ? existing.result : result;
      return entry.result;
    }).catch(error => {
      if (this.recommendationRequests.get(seriesId) === entry) this.recommendationRequests.delete(seriesId);
      throw error;
    });
    this.recommendationRequests.set(seriesId, entry);
    if (this.recommendationRequests.size > 48) this.recommendationRequests.delete(this.recommendationRequests.keys().next().value);
    return entry.request;
  }

  async loadPlayerRecommendations(seriesId) {
    const current = await this.dramaMetadata(seriesId, true);
    const merge = rows => mergePublicRecommendations(current, current.official || [], rows, this.seasonTitle);
    const rank = catalogs => ({
      rows: merge(recommendDramas(current, catalogs, [], this.seasonTitle)),
      format: recommendationFormatLabel(current, catalogs, []),
    });
    const officialRows = merge([]);
    let previewed = !!officialRows.length;
    if (previewed) this.send({ kind: 'recommendations', id: seriesId, result: { rows: officialRows, format: '' } });
    const catalogs = await loadRecommendationCatalogs(this.publicCatalog, current, '', partial => {
      if (previewed) return;
      const result = rank(partial);
      if (!result.rows.length) return;
      previewed = true;
      this.send({ kind: 'recommendations', id: seriesId, result });
    });
    return { ...rank(catalogs), unavailable: !current.title || catalogs.pages.length > 0 && catalogs.pages.every(page => !page.available) };
  }

  async topicDramas(seriesId, tag, page) {
    const current = await this.dramaMetadata(seriesId);
    return browseDramaTopic(this.publicCatalog, current, tag, page);
  }

  async playerAction(name, value) {
    const target = this.playerTarget;
    if (!this.isActivePlayer(target)) return null;
    if (name === 'playback-timing') {
      const { episode, path, totalMs, waitForBufferMs, waitForSourceMs, firstFrameMs } = value || {};
      const times = [totalMs, waitForBufferMs, waitForSourceMs, firstFrameMs];
      if (!Number.isSafeInteger(episode) || episode < 1 || episode > 10000
        || !['warm', 'prepared', 'online'].includes(path)
        || !times.every(ms => Number.isSafeInteger(ms) && ms >= 0 && ms <= 120000)) return null;
      if (++this.playbackTimingSamples % 20 === 0 || totalMs >= 150) {
        this.log(`Short drama handoff episode=${episode} path=${path} totalMs=${totalMs} waitForBufferMs=${waitForBufferMs} waitForSourceMs=${waitForSourceMs} firstFrameMs=${firstFrameMs}`);
      }
      return true;
    }
    if (name === 'playback-health') {
      const { episode, reason, action, quality, positionMs, rate, bufferedMs, ready, observedMs, presentedFps, dropPercent } = value || {};
      const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
      if (!integer(episode, 1, 10000)
        || !['buffering', 'stalled', 'frozen', 'dropped'].includes(reason)
        || !['reconnect', 'downgraded'].includes(action)
        || !['1080p', '720p', 'auto'].includes(quality)
        || !Number.isFinite(rate) || rate < 0.25 || rate > 4
        || !integer(positionMs, 0, 86400000) || !integer(bufferedMs, 0, 86400000)
        || !integer(ready, 0, 4) || !integer(observedMs, 6000, 120000)
        || !(presentedFps === null || integer(presentedFps, 0, 1000))
        || !(dropPercent === null || integer(dropPercent, 0, 100))) return null;
      this.log(`Short drama playback recovery episode=${episode} quality=${quality} action=${action} reason=${reason} positionMs=${positionMs} rate=${rate} bufferedMs=${bufferedMs} ready=${ready} observedMs=${observedMs} presentedFps=${presentedFps ?? 'unknown'} dropPercent=${dropPercent ?? 'unknown'}`);
      return true;
    }
    if (name === 'playback-failure') {
      const { episode, code, quality, action, phase, pictureFailure } = value || {};
      if (!Number.isSafeInteger(episode) || episode < 1 || episode > 10000 || ![2, 3, 4].includes(code)
        || !['1080p', '720p', 'auto'].includes(quality) || !['reconnect', 'downgraded', 'manual'].includes(action)
        || !['startup', 'playing'].includes(phase)) return null;
      const reason = code === 3 && ['no-picture', 'quality-mismatch'].includes(pictureFailure)
        ? pictureFailure : { 2: 'network', 3: 'decode', 4: 'source' }[code];
      this.log(`Short drama media failure episode=${episode} code=${code} quality=${quality} phase=${phase} action=${action} reason=${reason}`);
      return true;
    }
    if (name === 'context') return this.playerContext(target);
    if (name === 'seasons') {
      const result = await this.playerSeasons(target);
      if (!this.isActivePlayer(target)) return null;
      const previous = this.playerSeasonSelection;
      const rows = result.partial && previous?.id === target.id
        ? [...new Map([...previous.rows, ...result.rows].map(row => [row.id, row])).values()].sort((a, b) => a.season - b.season)
        : result.rows;
      this.playerSeasonSelection = { id: target.id, rows };
      return { rows, partial: result.partial, key: result.key };
    }
    if (name === 'season-reservation') return this.seasonReservation(target);
    if (name === 'check-season-launch') return this.checkSeasonLaunch(target, value);
    if (name === 'reserve-season') return this.reserveNextSeason(target.id, value, () => this.isPlayingSeries(target.id));
    if (name === 'scroll' && typeof value === 'number' && Number.isFinite(value) && !this.playerFullscreen && this.owner?.contentView === this.root) {
      this.send({ kind: 'player-scroll', delta: Math.max(-1200, Math.min(1200, value)) });
      return true;
    }
    if (name === 'autoplay-state' && typeof value === 'boolean') {
      if (this.autoplayEnabled !== value) await this.playlist({ enabled: value }, false);
      return true;
    }
    if (name === 'download') return this.queueDownloads(target, value);
    if (name === 'prefetch' && value?.id === target.id && id(value.id) &&
        (value.enabled === undefined || typeof value.enabled === 'boolean')) {
      const prefs = await this.playbackPrefs({});
      const automatic = value.automatic === true;
      const enabled = automatic && prefs.cache_next_episode ? undefined : value.enabled;
      const override = await this.library.prefetchOverride(target.id, enabled, automatic);
      if (!this.isActivePlayer(target) && this.playerTarget?.id !== target.id) return null;
      return { id: target.id, override, enabled: override ?? prefs.cache_next_episode };
    }
    if (name === 'pin') return this.invoke('yytv-small-window-pin', value);
    if ((name === 'fullscreen' || name === 'window-fullscreen') && typeof value === 'boolean') {
      return value ? this.enterPlayerFullscreen(name === 'window-fullscreen') : this.leavePlayerFullscreen();
    }
    if (name === 'favorite') return this.toggleFavorite(target.id, async () => {
      const { card } = await this.playerContext(target);
      return { series_id: card.seriesId, series_title: card.title, cover: card.cover, episode_count: card.total };
    }, () => this.isActivePlayer(target));
    if (name === 'season-episodes' || name === 'season-episode') {
      const seriesId = id(name === 'season-episodes' ? value : value?.seriesId);
      const selection = this.playerSeasonSelection;
      if (!seriesId || selection?.id !== target.id || !selection.rows.some(row => row.id === seriesId)) return null;
      if (name === 'season-episode') {
        const episode = value.episode;
        if (!Number.isSafeInteger(episode) || episode < 1 || episode > 10000) throw new Error('无效的短剧集数');
        return this.playSeason(target, seriesId, episode);
      }
      const directory = await this.invoke('yytv-season-episodes', seriesId);
      if (!this.isPlayingSeries(target.id)) return null;
      return { ...directory, episodes: playbackEpisodes(directory.episodes) };
    }
    if (name === 'episode' || name === 'retry') {
      if (!Number.isSafeInteger(value) || value < 1 || value > 10000) throw new Error('无效的短剧集数');
      return this.invoke('play-series', {
        seriesId: target.id, vidIndex: value, resume: name === 'retry', episodeOnly: name === 'episode',
        recommendation: target.recommendation,
      });
    }
    return null;
  }

  async toggleFavorite(seriesId, localCard, isCurrent = () => true) {
    const account = await this.library.status();
    if (!isCurrent()) return null;
    if (account) {
      const result = await this.library.setFavorite(seriesId, undefined, account.id);
      return isCurrent() ? result : null;
    }
    const card = await localCard();
    if (!isCurrent()) return null;
    const rows = await this.library.localItems(card);
    this.send({ kind: 'favorites' });
    return { favorite: rows.some(row => row.id === seriesId), cloud: false };
  }

  async playlist(change, apply = true) {
    const list = await this.library.playlist(change);
    this.autoplayEnabled = list.enabled;
    if (!list.enabled) this.clearSeasonHandoff();
    if (typeof change?.enabled === 'boolean' && apply && this.playerTarget) {
      this.view.webContents.send('yytv:player-target', { id: this.playerTarget.id, autoplay: list.enabled });
    }
    this.send({ kind: 'playlist', list });
    return list;
  }

  async playbackPrefs(input) {
    const patch = Object.fromEntries(['cache_next_episode', 'auto_delete_watched']
      .filter(key => typeof input[key] === 'boolean').map(key => [key, input[key]]));
    if (['native', 'custom'].includes(input.picture_in_picture_mode)) patch.picture_in_picture_mode = input.picture_in_picture_mode;
    const prefs = await this.invoke('yytv-playback-prefs', Object.keys(patch).length ? patch : null);
    if (Object.keys(patch).length) {
      const settings = await this.invoke('get-settings');
      await this.view.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: ${JSON.stringify({
        ...prefs, compat_mode: settings.compat_mode, show_danmaku_controls: settings.show_danmaku_controls,
      })} }))`);
      if (typeof patch.cache_next_episode === 'boolean' && this.playerTarget) {
        this.view.webContents.send('yytv:player-target', { prefetchDefaultChanged: true });
      }
    }
    return prefs;
  }

  async queueDownloads(target, request) {
    const { scope, episodes } = request || {};
    if (!['selected', 'season', 'all'].includes(scope) || this.queueingDownloads) {
      throw new Error('请等待当前下载提交完成');
    }
    if (scope === 'selected' && (!Array.isArray(episodes) || !episodes.length || episodes.length > 10000 ||
        episodes.some(index => !Number.isSafeInteger(index) || index < 1 || index > 10000))) {
      throw new Error('请选择要下载的分集');
    }
    this.queueingDownloads = true;
    try {
      let ids = [target.id];
      if (scope === 'all') {
        const { rows, partial } = await this.playerSeasons(target);
        if (partial || !rows.length || new Set(rows.map(row => row.season)).size !== rows.length) {
          throw new Error('无法确认完整季度，请刷新后重试');
        }
        ids = rows.map(row => row.id);
        for (const seriesId of ids) await this.resolveSeries(seriesId);
      }
      let count = 0, failed = 0;
      for (const seriesId of ids) {
        try { count += await this.invoke('yytv-download-episodes', seriesId, scope === 'selected' ? episodes : null); }
        catch (error) {
          if (ids.length === 1) throw error;
          failed++;
        }
      }
      return { success: true, count, failed };
    } finally { this.queueingDownloads = false; }
  }

  async resolveSeries(seriesId) {
    const resolved = await this.invoke('search-resolve', seriesId);
    const card = dramaCard(resolved?.data);
    if (!resolved?.success || card?.id !== seriesId || !Array.isArray(resolved.data.episodes)) throw new Error('暂时无法获取剧集分集');
    const episodes = playbackEpisodes(resolved.data.episodes);
    return { ...card, total: episodes.length, episodes };
  }

  async playSeason(target, seriesId, episode) {
    return this.playResolved(target, await this.resolveSeries(seriesId), episode);
  }

  async playResolved(target, detail, episode) {
    if (!this.isActivePlayer(target) || !detail.episodes.some(row => !row.locked && (!episode || row.index === episode))) return null;
    const result = await this.invoke('play-series', { seriesId: detail.seriesId, vidIndex: episode, resume: !episode,
      ...(target.recommendation === true && { recommendation: true }) });
    if (result?.success) this.send({ kind: 'season', detail, episode });
    return result;
  }

  clearSeasonHandoff() {
    this.seasonHandoff?.controller.abort();
    this.seasonHandoff = null;
  }

  prepareSeasonHandoff(target, lastEpisode) {
    if (!this.isActivePlayer(target) || this.autoplayEnabled === false) return;
    const previous = this.seasonHandoff;
    if (previous?.target === target && previous.lastEpisode === lastEpisode && previous.expires > Date.now()) return previous.request;
    this.clearSeasonHandoff();
    const handoff = { target, lastEpisode, expires: Date.now() + SEASON_HANDOFF_TTL, controller: new AbortController() };
    this.seasonHandoff = handoff;
    handoff.request = this.loadSeasonHandoff(handoff).catch(() => {});
    return handoff.request;
  }

  async loadSeasonHandoff(handoff) {
    const { target, controller } = handoff;
    const active = () => !controller.signal.aborted && this.isActivePlayer(target) && this.autoplayEnabled !== false;
    const { rows, partial } = await this.playerSeasons(target);
    const next = remainingSeasons(rows, target.id, partial)?.[0];
    if (!next || !active()) return;
    // The directory request shares the adapter's cache with search-resolve, without registering a new work yet.
    const directory = await this.invoke('yytv-season-episodes', next.id);
    const episode = nextUnfinishedEpisode(playbackEpisodes(directory.episodes), directory.completedEpisodes);
    if (!episode?.vid || !active()) return;
    const quality = this.playerQuality || '1080p';
    handoff.next = { id: next.id, episode: episode.index, vid: episode.vid, quality };
    const media = await this.lvguo.prepare(episode.vid, quality, controller.signal, { prefetch: true, exact720: quality === '720p' });
    if (!active() || !media) return;
    handoff.media = media;
    handoff.expires = Date.now() + SEASON_HANDOFF_TTL;
  }

  preparePlayerMedia(vid, quality, signal, options) {
    const handoff = this.seasonHandoff;
    const next = handoff?.next;
    if (next?.id === this.playerTarget?.id && next?.episode === this.playerTarget?.episode && next?.vid === vid && !options.prefetch) {
      const prepared = !options.fresh && quality === next.quality && handoff.expires > Date.now() && handoff.media?.child === this.lvguo.child
        ? handoff.media : null;
      this.clearSeasonHandoff();
      signal.throwIfAborted();
      if (prepared) return prepared;
    }
    return this.lvguo.prepare(vid, quality, signal, options);
  }

  async handleEpisodeCompletion(seriesId, episode) {
    const target = this.playerTarget;
    if (!this.isActivePlayer(target) || target.id !== seriesId) return;
    await Promise.allSettled([this.advanceSeason(target), this.recordSeasonCompletion(target, episode)]);
  }

  async recordSeasonCompletion(target, episode) {
    const seriesId = target.id;
    const result = await this.invoke('get-series-episodes', seriesId);
    if (!result?.success || this.stopping) return;
    const episodes = playbackEpisodes(result.data?.episodes);
    if (!episodes.some(row => row.index === episode && !row.locked)) return;
    const lastPlayable = Math.max(0, ...episodes.filter(row => !row.locked).map(row => row.index));
    if (episode !== lastPlayable) return;
    const finalEpisode = Math.max(0, ...episodes.map(row => row.index));
    const total = Number(result.data?.total || result.data?.episode_count || 0);
    if (episode === finalEpisode && episode >= total) {
      this.send({ kind: 'progress', finished: true });
      const completed = new Set(await this.invoke('yytv-episode-completions', seriesId).catch(() => []));
      const card = dramaCard(result.data);
      if (card && episodes.every(row => !row.locked && completed.has(row.index))) {
        // A last playable episode alone does not establish a complete directory.
        if (total > 0 && new Set(episodes.map(row => row.index)).size === total) {
          this.send({ kind: 'completed', card });
        }
        this.onSeriesFinished?.({ kind: 'short', title: card.title, cover: card.cover, seriesId }, Date.now());
      }
    }
    if (episode === finalEpisode) await this.reserveAfterFinalEpisode(target);
  }

  async reserveAfterFinalEpisode(target) {
    const seriesId = target.id;
    if (this.reserving.has(seriesId)) return;
    this.reserving.add(seriesId);
    try {
      const account = await this.library.status();
      if (!account || this.stopping) return;
      const seasons = await this.playerSeasons(target);
      const candidate = await this.findSeasonReservation(seriesId, seasons);
      if (!candidate || this.stopping) return;
      await this.library.reserve(candidate, account.id, () => !this.stopping);
    } finally {
      this.reserving.delete(seriesId);
    }
  }

  async advanceSeason(target) {
    if (!this.isActivePlayer(target) || this.advancing === target || this.lastAdvance === target) return;
    const seriesId = target.id;
    this.advancing = target;
    try {
      if (this.autoplayEnabled === false) return;
      const { rows, partial } = await this.playerSeasons(target);
      const remaining = remainingSeasons(rows, seriesId, partial);
      if (!remaining) return;
      const allowed = () => this.isActivePlayer(target) && this.autoplayEnabled !== false;
      for (const row of remaining) {
        if (!allowed()) return;
        const [detail, completed] = await Promise.all([this.resolveSeries(row.id), this.invoke('yytv-episode-completions', row.id)]);
        const episode = nextUnfinishedEpisode(detail.episodes, completed);
        if (!episode) continue;
        if (allowed() && (await this.playResolved(target, detail, episode.index))?.success) this.lastAdvance = target;
        return;
      }
      if (partial || !allowed()) return;
      const list = await this.playlist({ remove: rows.map(row => row.id) });
      if (!list.enabled || !allowed() || !list.rows.length) return;
      const detail = await this.resolveSeries(list.rows[0].seriesId);
      if (allowed()) {
        if ((await this.playResolved(target, detail, 0))?.success) this.lastAdvance = target;
      }
    } finally { if (this.advancing === target) this.advancing = null; }
  }

  isActivePlayer(target) {
    return !!target && this.playerTarget === target && !this.stopping &&
      (!!this.window || !!this.owner && this.owner.contentView !== this.root);
  }

  async readLegacyFavorites() {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed()) throw new Error('短剧本机收藏暂不可用');
    const rows = await contents.executeJavaScript("JSON.parse(localStorage.getItem('hongguo:public-library:v1') || '[]')");
    if (!Array.isArray(rows)) throw new Error('原有短剧收藏格式不正确');
    return rows;
  }

  async reservationLogin(input) {
    if (this.stopping || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error('红果登录暂不可用');
    await this.ensureStarted();
    if (this.stopping) throw new Error('红果登录暂不可用');
    return hongguoBridge(this, 'login-qr', input);
  }

  setReservationLoginVisible(visible) {
    this.reservationLoginVisible = visible;
    this.layout();
    if (visible && this.window && !this.window.isDestroyed()) this.window.webContents.focus();
  }

  async bridge(action, input) {
    if (!this.starting || !this.window || this.stopping || typeof action !== 'string' ||
        (input !== undefined && (!input || typeof input !== 'object' || Array.isArray(input)))) throw new Error('短剧分页暂不可用');
    await this.starting;
    if (!this.window || this.stopping) throw new Error('短剧分页暂不可用');
    return hongguoBridge(this, action, input);
  }

  async cache(kind) {
    // A cache summary on the YYTV home page must keep an unopened module lazy.
    let online = { bytes: 0, count: 0, protectedCount: 0, removed: 0, failed: 0 };
    let blocked = false;
    let titles = new Map();
    if (this.starting) {
      if (kind || !this.view) await this.starting;
      if (this.stopping) throw new Error('短剧模块正在关闭');
      if (kind === 'compat') {
        // A paused video can still need its cached file for the next Range request.
        blocked = await this.view.webContents.executeJavaScript(
          '!!document.pictureInPictureElement || [...document.querySelectorAll("video")].some(video => !!(video.currentSrc || video.getAttribute("src")))',
        );
      }
      const snapshot = await this.invoke('yytv-cache-access', kind === 'online');
      if (!snapshot?.online) throw new Error('短剧缓存暂不可用');
      online = snapshot.online;
      titles = new Map(snapshot.compatNames || []);
      blocked ||= snapshot.compatBusy;
    }
    let compat = manageCompatCache(this.data, false, titles);
    if (!this.starting && compat.count) {
      try {
        const saved = JSON.parse(await fs.readFile(path.join(this.data, 'data.json'), 'utf8'));
        for (const row of Array.isArray(saved.series) ? saved.series : []) {
          if (id(row?.series_id)) titles.set(String(row.series_id), row.series_title);
        }
      } catch {}
      if (titles.size) compat = manageCompatCache(this.data, false, titles);
    }
    if (kind === 'compat' && !blocked && compat.count) compat = manageCompatCache(this.data, true, titles);
    return { online, compat: { ...compat, blocked } };
  }

  updateBounds(bounds) {
    if (!this.window) return;
    this.bounds = bounds;
    this.layout();
  }

  layout() {
    const window = this.window;
    const root = this.root;
    if (!window || window.isDestroyed() || !root || !this.view || this.owner.isDestroyed()) return;
    if (this.owner.contentView !== root) return; // The module can move its view to its own small window.
    const fullscreen = this.playerFullscreen?.window === window ? this.playerFullscreen : null;
    if (this.reservationLoginVisible || this.bounds?.overlay || (!fullscreen && (!this.bounds || this.bounds.width <= 0 || this.bounds.height <= 0))) {
      this.excludePlayerView();
      return;
    }
    const available = window.contentView.getBounds();
    const zoom = window.webContents.getZoomFactor();
    const stage = this.bounds;
    const bounds = fullscreen
      ? { x: 0, y: 0, width: available.width, height: available.height }
      : {
          x: Math.round(stage.x * zoom), y: Math.round(stage.y * zoom), clipTop: Math.round(stage.clipTop * zoom),
          width: Math.round(stage.width * zoom), height: Math.round(stage.height * zoom),
        };
    const x = Math.min(Math.max(0, bounds.x), available.width);
    const y = Math.min(Math.max(0, bounds.y, bounds.clipTop || 0), available.height);
    const cut = Math.max(0, y - bounds.y);
    const width = Math.min(bounds.width, available.width - x);
    const height = Math.min(bounds.height - cut, available.height - y);
    if (width <= 0 || height <= 0) {
      this.excludePlayerView();
      return;
    }
    if (!this.attached) {
      this.attached = new electron.View();
      this.attached.addChildView(root);
    }
    this.attached.setBounds({ x, y, width, height });
    // On macOS an oversized child can receive input outside its parent's visible clip.
    root.setBounds({ x: 0, y: 0, width, height });
    const display = fullscreen && !fullscreen.windowOnly ? electron.screen.getDisplayMatching(window.getBounds()) : null;
    this.setStageCrop(height === bounds.height ? 0 : bounds.height, cut, display?.bounds, stage?.showPlaybackInfo);
    root.setVisible(true);
    if (!window.contentView.children.includes(this.attached)) window.contentView.addChildView(this.attached);
  }

  setStageCrop(height, top, displayBounds, showPlaybackInfo = false) {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed()) return;
    const zoom = contents.getZoomFactor();
    // Electron display bounds are in logical screen pixels. Chromium applies the display's backing scale.
    const stageCrop = {
      height: Math.round(height / zoom), top: Math.round(top / zoom),
      displayWidth: displayBounds ? displayBounds.width / zoom : 0,
      displayHeight: displayBounds ? displayBounds.height / zoom : 0,
      showPlaybackInfo,
    };
    const key = JSON.stringify(stageCrop);
    if (this.stageCrop === key) return;
    this.stageCrop = key;
    contents.send('yytv:player-target', { stageCrop });
  }

  excludePlayerView() {
    if (this.attached && this.window && !this.window.isDestroyed()) {
      this.window.contentView.removeChildView(this.attached);
    }
  }

  detach() {
    if (!this.attached) return;
    if (this.window && !this.window.isDestroyed()) this.window.contentView.removeChildView(this.attached);
    if (this.root) this.attached.removeChildView(this.root);
    this.attached = null;
  }

  leave() {
    this.clearSeasonHandoff();
    this.leavePlayerFullscreen();
    const content = this.view?.webContents;
    // Detaching the native view alone leaves the player and its media sessions mounted.
    if (this.window && content && !content.isDestroyed()) content.send('navigate', { page: 'browse' });
    this.detach();
    this.root?.setVisible(true);
    this.window = null;
  }

  enterPlayerFullscreen(windowOnly = false) {
    const window = this.window;
    if (!window || window.isDestroyed() || this.owner?.contentView !== this.root) return { success: false };
    if (this.playerFullscreen) return { success: true };
    const wasFullscreen = window.isFullScreen();
    const resize = () => this.layout();
    const nativeExit = () => this.leavePlayerFullscreen(true);
    this.playerFullscreen = { window, windowOnly, wasFullscreen, resize, nativeExit };
    window.on('resize', resize);
    window.once('leave-full-screen', nativeExit);
    if (!windowOnly) {
      window.on('move', resize);
      window.on('enter-full-screen', resize);
      electron.screen.on('display-metrics-changed', resize);
      electron.screen.on('display-removed', resize);
    }
    if (!windowOnly && !wasFullscreen) window.setFullScreen(true);
    resize();
    this.updatePlayerFullscreen(true, windowOnly);
    this.view.webContents.focus();
    return { success: true };
  }

  leavePlayerFullscreen(nativeExit = false) {
    const state = this.playerFullscreen;
    if (!state) return { success: true };
    this.playerFullscreen = null;
    const { window, windowOnly, wasFullscreen, resize } = state;
    if (!windowOnly) {
      electron.screen.removeListener('display-metrics-changed', resize);
      electron.screen.removeListener('display-removed', resize);
    }
    if (!window.isDestroyed()) {
      window.removeListener('resize', resize);
      window.removeListener('move', resize);
      window.removeListener('enter-full-screen', resize);
      window.removeListener('leave-full-screen', state.nativeExit);
      if (!windowOnly && !nativeExit && !wasFullscreen) window.setFullScreen(false);
    }
    this.layout();
    this.updatePlayerFullscreen(false);
    return { success: true };
  }

  updatePlayerFullscreen(enabled, windowOnly = false) {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed()) return;
    void contents.executeJavaScript(`{
      const classes = document.documentElement.classList;
      classes.toggle('yytv-short-fullscreen', ${enabled});
      classes.toggle('yytv-short-window-fullscreen', ${windowOnly});
    }`).catch(() => {});
  }

  async start() {
    await fs.mkdir(this.data, { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(this.data, 'Temp'), { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(this.data, 'Web'), { recursive: true, mode: 0o700 });
    const module = JSON.parse(await fs.readFile(path.join(this.bundled, 'module.json'), 'utf8'));
    parseVersion(module.version);
    if (module.protocol !== PROTOCOL || module.arch !== 'arm64') throw new Error('红果内置模块不兼容');
    const runtime = path.join(this.bundled, 'runtime');
    this.seasonTitle = require(path.join(runtime, 'src/native/watch-history.js')).seasonTitle;
    const entry = path.join(runtime, 'dist-react/index.html');
    const scope = this.createScope(module.version, entry);
    this.scope = scope;
    const catalogSession = path.join(runtime, 'src/native/yytv-session.cjs');
    const nativeSession = require(catalogSession);
    nativeSession.net = { request: options => electron.net.request({ ...options, session: scope.session }) };
    nativeSession.coreDirectory = (id, options) => this.stopping ? null : this.lvguo.directoryFor(id, options);
    nativeSession.episodeComments = options => this.lvguo.episodeComments(options);
    nativeSession.episodeDanmaku = options => this.lvguo.episodeDanmaku(options);
    nativeSession.isLvguoDenied = isLvguoDenied;
    const { AccountProgress } = require(path.join(runtime, 'src/native/yytv-account-progress.cjs'));
    this.coreAccount = new LvguoAccount(this.lvguo, { AccountProgress, directory: path.join(this.data, 'AccountProgress'),
      onExpired: () => this.accountUpdated({ signedIn: false, sessionExpired: true }) });
    nativeSession.coreAccount = this.coreAccount;
    nativeSession.coreDownload = async (id, quality, options) => {
      const media = await this.lvguo.prepare(id, quality, options.signal ?? AbortSignal.timeout(6500),
        { fresh: options.force === true, prefetch: true });
      if (!media || (quality !== 'auto' && quality !== media.quality && !options.allowLowerQuality)) {
        throw new Error('所选清晰度暂无可用片源');
      }
      return { url: media.url.href, coreMedia: media, codec: media.codec, format: 'mp4', source: 'core' };
    };
    const start = require(path.join(runtime, 'main.js'));
    await start({
      didFinishEpisode, episodeCompletions, progressIndex, seriesCompletion, setManualCompletion,
      followSerial: (series, episode, finished) => {
        const key = String(series.series_id) + ':' + episode;
        if (!finished && this.lastSerialEpisode === key) return;
        this.lastSerialEpisode = key;
        const card = dramaCard(series);
        if (card && !this.stopping) void this.serials.track(card, episode, finished).catch(() => this.log('Short drama tracking failed.'));
      },
      findPlaybackCache,
      corePlayback: (...args) => this.preparePlayerMedia(...args),
      coreOffline: (...args) => this.lvguo.offline(...args),
      coreDownloadStream: (...args) => this.lvguo.downloadStream(...args),
      coreStream: (...args) => this.lvguo.stream(...args),
      isCoreDenied: isLvguoDenied,
      legacyDownloadRoot: path.join(electron.app.getPath('downloads'), '红果短剧'),
      electron: scope.api,
      resources: this.bundled,
      createMainWindow: options => this.createOwner(scope, options),
      setView: (owner, view) => { this.owner = owner; this.root = owner.contentView; this.view = view; },
      load: (contents, file) => { this.loaded = contents.loadFile(file); this.loaded.catch(() => {}); },
      createOnlineCacheCleanup, manageOnlineCache,
      onEvent: (channel, payload) => {
        if (channel === 'watch-history-updated') this.send({ kind: 'progress' });
        if (channel === 'account-updated') this.accountUpdated(payload);
        if (channel === 'navigate' && payload?.page === 'player') {
          const next = this.seasonHandoff?.next;
          if (next?.id !== payload.payload?.seriesId || next?.episode !== payload.payload?.vidIndex) this.clearSeasonHandoff();
          if (this.playerTarget?.id !== payload.payload?.seriesId) this.playerQuality = null;
          if (this.playerTarget?.id !== payload.payload?.seriesId) this.playerSeasonSelection = null;
          this.playerTarget = { id: payload.payload?.seriesId, episode: payload.payload?.vidIndex || 0,
            recommendation: payload.payload?.recommendation === true };
          this.progressTarget = this.playerTarget;
          this.view.webContents.send('yytv:player-target', { ...this.playerTarget, autoplay: this.autoplayEnabled !== false });
          this.send({ kind: 'episode', ...this.playerTarget });
        }
      },
      console: { log: () => {}, warn: () => {}, error: () => {} },
    });
    if (!this.loaded) throw new Error('红果没有创建页面');
    await this.loaded;
    bridgeCheck(scope.handlers);
    await this.view.webContents.insertCSS(PLAYER_CSS);
    await this.view.webContents.executeJavaScript("document.documentElement.classList.add('yytv-embedded-player')");
    await this.view.webContents.executeJavaScript(await fs.readFile(path.join(__dirname, 'hongguo-player-overlay.cjs'), 'utf8'));
  }

  createOwner(scope, options) {
    const owner = scope.track(new electron.BaseWindow({ ...options, show: false }));
    const nativeFocus = owner.focus.bind(owner);
    const nativeSetContentView = owner.setContentView.bind(owner);
    owner.setContentView = view => {
      this.detach();
      this.setStageCrop(0, 0);
      nativeSetContentView(view);
      queueMicrotask(() => this.layout());
    };
    owner.show = () => {
      if (this.window) this.layout();
    };
    owner.focus = () => { if (this.window) this.window.focus(); else if (owner.isVisible()) nativeFocus(); };
    owner.on('closed', () => {
      this.detach();
      this.owner = null;
      this.view = null;
      this.root = null;
    });
    return owner;
  }

  createScope(version, entry) {
    const host = this;
    const app = new EventEmitter();
    const nativeApp = electron.app;
    const ses = electron.session.fromPath(path.resolve(this.data, 'Web'));
    const windows = new Set();
    const shortcuts = new Set();
    const handlers = new Map();
    const routers = new Set();
    let quitComplete;
    const privatePath = name => {
      if (name === 'userData' || name === 'sessionData') return this.data;
      if (name === 'temp') return path.join(this.data, 'Temp');
      if (name === 'downloads') return path.join(nativeApp.getPath('downloads'), 'YYTV');
      return nativeApp.getPath(name);
    };
    Object.assign(app, {
      isPackaged: true, getVersion: () => version, getPath: privatePath,
      commandLine: { hasSwitch: name => name === 'user-data-dir', appendSwitch() {} },
      requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
      getPreferredSystemLanguages: nativeApp.getPreferredSystemLanguages.bind(nativeApp), getLocale: nativeApp.getLocale.bind(nativeApp),
      setAboutPanelOptions() {}, quit: () => quitComplete?.(),
    });
    const track = window => {
      windows.add(window);
      window.once('closed', () => windows.delete(window));
      return window;
    };
    const webContentsOptions = prefs => ({
      ...prefs,
      ...(prefs?.session || prefs?.partition ? {} : { session: ses }),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
    });
    const browserWindow = function (options = {}) {
      const child = track(new electron.BrowserWindow({ ...options, webPreferences: webContentsOptions(options.webPreferences) }));
      app.emit('web-contents-created', null, child.webContents);
      return child;
    };
    const baseWindow = function (options) { return track(new electron.BaseWindow(options)); };
    browserWindow.getAllWindows = baseWindow.getAllWindows = () => Array.from(windows);
    const webView = function (options = {}) {
      const view = new electron.WebContentsView({ ...options, webPreferences: webContentsOptions(options.webPreferences) });
      // Restrict file pages with the preload to the module's own entry.
      view.webContents.on('will-navigate', (event, url) => {
        if (url.split('#', 1)[0] !== pathToFileURL(entry).href) event.preventDefault();
      });
      view.webContents.ipc.handle('yytv:player', (event, name, value) => {
        if (event.senderFrame !== view.webContents.mainFrame) throw new Error('短剧播放器窗口无效');
        return host.playerAction(name, value);
      });
      for (const [channel, handle] of handlers) {
        if (channel.startsWith('yytv-')) continue;
        if (channel === 'check-announcements') {
          view.webContents.ipc.handle(channel, () => ({ success: true, announcement: null }));
          continue;
        }
        if (channel === 'download-single-episode') {
          view.webContents.ipc.handle(channel, () => ({ success: false, error: '请重试本集，或从右侧「下载」手动添加' }));
          continue;
        }
        if (channel === 'save-playback-position') {
          view.webContents.ipc.handle(channel, async (event, seriesId, episode, ...progress) => {
            const target = host.progressTarget;
            // Keep the last route through the final pause. Later samples keep the origin of their watch ID.
            const origin = target?.id === String(seriesId) ? target.recommendation ? 'recommendation' : 'regular' : null;
            const result = await handle(event, seriesId, episode, progress[0], progress[1], origin);
            const key = seriesId + ':' + episode;
            if (result?.success) {
              const changed = key !== host.lastEpisode;
              if (changed) {
                host.lastEpisode = key;
                host.send({ kind: 'episode', id: String(seriesId), episode });
              }
              if (origin && Number(progress[0]) > 0 && !progress[1]?.ended &&
                  (changed || Date.now() - (host.lastPresence || 0) >= 45000)) {
                host.lastPresence = Date.now();
                host.send({ kind: 'playing', id: String(seriesId) });
              }
              if (changed || progress[1]?.ended === true) host.send({ kind: 'progress' });
              if (didFinishEpisode(Number(episode), Number(progress[0]), progress[1])) {
                view.webContents.send('yytv:player-target', { id: String(seriesId), completedEpisode: Number(episode) });
                if (result.atSeasonEnd) {
                  void host.handleEpisodeCompletion(String(seriesId), Number(episode)).catch(() => {});
                }
              } else if (result.atSeasonEnd && origin && target === host.playerTarget) {
                void host.prepareSeasonHandoff(target, Number(episode));
              }
            }
            return result;
          });
        } else if (channel === 'prepare-online-play') {
          view.webContents.ipc.handle(channel, (event, payload) => {
            if (!payload?.prefetch && !payload?.force && host.playerTarget?.id === payload?.seriesId) {
              const quality = payload?.yytvAutoQuality ? '1080p' : payload?.quality;
              if (['1080p', '720p', 'auto'].includes(quality)) host.playerQuality = quality;
            }
            return handle(event, payload);
          });
        } else view.webContents.ipc.handle(channel, handle);
      }
      app.emit('web-contents-created', null, view.webContents);
      return view;
    };
    return {
      app, session: ses, track, windows, shortcuts, routers, handlers,
      drain: () => new Promise(resolve => {
        let prevented = false;
        quitComplete = resolve;
        app.emit('before-quit', { preventDefault: () => { prevented = true; } });
        if (!prevented) resolve();
      }),
      api: {
        app, BrowserWindow: browserWindow, BaseWindow: baseWindow, WebContentsView: webView, View: electron.View,
        dialog: electron.dialog, shell: electron.shell, Notification: electron.Notification, safeStorage: electron.safeStorage,
        screen: electron.screen,
        Menu: { buildFromTemplate: electron.Menu.buildFromTemplate.bind(electron.Menu), setApplicationMenu() {} },
        session: { defaultSession: ses, fromPartition: (partition, options) => electron.session.fromPartition('yytv:' + partition, options) },
        protocol: { registerSchemesAsPrivileged() {}, handle: (scheme, handler) => {
          if (!SCHEMES.includes(scheme)) throw new Error('不支持的红果媒体协议');
          ses.protocol.handle(scheme, handler);
          routers.add(scheme);
        } },
        ipcMain: { handle: (name, handler) => { handlers.set(name, handler); } },
        globalShortcut: {
          register: (key, callback) => {
            const registered = electron.globalShortcut.register(key, callback);
            if (registered) shortcuts.add(key);
            return registered;
          },
          unregister: key => { if (shortcuts.delete(key)) electron.globalShortcut.unregister(key); },
        },
      },
    };
  }

  async dispose() {
    const scope = this.scope;
    if (!scope) return;
    this.leave();
    let timeout;
    await Promise.race([scope.drain(), new Promise(resolve => { timeout = setTimeout(resolve, 11000); })]).finally(() => clearTimeout(timeout));
    scope.app.emit('will-quit');
    for (const key of scope.shortcuts) electron.globalShortcut.unregister(key);
    for (const scheme of scope.routers) scope.session.protocol.unhandle(scheme);
    for (const window of scope.windows) if (!window.isDestroyed()) window.destroy();
    scope.session.flushStorageData();
    await scope.session.cookies.flushStore();
    this.scope = this.loaded = null;
    this.stageCrop = null;
  }

  async stop() {
    this.stopping = true;
    clearInterval(this.pollTimer);
    if (this.starting) await this.starting.catch(() => {});
    const contents = this.view?.webContents;
    if (contents && !contents.isDestroyed()) {
      let timeout;
      await Promise.race([
        contents.executeJavaScript('window.yytvCloseShortPlayback?.() ?? window.yytvShortPlaybackClosing').catch(() => {}),
        new Promise(resolve => { timeout = setTimeout(resolve, 2500); }),
      ]).finally(() => clearTimeout(timeout));
    }
    try {
      await this.serials.close();
      await this.library.close();
      await this.dispose();
    } finally {
      await this.lvguo.stop();
    }
  }
}

module.exports = { Hongguo, ROUTE, registerHongguoSchemes };
