const { contextBridge, ipcRenderer } = require('electron');

if (location.origin === 'https://libretv.localhost') {
  contextBridge.exposeInMainWorld('libreTVDesktop', Object.freeze({
    platform: 'macos-arm64',
    mcpSettings: (enabled) => ipcRenderer.invoke('libretv:mcp-settings', enabled),
    coverMatcher: (payload, taskId) => ipcRenderer.invoke('libretv:cover-matcher', payload, taskId),
    beginCoverTask: () => ipcRenderer.invoke('libretv:cover-task', 'begin'),
    progressCoverTask: id => ipcRenderer.invoke('libretv:cover-task', 'progress', id),
    endCoverTask: id => ipcRenderer.invoke('libretv:cover-task', 'end', id),
    onCoverTaskTimeout: callback => {
      const handler = (_event, id) => callback(id);
      ipcRenderer.on('libretv:cover-task-timeout', handler);
      return () => ipcRenderer.removeListener('libretv:cover-task-timeout', handler);
    },
    pasteSourceInput: () => ipcRenderer.invoke('libretv:paste-source-input'),
    ...(process.argv.includes('--yytv-friends-enabled') && {
      friends: (action, input) => ipcRenderer.invoke('libretv:friends', action, input),
    }),
    hongguoOpen: bounds => ipcRenderer.invoke('libretv:hongguo-open', bounds),
    hongguoBounds: bounds => ipcRenderer.invoke('libretv:hongguo-bounds', bounds),
    hongguoBridge: (action, input) => ipcRenderer.invoke('libretv:hongguo-bridge', action, input),
    shortDramaLogin: input => ipcRenderer.invoke('libretv:short-drama-login', input),
    shortDramaLoginPrompt: dismissed => ipcRenderer.invoke('libretv:short-drama-login-prompt', dismissed),
    onShortDramaLoginRequired: callback => {
      const handler = (_event, reason) => callback(reason);
      ipcRenderer.on('libretv:short-drama-login-required', handler);
      return () => ipcRenderer.removeListener('libretv:short-drama-login-required', handler);
    },
    homeShortHot: () => ipcRenderer.invoke('libretv:home-short-hot'),
    shortDramaHistory: refresh => ipcRenderer.invoke('libretv:short-drama-history', refresh === true),
    shortDramaWatched: () => ipcRenderer.invoke('libretv:short-drama-watched'),
    shortDramaAchievementDetails: seriesIds => ipcRenderer.invoke('libretv:short-drama-achievement-details', seriesIds),
    shortDramaCache: kind => ipcRenderer.invoke('libretv:short-drama-cache', kind),
    shortDramaDownloads: (action, taskId) => ipcRenderer.invoke('libretv:short-drama-downloads', action, taskId),
    shortDramaDownloadActivity: () => ipcRenderer.invoke('libretv:short-drama-download-activity'),
    shortDramaDownloadPrefs: input => ipcRenderer.invoke('libretv:short-drama-download-prefs', input),
    onHongguoEvent: callback => {
      const handler = (_event, state) => callback(state);
      ipcRenderer.on('libretv:hongguo-event', handler);
      return () => ipcRenderer.removeListener('libretv:hongguo-event', handler);
    },
    httpCacheStatus: () => ipcRenderer.invoke('libretv:http-cache-status'),
    httpCacheClear: days => ipcRenderer.invoke('libretv:http-cache-clear', days),
    profileCleanupStatus: () => ipcRenderer.invoke('libretv:profile-cleanup-status'),
    profileCleanupScan: () => ipcRenderer.invoke('libretv:profile-cleanup-scan'),
    profileCleanupRun: groups => ipcRenderer.invoke('libretv:profile-cleanup-run', groups),
    legacySources: (keys) => ipcRenderer.invoke('libretv:legacy-sources', keys),
    bookLoginOpen: (source) => ipcRenderer.invoke('libretv:book-login-open', source),
    bookLoginStatus: (source) => ipcRenderer.invoke('libretv:book-login-status', source),
    bookLoginClear: (source) => ipcRenderer.invoke('libretv:book-login-clear', source),
    bookLoginCancel: (id) => ipcRenderer.invoke('libretv:book-login-cancel', id),
    javDbLogin: action => ipcRenderer.invoke('libretv:javdb-login', action),
    profileStatus: () => ipcRenderer.invoke('libretv:profile-status'),
    profileChoose: () => ipcRenderer.invoke('libretv:profile-choose'),
    profileMove: (token) => ipcRenderer.invoke('libretv:profile-move', token),
    followNotify: (updates) => ipcRenderer.invoke('libretv:follow-notify', updates),
    shortDramaSerials: (action, key) => ipcRenderer.invoke('libretv:short-drama-serials', action, key),
    cancelShortDramaReservation: (itemId, generation) => ipcRenderer.invoke('libretv:cancel-short-drama-reservation', itemId, generation),
    removeShortDramaAccountFavorite: (seriesId, generation) => ipcRenderer.invoke('libretv:remove-short-drama-account-favorite', seriesId, generation),
    shortDramaAccountFavorites: () => ipcRenderer.invoke('libretv:short-drama-account-favorites'),
    shortDramaFollows: (force, seenId) => ipcRenderer.invoke('libretv:short-drama-follows', force, seenId),
    onShortDramaFollowChange: (callback) => {
      const handler = (_event, reset) => callback(reset === true, reset === 'serial');
      ipcRenderer.on('libretv:short-drama-follow-change', handler);
      return () => ipcRenderer.removeListener('libretv:short-drama-follow-change', handler);
    },
    onShortDramaReserved: (callback) => {
      const handler = (_event, title) => callback(title);
      ipcRenderer.on('libretv:short-drama-reserved', handler);
      return () => ipcRenderer.removeListener('libretv:short-drama-reserved', handler);
    },
    followReady: () => ipcRenderer.invoke('libretv:follow-ready'),
    onFollowOpen: (callback) => { const handler = (_event, id) => callback(id); ipcRenderer.on('libretv:follow-open', handler); return () => ipcRenderer.removeListener('libretv:follow-open', handler); },
    onFollowWake: (callback) => { const handler = () => callback(); ipcRenderer.on('libretv:follow-wake', handler); return () => ipcRenderer.removeListener('libretv:follow-wake', handler); },
    updateStatus: () => ipcRenderer.invoke('libretv:update-status'),
    updateCheck: () => ipcRenderer.invoke('libretv:update-check'),
    updateInstall: () => ipcRenderer.invoke('libretv:update-install'),
    updateCancel: () => ipcRenderer.invoke('libretv:update-cancel'),
    updateDismiss: () => ipcRenderer.invoke('libretv:update-dismiss'),
    updatePrepared: (result) => ipcRenderer.invoke('libretv:update-prepared', result),
    updateRendererReady: (options) => ipcRenderer.invoke('libretv:update-renderer-ready', options),
    onUpdateStatus: (callback) => { const handler = (_event, value) => callback(value); ipcRenderer.on('libretv:update-state', handler); return () => ipcRenderer.removeListener('libretv:update-state', handler); },
    onUpdateOpen: (callback) => { const handler = () => callback(); ipcRenderer.on('libretv:update-open', handler); return () => ipcRenderer.removeListener('libretv:update-open', handler); },
    onUpdatePrepare: (callback) => { const handler = (_event, nonce) => { void callback(nonce); }; ipcRenderer.on('libretv:update-prepare', handler); return () => ipcRenderer.removeListener('libretv:update-prepare', handler); },
    serverStatus: () => ipcRenderer.invoke('libretv:server-status'),
    serverStart: (options) => ipcRenderer.invoke('libretv:server-start', options),
    serverSave: (options) => ipcRenderer.invoke('libretv:server-save', options),
    serverStop: () => ipcRenderer.invoke('libretv:server-stop'),
    onLanDataRequest: callback => {
      const handler = (_event, nonce, request) => { void callback(nonce, request); };
      ipcRenderer.on('libretv:lan-data', handler);
      return () => ipcRenderer.removeListener('libretv:lan-data', handler);
    },
    lanDataReply: (nonce, library) => ipcRenderer.invoke('libretv:lan-data-reply', nonce, library),
    libraryDownloadChapter: options => ipcRenderer.invoke('libretv:library-download-chapter', options),
    librarySaveOpen: filename => ipcRenderer.invoke('libretv:library-save-open', filename),
    librarySaveWrite: (id, data) => ipcRenderer.invoke('libretv:library-save-write', id, data),
    librarySaveComicPage: (id, name, size, data) => ipcRenderer.invoke('libretv:library-save-comic-page', id, name, size, data),
    librarySaveClose: id => ipcRenderer.invoke('libretv:library-save-close', id),
    librarySaveAbort: id => ipcRenderer.invoke('libretv:library-save-abort', id),
    librarySaveReveal: id => ipcRenderer.invoke('libretv:library-save-reveal', id),
    librarySaveForget: id => ipcRenderer.invoke('libretv:library-save-forget', id),
    saveOpen: (filename) => ipcRenderer.invoke('libretv:save-open', filename),
    saveMp4Start: id => ipcRenderer.invoke('libretv:save-mp4-start', id),
    downloadSegment: (id, action, name, chunk) => ipcRenderer.invoke('libretv:download-segment', id, action, name, chunk),
    clearDownloadSegments: task => ipcRenderer.invoke('libretv:download-segments-clear', task),
    saveWrite: (id, data) => ipcRenderer.invoke('libretv:save-write', id, data),
    saveClose: (id) => ipcRenderer.invoke('libretv:save-close', id),
    saveAbort: (id) => ipcRenderer.invoke('libretv:save-abort', id),
  }));
}
