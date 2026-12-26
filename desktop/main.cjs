const { app, clipboard, BrowserWindow, dialog, ipcMain, Menu, net, session, shell, utilityProcess, Notification, powerMonitor } = require('electron');
const fs = require('node:fs/promises');
const { localFetch } = require('./local-fetch.cjs');
const path = require('node:path');
const crypto = require('node:crypto');
const tcp = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { BookshelfService, downloadedChapter } = require('./bookshelf-api.cjs');
let bookshelfApi;
const { LibraryFiles } = require('./library-files.cjs');
let libraryFiles;
const { NativeSaves } = require('./native-saves.cjs');
const { DownloadSegments } = require('./download-segments.cjs');
let downloadSegments;
const { LanServer } = require('./lan-server.cjs');
const { CoverMatcher } = require('./cover-matcher.cjs');
const coverMatcher = new CoverMatcher(app.isPackaged
  ? path.join(path.dirname(process.execPath), 'YYTV Cover Matcher')
  : path.join(__dirname, '../.desktop/YYTV Cover Matcher'));
const { Updater, atomicJSON } = require('./updater.cjs');
const { ProfileLocation, resolveProfileLocation, cancelPendingLocation } = require('./profile-location.cjs');
const { FollowNotifications } = require('./follow-notifications.cjs');
const { FriendsClient, friendsEndpoint } = require('./friends-client.cjs');
let friendsClient;
const friendsOrigin = friendsEndpoint(app.isPackaged, process.env.YYTV_FRIENDS_SERVER);
const { BookLogins } = require('./book-logins.cjs');
const { JAVDB_SIGN_IN_URL, readJavDbCookieFile, readJavDbPrefill, readJavDbAccountPrefill, JavDbLoginWindow } = require('./javdb-login.cjs');
const { recoverLegacySources } = require('./legacy-sources.cjs');

const { HttpCache, consumeHttpCleanup } = require('./http-cache.cjs');
const { ProfileCleanup } = require('./profile-cleanup.cjs');
let httpCache, httpCleanupResult, httpCleaning = false;
let profileCleanup, profileCleanupResult;
const APP_ORIGIN = 'https://libretv.localhost';
const VOD_SERVICE = app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV VOD Service')
  : path.resolve(__dirname, '../.desktop/YYTV VOD Service');
const { COVER_ROUTE, createHongguoCoverRoute } = require('./hongguo-covers.cjs');
const hongguoCover = createHongguoCoverRoute(APP_ORIGIN);
const DEFAULT_VOD_SOURCES = require('./default-sources.cjs');
const saves = new NativeSaves({
  executable: app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV Video Remux') : path.join(__dirname, '../.desktop/YYTV Video Remux'),
  ffmpeg: path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '../.desktop'), 'media-tools/ffmpeg'),
});
let mainWindow;
let backend;
let backendOrigin;
let sessionCookie;
let quitting = false;
let cleanedUp = false;
let logPath;
let lanServer;
let updater;
let followNotifications;
let profileLocation;
let profileRelocating = false;
let followRendererReady = false;
let pendingFollowId = null;
let reservationLoginReady = false;
let reservationLoginReason = null;
let bookLogins;
let javDbLoginWindow;
const { Hongguo, ROUTE: HONGGUO_ROUTE, registerHongguoSchemes } = require('./hongguo.cjs');
registerHongguoSchemes();
let hongguo;
const bookLoginToken = crypto.randomBytes(32).toString('hex');
const javDbWebsite = Symbol('JavDB website');
let rendererPrepare;
const lanLibraryRequests = new Map();
const lanLibraryReads = new Map();
let healthJob;
let healthWritten = false;
const bundlePath = path.resolve(path.dirname(process.execPath), '../..');

function safeReturnPath(value) {
  if (typeof value !== 'string' || value.length > 20000 || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  try { return new URL(value, APP_ORIGIN).origin === APP_ORIGIN ? value : '/'; } catch { return '/'; }
}

async function restoreUpdateSession() {
  const argument = process.argv.find(value => value.startsWith('--yytv-update-job='));
  if (!argument) return '/';
  try {
    const file = await fs.realpath(argument.slice('--yytv-update-job='.length));
    const work = path.dirname(file), nonce = path.basename(work);
    if (!/^[a-f0-9]{48}$/.test(nonce) || path.dirname(work) !== path.join(await fs.realpath(app.getPath('userData')), 'Updates/jobs')) return '/';
    const job = JSON.parse(await fs.readFile(file, 'utf8'));
    const pending = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'Updates/pending.json'), 'utf8'));
    const recovery = process.argv.includes('--yytv-update-recovery');
    if (job.nonce !== nonce || pending.nonce !== nonce || await fs.realpath(pending.jobFile) !== file || await fs.realpath(job.appPath) !== await fs.realpath(bundlePath) || (recovery ? job.fromVersion : job.version) !== app.getVersion()) return '/';
    if (!recovery) healthJob = { ...job, work };
    return safeReturnPath(pending.returnPath);
  } catch { return '/'; }
}

async function prepareForUpdate(nonce) {
  if (!mainWindow || mainWindow.isDestroyed() || !isAppUrl(mainWindow.webContents.getURL())) throw new Error('主窗口尚未就绪，无法安全保存资料');
  const returnPath = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { rendererPrepare = null; reject(new Error('保存观看资料超时，已保留当前版本')); }, 25000);
    rendererPrepare = { nonce, resolve: result => { clearTimeout(timer); rendererPrepare = null; result.ok ? resolve(safeReturnPath(result.returnPath)) : reject(new Error(result.error || '资料未能安全保存')); } };
    mainWindow.webContents.send('libretv:update-prepare', nonce);
  });
  session.defaultSession.flushStorageData(); await session.defaultSession.cookies.flushStore();
  return returnPath;
}

async function acknowledgeUpdateHealth() {
  if (!healthJob || healthWritten || !sessionCookie) return;
  healthWritten = true;
  await new Promise(resolve => setTimeout(resolve, 3000));
  if (quitting || !mainWindow || mainWindow.webContents.isDestroyed() || mainWindow.webContents.isCrashed()) return;
  await atomicJSON(path.join(healthJob.work, 'healthy.json'), { nonce: healthJob.nonce, version: app.getVersion(), pid: process.pid, route: new URL(mainWindow.webContents.getURL()).pathname });
  log(`Update health confirmed: ${app.getVersion()}`);
  const poll = setInterval(() => void updater.readResult(), 1000);
  setTimeout(() => clearInterval(poll), 10000).unref(); poll.unref();
}

// The web origin stays stable; migrate the complete disk profile before opening any session.
app.setName('YYTV');
let profileMigration, profileSetupError;
try {
  profileMigration = process.env.LIBRETV_DESKTOP_DATA_DIR
    ? { directory: path.resolve(process.env.LIBRETV_DESKTOP_DATA_DIR), status: 'override' }
    : resolveProfileLocation(process.env.LIBRETV_DESKTOP_APP_DATA_DIR || app.getPath('appData'), process.env.LIBRETV_DESKTOP_APP_DATA_DIR ? { assertIdle() {} } : undefined);
  app.setPath('userData', profileMigration.directory);
  profileLocation = new ProfileLocation({ appData: process.env.LIBRETV_DESKTOP_APP_DATA_DIR || app.getPath('appData'), directory: profileMigration.directory, enabled: !process.env.LIBRETV_DESKTOP_DATA_DIR });
} catch (error) { profileSetupError = error; }
app.setAppLogsPath(process.env.LIBRETV_DESKTOP_DATA_DIR || process.env.LIBRETV_DESKTOP_APP_DATA_DIR
  ? path.join(app.getPath('userData'), 'Logs')
  : path.join(app.getPath('home'), 'Library/Logs/LibreTV'));

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  if (logPath) fs.appendFile(logPath, line).catch(() => {});
}

function isAppUrl(url) {
  try { return new URL(url).origin === APP_ORIGIN; } catch { return false; }
}

function openExternal(url) {
  try {
    const target = new URL(url);
    if (['https:', 'http:'].includes(target.protocol) && !isAppUrl(url)) {
      shell.openExternal(target.href).catch((error) => log(`Open link failed: ${error.message}`));
    }
  } catch { /* Invalid or non-web links are ignored. */ }
}

function assertTrusted(event) {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || !isAppUrl(event.senderFrame.url)) {
    throw new Error('此操作仅供 YYTV 主窗口使用');
  }
}

function requestLanData(message) {
  const read = message.part !== 'reading-change' && !message.change;
  const localBooks = message.part === 'local-bookshelf';
  const key = localBooks ? JSON.stringify(message) : message.sourceId ? message.part + ':' + message.sourceId : message.part;
  if (read && lanLibraryReads.has(key)) return lanLibraryReads.get(key);
  if (quitting || profileRelocating || !mainWindow || mainWindow.isDestroyed() || !isAppUrl(mainWindow.webContents.getURL()) ||
    lanLibraryRequests.size >= 8) throw new Error('共享资料暂未就绪');
  const nonce = crypto.randomBytes(16).toString('hex');
  let timer;
  const request = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('读取共享资料超时')), localBooks ? 65000 : message.part === 'reading-change' ? 15000 : 5000);
    lanLibraryRequests.set(nonce, library => library ? resolve(library) : reject(new Error('共享资料暂不可读')));
    mainWindow.webContents.send('libretv:lan-data', nonce, message);
  }).finally(() => {
    clearTimeout(timer);
    lanLibraryRequests.delete(nonce);
    if (read) lanLibraryReads.delete(key);
  });
  if (read) lanLibraryReads.set(key, request);
  return request;
}

function openFollowNotification(id) {
  pendingFollowId = id;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus(); app.focus({ steal: true });
  if (followRendererReady && isAppUrl(mainWindow.webContents.getURL())) {
    mainWindow.webContents.send('libretv:follow-open', pendingFollowId); pendingFollowId = null;
  }
}

async function prepareRuntime() {
  const source = path.join(__dirname, '../.desktop/server');
  const idFile = app.isPackaged ? path.join(process.resourcesPath, 'server-build-id') : path.join(source, 'BUILD_ID');
  const id = (await fs.readFile(idFile, 'utf8')).trim();
  if (!/^[\w-]+$/.test(id)) throw new Error('应用资源版本无效，请重新安装');
  const root = path.join(app.getPath('userData'), 'Runtime');
  const runtime = path.join(root, id);
  await fs.mkdir(root, { recursive: true });
  try {
    await fs.access(path.join(runtime, '.ready'));
    await fs.access(path.join(runtime, 'api/routes.mjs'));
  } catch {
    const temporary = `${runtime}.preparing`;
    await fs.rm(temporary, { recursive: true, force: true });
    if (app.isPackaged) {
      await fs.mkdir(temporary, { recursive: true });
      await promisify(execFile)('/usr/bin/tar', ['-xzf', path.join(process.resourcesPath, 'server.tar.gz'), '-C', temporary]);
    } else {
      await fs.cp(source, temporary, { recursive: true });
    }
    await fs.access(path.join(temporary, 'api/routes.mjs'));
    await fs.writeFile(path.join(temporary, '.ready'), 'ready');
    await fs.rm(runtime, { recursive: true, force: true });
    await fs.rename(temporary, runtime);
  }
  // Open only this build's runtime. The updater cleans older builds after startup is confirmed.
  return runtime;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = tcp.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

// Main-process diagnostics only. Never exposed by preload or to LAN web clients.
module.exports = { getUpdater: () => updater, getProfileLocation: () => profileLocation };

function localCredentialsDirectory() {
  return process.env.LIBRETV_DESKTOP_DATA_DIR
    ? path.join(app.getPath('userData'), 'LocalKeys')
    : path.join(process.env.LIBRETV_DESKTOP_APP_DATA_DIR || app.getPath('appData'), 'YYTV-local');
}

async function loadArtworkKey() {
  const file = path.join(localCredentialsDirectory(), 'HgCoverKey.json');
  try {
    const { key } = JSON.parse(await fs.readFile(file, 'utf8'));
    if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) return key;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const key = crypto.randomBytes(32).toString('hex');
  await atomicJSON(file, { key });
  return key;
}

async function startBackend() {
  const runtime = await prepareRuntime();
  const artworkKey = await loadArtworkKey().catch(() => {
    log('Persistent artwork signing key unavailable; using a temporary key.');
    return '';
  });
  if (quitting) return;
  backendOrigin = `http://127.0.0.1:${await freePort()}`;
  const password = crypto.randomBytes(32).toString('hex');
  const coverCacheRoot = process.env.LIBRETV_DESKTOP_DATA_DIR || process.env.LIBRETV_DESKTOP_APP_DATA_DIR ||
    path.join(app.getPath('home'), 'Library', 'Caches', 'YYTV');
  backend = utilityProcess.fork(path.join(__dirname, 'server.cjs'), [], {
    cwd: runtime,
    env: {
      ...process.env,
      NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
      DEFAULT_SOURCES: JSON.stringify(DEFAULT_VOD_SOURCES),
      DEFAULT_LIVE_SOURCES: '[]', DEFAULT_SUBSCRIPTIONS: '[]',
      HOSTNAME: '127.0.0.1', PORT: new URL(backendOrigin).port,
      PASSWORD: password, PROXY_SECRET: crypto.randomBytes(32).toString('hex'), COOKIE_SECURE: 'false',
      LIBRETV_HG_COVER_KEY: artworkKey,
      LIBRETV_SERVER_DIR: runtime, LIBRETV_PARENT_PID: String(process.pid),
      LIBRETV_METADATA_DIR: path.join(app.getPath('userData'), 'Metadata'),
      LIBRETV_IMDB_INDEX_DIR: path.join(coverCacheRoot, 'IMDb'),
      LIBRETV_H_ANIME_COVER_DIR: path.join(coverCacheRoot, 'H-Anime-Covers'),
      LIBRETV_H_MOVIE_COVER_DIR: path.join(coverCacheRoot, 'H-Movie-Covers'),
      LIBRETV_BOOK_OCR_DIR: path.join(runtime, 'book-ocr'),
      LIBRETV_XMLTV_BIN: app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV XMLTV Parser') : path.join(__dirname, '../.desktop/YYTV XMLTV Parser'),
      LIBRETV_MEDIA_TOOLS_BIN: app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV Media Tools') : path.join(__dirname, '../.desktop/YYTV Media Tools'),
      LIBRETV_BOOK_LOGIN_TOKEN: bookLoginToken,
      LIBRETV_VOD_SERVICE_BIN: VOD_SERVICE,
      LIBRETV_SYNC_STORE_BIN: app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV Sync Store') : path.join(__dirname, '../.desktop/YYTV Sync Store'),
      LIBRETV_SYNC_DIR: path.join(app.getPath('userData'), 'Sync'),
    },
    stdio: 'pipe', serviceName: 'YYTV Local Server',
  });
  backend.stdout.on('data', (data) => log(`Server: ${String(data).trimEnd()}`));
  backend.stderr.on('data', (data) => log(`Server: ${String(data).trimEnd()}`));
  let exited = false;
  backend.on('exit', (code) => {
    exited = true;
    backend = undefined;
    log(`Server exited (${code})`);
    if (!quitting && sessionCookie) {
      dialog.showErrorBox('YYTV 本地服务已停止', '请重新打开 YYTV。可在“帮助 → 打开日志目录”查看详情。');
      app.quit();
    }
  });
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && !quitting) {
    if (exited) throw new Error('本地服务启动失败，请查看日志');
    try {
      const response = await localFetch(`${backendOrigin}/api/status`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) break;
    } catch { /* Wait for the owned server to bind. */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (quitting) return;
  const response = await localFetch(`${backendOrigin}/api/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }), signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('无法建立本机会话，请重新打开应用');
  sessionCookie = response.headers.getSetCookie().find((cookie) => cookie.startsWith('ltv_session='))?.split(';')[0];
  if (!sessionCookie) throw new Error('本机会话创建失败');
  log(`Server ready at ${backendOrigin}; automatic session established`);
}

async function websiteLoginBridge(action, source, cookies, signal) {
  const deadline = AbortSignal.timeout(20000);
  const response = await localFetch(backendOrigin + '/api/books/login', {
    method: 'POST',
    signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    headers: { Cookie: sessionCookie, 'Content-Type': 'application/json', 'x-yytv-book-login': bookLoginToken },
    body: JSON.stringify({ action, ...(source === javDbWebsite ? { site: 'javdb' } : { source }), ...(cookies ? { cookies } : {}) }),
  });
  if (!response.ok) throw new Error('网站会话处理失败，请检查来源地址或稍后重试');
  return response.json();
}

function cancellableMediaBody(body, abort) {
  const reader = body.getReader();
  return new ReadableStream({
    async pull(stream) {
      const { done, value } = await reader.read();
      if (done) stream.close();
      else stream.enqueue(value);
    },
    cancel(reason) {
      // Electron cancels the protocol body when the player leaves. Abort the
      // loopback fetch too so an endless stream closes at its upstream.
      abort.abort(reason);
      return reader.cancel(reason).catch(() => {});
    },
  });
}

async function routeRequest(request) {
  if (!isAppUrl(request.url)) return net.fetch(request, { bypassCustomProtocolHandlers: true });
  // No credential is exposed to the renderer or to external domains. Keep a stable
  // HTTPS origin for IndexedDB/Cache Storage even when the backend port changes.
  const url = new URL(request.url);
  // The updater may reopen the retired page from the previous installation.
  if (url.pathname === '/hghub' || url.pathname === '/hghub/') return Response.redirect(APP_ORIGIN + '/');
  if (url.pathname === COVER_ROUTE) return hongguoCover(request, url);
  const headers = new Headers(request.headers);
  for (const name of ['host', 'connection', 'content-length', 'cookie', 'origin', 'x-yytv-book-login']) headers.delete(name);
  headers.set('cookie', sessionCookie);
  if ((url.pathname === '/api/adult-metadata' && (request.method === 'POST' ||
      request.method === 'GET' && ['source', 'inventory'].includes(url.searchParams.get('local')) ||
      request.method === 'DELETE' && url.searchParams.get('local') === 'source')) ||
      (url.pathname === '/api/adult-rankings' && ['GET', 'POST'].includes(request.method))) headers.set('x-yytv-book-login', bookLoginToken);
  headers.set('x-forwarded-proto', 'http');
  const mediaAbort = /^\/api\/(?:proxy|live\/stream)(?:\/|$)/.test(url.pathname) ? new AbortController() : null;
  const response = await localFetch(`${backendOrigin}${url.pathname}${url.search}`, {
    method: request.method, headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
    duplex: 'half', signal: mediaAbort ? AbortSignal.any([request.signal, mediaAbort.signal]) : request.signal, redirect: 'manual',
  });
  const outHeaders = new Headers(response.headers);
  for (const name of ['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie']) outHeaders.delete(name);
  const location = outHeaders.get('location');
  if (location?.startsWith(backendOrigin)) outHeaders.set('location', location.replace(backendOrigin, APP_ORIGIN));
  const body = mediaAbort && response.body ? cancellableMediaBody(response.body, mediaAbort) : response.body;
  return new Response(body, { status: response.status, statusText: response.statusText, headers: outHeaders });
}

function configureSession() {
  const ses = session.defaultSession;
  ses.protocol.handle('https', routeRequest);
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(isAppUrl(details.requestingUrl) &&
      ['fullscreen', 'clipboard-sanitized-write'].includes(permission));
  });
  ses.setPermissionCheckHandler((_contents, permission, origin) => {
    return isAppUrl(origin) && ['fullscreen', 'clipboard-sanitized-write'].includes(permission);
  });
  ses.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) });
  });
  ipcMain.handle('libretv:paste-source-input', event => {
    assertTrusted(event);
    if (!mainWindow?.isFocused() || !clipboard.readText().trim()) return false;
    event.sender.paste();
    return true;
  });
  const assertHongguoTab = event => {
    assertTrusted(event);
    if (quitting || profileRelocating || new URL(event.senderFrame.url).pathname !== HONGGUO_ROUTE) {
      throw new Error('请从短剧分页操作');
    }
  };
  const hongguoBounds = value => {
    const bounds = { x: value?.x, y: value?.y, width: value?.width, height: value?.height, clipTop: value?.clipTop ?? 0 };
    if (Object.values(bounds).some(size => !Number.isInteger(size) || Math.abs(size) > 32768)) throw new Error('短剧分页尺寸无效');
    return { ...bounds, overlay: value.overlay === true, showPlaybackInfo: value.showPlaybackInfo === true };
  };
  ipcMain.handle('libretv:friends', (event, action, input) => {
    assertTrusted(event);
    if (quitting || profileRelocating) throw new Error('好友服务暂不可用');
    const local = friendsOrigin && ['127.0.0.1', '[::1]'].includes(new URL(friendsOrigin).hostname);
    const endpoint = local || !friendsOrigin ? 'Friends'
      : `Friends-${crypto.createHash('sha256').update(friendsOrigin).digest('hex').slice(0, 20)}`;
    friendsClient ??= new FriendsClient({
      origin: friendsOrigin,
      directory: path.join(localCredentialsDirectory(), endpoint),
      legacyFile: local ? path.join(app.getPath('userData'), 'Friends', 'session.json') : undefined,
      fetch: (...args) => net.fetch(...args),
    });
    return friendsClient.call(action, input);
  });
  ipcMain.handle('libretv:hongguo-open', async (event, bounds) => {
    assertHongguoTab(event);
    await hongguo.open(mainWindow, hongguoBounds(bounds));
  });
  ipcMain.handle('libretv:hongguo-bounds', (event, bounds) => {
    assertTrusted(event);
    if (quitting || profileRelocating || new URL(event.senderFrame.url).pathname !== HONGGUO_ROUTE) return;
    hongguo.updateBounds(hongguoBounds(bounds));
  });
  ipcMain.handle('libretv:hongguo-bridge', (event, action, input) => {
    assertHongguoTab(event);
    return hongguo.bridge(action, input);
  });
  ipcMain.handle('libretv:short-drama-login', (event, input) => {
    assertTrusted(event);
    if (quitting || profileRelocating || (!reservationLoginReason &&
        new URL(event.senderFrame.url).pathname !== HONGGUO_ROUTE && input?.action !== 'cancel')) {
      throw new Error('红果登录暂不可用');
    }
    return hongguo.reservationLogin(input);
  });
  ipcMain.handle('libretv:short-drama-login-prompt', (event, dismissed) => {
    assertTrusted(event);
    reservationLoginReady = true;
    if (dismissed === true) reservationLoginReason = null;
    hongguo.setReservationLoginVisible(!!reservationLoginReason);
    return reservationLoginReason;
  });
  ipcMain.handle('libretv:home-short-hot', event => {
    assertTrusted(event);
    if (quitting || profileRelocating || new URL(event.senderFrame.url).pathname !== '/') throw new Error('首页短剧暂不可用');
    return hongguo.homeHot();
  });
  ipcMain.handle('libretv:short-drama-history', (event, refresh) => {
    assertTrusted(event);
    if (quitting || profileRelocating) throw new Error('短剧观看记录暂不可用');
    return hongguo.watchingHistory(refresh === true);
  });
  ipcMain.handle('libretv:short-drama-watched', event => {
    assertTrusted(event);
    if (quitting || profileRelocating) throw new Error('短剧观看状态暂不可用');
    return hongguo.localWatched();
  });
  ipcMain.handle('libretv:short-drama-achievement-details', (event, seriesIds) => {
    assertTrusted(event);
    if (quitting || profileRelocating) throw new Error('短剧资料暂不可用');
    return hongguo.achievementDetails.read(seriesIds);
  });
  ipcMain.handle('libretv:short-drama-cache', (event, kind) => {
    assertTrusted(event);
    if (quitting || profileRelocating || (kind !== undefined && !['online', 'compat'].includes(kind))) {
      throw new Error('短剧缓存操作暂不可用');
    }
    return hongguo.cache(kind);
  });
  ipcMain.handle('libretv:short-drama-downloads', (event, action, taskId) => {
    assertTrusted(event);
    if (quitting || profileRelocating || (action !== undefined && !['stop', 'retry', 'reveal', 'merge', 'reveal-merged'].includes(action))) {
      throw new Error('短剧下载操作暂不可用');
    }
    return hongguo.downloads(action, taskId);
  });
  ipcMain.handle('libretv:short-drama-download-activity', event => {
    assertTrusted(event);
    return quitting || profileRelocating ? 0 : hongguo.downloadActivity();
  });
  ipcMain.handle('libretv:short-drama-download-prefs', async (event, input) => {
    assertTrusted(event);
    if (quitting || profileRelocating) throw new Error('短剧下载设置暂不可用');
    if (input === undefined) return hongguo.downloadPrefs();
    if (input?.action === 'choose-directory') {
      const current = await hongguo.downloadPrefs();
      if (quitting || profileRelocating) throw new Error('短剧下载设置暂不可用');
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择短剧下载目录', defaultPath: current.root,
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      if (quitting || profileRelocating) throw new Error('短剧下载设置暂不可用');
      return hongguo.downloadPrefs({ root: result.filePaths[0] });
    }
    if (input?.action === 'save-name-format' && typeof input.format === 'string' && !/[\x00-\x1f]/.test(input.format)) {
      return hongguo.downloadPrefs({ name_format: input.format });
    }
    throw new Error('无效的短剧下载设置');
  });
  ipcMain.handle('libretv:legacy-sources', (event, keys) => {
    assertTrusted(event);
    if (profileRelocating || quitting) throw new Error('正在保存资料，请稍后重试');
    return recoverLegacySources({ appPath: bundlePath, userData: app.getPath('userData'), currentVersion: app.getVersion(), job: healthJob }, keys);
  });
  for (const [channel, operation] of [['update-status', 'snapshot'], ['update-check', 'check'], ['update-install', 'install'], ['update-cancel', 'cancel'], ['update-dismiss', 'dismiss']]) {
    ipcMain.handle(`libretv:${channel}`, event => { assertTrusted(event); if (profileRelocating) throw new Error('正在移动资料，请稍后重试'); return updater[operation](); });
  }
  ipcMain.handle('libretv:update-prepared', (event, result) => {
    assertTrusted(event);
    if (!result || typeof result.ok !== 'boolean' || typeof result.error !== 'undefined' && (typeof result.error !== 'string' || result.error.length > 512) || result.nonce !== rendererPrepare?.nonce) throw new Error('无效的更新保存请求');
    rendererPrepare.resolve(result);
  });
  ipcMain.handle('libretv:update-renderer-ready', async (event, options) => {
    assertTrusted(event);
    if (profileRelocating || quitting) return;
    updater.cleanupReady = options?.legacySourcesReady === true;
    await acknowledgeUpdateHealth();
    await updater.readResult();
  });
  ipcMain.handle('libretv:follow-notify', (event, updates) => { assertTrusted(event); return followNotifications.notify(updates); });
  ipcMain.handle('libretv:short-drama-serials', async (event, action, key) => {
    assertTrusted(event);
    if (quitting || profileRelocating) return [];
    if (action === 'check') await hongguo.serials.poll(true);
    else if (action === 'follow' || action === 'remove' || action === 'seen') {
      if (typeof key !== 'string' || !/^[1-9]\d{0,29}$/.test(key)) throw new Error('无效的短剧编号');
      if (action === 'follow') await hongguo.serials.follow(key);
      else await hongguo.serials.update(key, action === 'remove');
    } else if (action !== undefined) throw new Error('无效的连载操作');
    return hongguo.serials.snapshot();
  });
  ipcMain.handle('libretv:cancel-short-drama-reservation', async (event, itemId, generation) => {
    assertTrusted(event);
    if (quitting || profileRelocating || hongguo.stopping) throw new Error('短剧预约暂不可用');
    await hongguo.library.cancelReservation(itemId, generation);
    hongguo.refreshPlayerSeasons();
    return true;
  });
  ipcMain.handle('libretv:remove-short-drama-account-favorite', async (event, seriesId, generation) => {
    assertTrusted(event);
    if (quitting || profileRelocating || hongguo.stopping) throw new Error('红果账号收藏暂不可用');
    await hongguo.library.removeFavorite(seriesId, generation);
  });
  ipcMain.handle('libretv:short-drama-account-favorites', event => {
    assertTrusted(event);
    if (quitting || profileRelocating || hongguo.stopping) throw new Error('红果账号收藏暂不可用');
    return hongguo.library.data('favorites', true);
  });
  ipcMain.handle('libretv:short-drama-follows', (event, force, seenId) => {
    assertTrusted(event);
    if (quitting || profileRelocating) return { signedIn: false };
    if (seenId !== undefined && (typeof seenId !== 'string' || !/^[1-9]\d{0,29}$/.test(seenId))) throw new Error('无效的短剧预约编号');
    return hongguo.followingReservations({ force: force === true, seenId });
  });
  ipcMain.handle('libretv:follow-ready', event => {
    assertTrusted(event); followRendererReady = true;
    const id = pendingFollowId; pendingFollowId = null; return id;
  });
  ipcMain.handle('libretv:cover-matcher', (event, payload, taskId) => {
    assertTrusted(event);
    if (quitting) throw new Error('YYTV 正在退出');
    return coverMatcher.request(payload, taskId);
  });
  ipcMain.handle('libretv:cover-task', (event, action, id) => {
    assertTrusted(event);
    if (quitting) throw new Error('YYTV 正在退出');
    if (action === 'begin') {
      const { sender } = event;
      return coverMatcher.beginTask(taskId => {
        if (!sender.isDestroyed()) sender.send('libretv:cover-task-timeout', taskId);
      });
    }
    if (action === 'progress') return coverMatcher.progressTask(id);
    if (action === 'end') return coverMatcher.endTask(id);
    throw new Error('无效的封面匹配操作');
  });
  ipcMain.handle('libretv:profile-status', event => { assertTrusted(event); return profileLocation.status(); });
  ipcMain.handle('libretv:profile-choose', async event => {
    assertTrusted(event);
    if (profileRelocating || quitting || !profileLocation.enabled) throw new Error('当前无法更改资料保存位置');
    const result = await dialog.showOpenDialog(mainWindow, { title: '选择资料保存位置（空文件夹）', defaultPath: app.getPath('documents'), properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'] });
    return result.canceled || !result.filePaths[0] ? null : profileLocation.select(result.filePaths[0]);
  });
  ipcMain.handle('libretv:profile-move', async (event, token) => {
    assertTrusted(event);
    if (healthJob && await updater.readResult()) healthJob = null;
    profileLocation.validate(token);
    if (profileRelocating || quitting || healthJob || updater.installing) throw new Error('正在保存或安装更新，请完成后再移动资料');
    profileRelocating = true;
    try {
      await Promise.all([bookLogins?.cancel(), javDbLoginWindow?.cancel()]);
      const returnPath = await prepareForUpdate(crypto.randomBytes(24).toString('hex'));
      await updater.stop();
      profileLocation.schedule(token, returnPath);
      app.relaunch(); app.quit();
      return { restarting: true };
    } catch (error) { profileRelocating = false; updater.start(); throw error; }
  });
  ipcMain.handle('libretv:profile-cleanup-status', event => { assertTrusted(event); return profileCleanup?.status() ?? null; });
  ipcMain.handle('libretv:profile-cleanup-scan', event => {
    assertTrusted(event);
    if (!profileCleanup || profileRelocating || quitting) throw new Error('配置目录暂不可扫描');
    return profileCleanup.scan();
  });
  ipcMain.handle('libretv:profile-cleanup-run', async (event, groups) => {
    assertTrusted(event);
    if (healthJob && await updater.readResult()) healthJob = null;
    if (!profileCleanup || profileRelocating || httpCleaning || quitting || healthJob || updater.installing) {
      throw new Error('正在保存或更新，请稍后清理');
    }
    profileRelocating = true;
    try {
      const returnPath = await prepareForUpdate(crypto.randomBytes(24).toString('hex'));
      const nonce = await profileCleanup.schedule(groups, returnPath);
      const args = process.argv.slice(1).filter(arg => !arg.startsWith('--yytv-update-') && !arg.startsWith('--yytv-profile-cleanup='));
      app.relaunch({ args: [...args, `--yytv-profile-cleanup=${nonce}`] });
      app.quit();
      return { restarting: true };
    } finally { if (!quitting) profileRelocating = false; }
  });
  for (const [channel, operation] of [['book-login-open', 'open'], ['book-login-status', 'status'], ['book-login-clear', 'clear'], ['book-login-cancel', 'cancel']]) {
    ipcMain.handle(`libretv:${channel}`, (event, source) => { assertTrusted(event); if (profileRelocating || quitting || !bookLogins) throw new Error('网站登录暂不可用'); return bookLogins[operation](source); });
  }
  ipcMain.handle('libretv:javdb-login', async (event, action) => {
    assertTrusted(event);
    if (profileRelocating || quitting || !javDbLoginWindow) throw new Error('网站登录暂不可用');
    if (action === 'open') return javDbLoginWindow.open();
    if (action === 'cancel') return javDbLoginWindow.cancel();
    if (action === 'browser') return shell.openExternal(JAVDB_SIGN_IN_URL).then(() => ({ hasSession: false }));
    if (action === 'import') {
      const selection = await dialog.showOpenDialog(mainWindow, {
        title: '选择 JavDB 会话', properties: ['openFile'], filters: [{ name: 'JSON 文件', extensions: ['json'] }],
      });
      if (selection.canceled || !selection.filePaths.length) return { cancelled: true, hasSession: false };
      if (profileRelocating || quitting) return { cancelled: true, hasSession: false };
      try {
        const cookies = await readJavDbCookieFile(selection.filePaths[0]);
        await javDbLoginWindow.cancel();
        const result = await websiteLoginBridge('replace', javDbWebsite, cookies);
        return { hasSession: result.hasSession === true, ...(Number.isFinite(result.expiresAt) ? { expiresAt: result.expiresAt } : {}) };
      } catch {
        return { hasSession: false, error: '无法导入 JavDB 会话，请核对文件或稍后重试。' };
      }
    }
    if (!['status', 'clear'].includes(action)) throw new Error('网站登录操作无效');
    if (action === 'clear') await javDbLoginWindow.cancel();
    return websiteLoginBridge(action, javDbWebsite);
  });
  ipcMain.handle('libretv:http-cache-status', event => { assertTrusted(event); return httpCache.status(); });
  ipcMain.handle('libretv:http-cache-clear', async (event, days) => {
    assertTrusted(event);
    if (!['all', 7, 30].includes(days)) throw new Error('无效的清理范围');
    if (healthJob && await updater.readResult()) healthJob = null;
    if (httpCleaning || profileRelocating || quitting || healthJob || ['downloading', 'verifying', 'preparing', 'installing'].includes(updater.snapshot().phase)) throw new Error('正在保存或更新，请稍后清理');
    httpCleaning = true;
    if (days !== 'all') profileRelocating = true;
    try {
      if (days === 'all') return await httpCache.clearAll();
      const returnPath = await prepareForUpdate(crypto.randomBytes(24).toString('hex'));
      await httpCache.schedule(days, returnPath);
      app.relaunch({ args: process.argv.slice(1).filter(arg => !arg.startsWith('--yytv-update-')) }); app.quit();
      return { restarting: true };
    } finally { httpCleaning = false; if (!quitting) profileRelocating = false; }
  });
  ipcMain.handle('libretv:library-save-open', async (event, filename) => {
    assertTrusted(event);
    if (!libraryFiles) throw new Error('下载管理记录暂不可用，请保留资料并重启后重试');
    if (quitting || profileRelocating || typeof filename !== 'string' || filename.length > 240 || !/\.(txt|cbz)$/i.test(filename)) throw new Error('无效的下载文件名');
    const extension = filename.toLowerCase().endsWith('.cbz') ? 'cbz' : 'txt';
    const result = await dialog.showSaveDialog(mainWindow, { title: extension === 'cbz' ? '下载漫画' : '下载书籍', defaultPath: path.join(app.getPath('downloads'), path.basename(filename)), filters: [{ name: extension === 'cbz' ? '漫画 CBZ' : '书籍 TXT', extensions: [extension] }], properties: ['createDirectory', 'showOverwriteConfirmation'] });
    return result.canceled || !result.filePath || quitting || profileRelocating ? null : libraryFiles.open(result.filePath);
  });
  for (const [channel, operation] of [['write', 'write'], ['comic-page', 'writeComicPage'], ['close', 'close'], ['abort', 'abort'], ['forget', 'forget']]) {
    ipcMain.handle(`libretv:library-save-${channel}`, (event, ...args) => { assertTrusted(event); if (!libraryFiles) throw new Error('下载管理暂不可用'); return libraryFiles[operation](...args); });
  }
  ipcMain.handle('libretv:mcp-settings', async (event, enabled) => {
    assertTrusted(event);
    if (!bookshelfApi || quitting) throw new Error('书架服务暂不可用');
    const command = app.isPackaged ? path.join(path.dirname(process.execPath), 'yytv-mcp')
      : path.resolve(__dirname, '../.desktop/yytv-mcp');
    const installed = await fs.access(command, fs.constants.X_OK).then(() => true, () => false);
    if (enabled !== undefined) await bookshelfApi.setEnabled(enabled);
    else await bookshelfApi.pending;
    return { ...bookshelfApi.status(), command: installed ? command : null };
  });
  ipcMain.handle('libretv:library-download-chapter', (event, options) => {
    assertTrusted(event);
    return downloadedChapter(libraryFiles, options).catch(() => undefined);
  });
  ipcMain.handle('libretv:library-save-reveal', async (event, id) => { assertTrusted(event); if (!libraryFiles) throw new Error('下载管理暂不可用'); shell.showItemInFolder(await libraryFiles.destination(id)); });
  ipcMain.handle('libretv:save-open', async (event, filename) => {
    assertTrusted(event);
    if (quitting || profileRelocating || typeof filename !== 'string' || filename.length > 512) throw new Error('无效的文件名');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '保存视频', defaultPath: path.join(app.getPath('downloads'), path.basename(filename)),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    return result.canceled || !result.filePath || quitting || profileRelocating ? null : saves.open(result.filePath);
  });
  for (const [channel, operation] of [['save-mp4-start', 'startMp4'], ['save-write', 'write'], ['save-close', 'close'], ['save-abort', 'abort']]) {
    ipcMain.handle(`libretv:${channel}`, (event, ...args) => {
      assertTrusted(event);
      return saves[operation](...args);
    });
  }
  ipcMain.handle('libretv:download-segment', (event, ...args) => {
    assertTrusted(event);
    if (quitting || profileRelocating || !downloadSegments) throw Error('下载缓存暂不可用');
    return downloadSegments.request(...args);
  });
  ipcMain.handle('libretv:download-segments-clear', (event, task) => {
    assertTrusted(event);
    return downloadSegments?.clear(task);
  });
  for (const [channel, operation] of [['server-status', 'status'], ['server-start', 'start'], ['server-save', 'save'], ['server-stop', 'stop']]) {
    ipcMain.handle(`libretv:${channel}`, (event, options) => {
      assertTrusted(event);
      if (!lanServer) throw new Error('服务器控制尚未就绪');
      return lanServer[operation](options);
    });
  }
  ipcMain.handle('libretv:lan-data-reply', (event, nonce, library) => {
    assertTrusted(event);
    lanLibraryRequests.get(nonce)?.(library);
  });
}

function createWindow() {
  const catalogWindowButtons = { x: 17, y: 25 };
  const contentWindowButtons = { x: 17, y: 19 };
  mainWindow = new BrowserWindow({
    width: 1280, height: 840, minWidth: 800, minHeight: 600,
    titleBarStyle: 'hiddenInset', trafficLightPosition: catalogWindowButtons,
    title: 'YYTV', backgroundColor: '#0b101a', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      additionalArguments: friendsOrigin ? ['--yytv-friends-enabled'] : [] },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) { event.preventDefault(); openExternal(url); }
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      followRendererReady = false;
      reservationLoginReady = false;
      coverMatcher.reset();
      void libraryFiles?.abortAll().catch(() => {});
    }
    if (isMainFrame && !isInPlace) Promise.all([saves.abortAll(), downloadSegments?.closeAll()]).catch((error) => log(`Download cleanup failed: ${error.message}`));
  });
  const updateWindowButtons = url => {
    if (!isAppUrl(url)) return;
    const pathname = new URL(url).pathname;
    const position = pathname === '/watch' || pathname === '/library/read' ? contentWindowButtons : catalogWindowButtons;
    mainWindow.setWindowButtonPosition(position);
  };
  mainWindow.webContents.on('did-navigate', (_event, url) => updateWindowButtons(url));
  mainWindow.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    updateWindowButtons(url);
    if (!isAppUrl(url) || new URL(url).pathname !== HONGGUO_ROUTE) hongguo.leave();
  });
  mainWindow.webContents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) hongguo.leave();
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    coverMatcher.reset();
    hongguo.leave();
    log(`Renderer exited: ${details.reason}`);
  });
  mainWindow.on('closed', () => {
    hongguo.leave();
    mainWindow = null;
    if (hongguo.view && !quitting) app.quit();
  });
  return mainWindow;
}

function configureMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'YYTV', submenu: [{ role: 'about', label: '关于 YYTV' }, { label: '检查更新…', click: () => { mainWindow?.show(); mainWindow?.webContents.send('libretv:update-open'); void updater.check(); } }, { type: 'separator' }, { role: 'services', label: '服务' }, { type: 'separator' }, { role: 'hide', label: '隐藏 YYTV' }, { role: 'hideOthers', label: '隐藏其他应用' }, { role: 'unhide', label: '显示全部' }, { type: 'separator' }, { role: 'quit', label: '退出 YYTV' }] },
    { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '拷贝' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
    { label: '显示', submenu: [{ label: '首页', accelerator: 'CmdOrCtrl+Shift+H', click: () => mainWindow?.loadURL(APP_ORIGIN) }, { role: 'reload', label: '重新载入' }, { type: 'separator' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'togglefullscreen', label: '切换全屏' }] },
    { label: '窗口', submenu: [{ role: 'minimize', label: '最小化' }, { role: 'close', label: '关闭窗口' }] },
    { label: '帮助', submenu: [
      { label: '打开日志目录', click: () => shell.openPath(app.getPath('logs')) },
      { label: '打开数据目录', click: () => shell.openPath(app.getPath('userData')) },
      { label: '版本、源码与许可证', click: () => openExternal('https://github.com/yyxp1989/YYTV-Releases') },
    ] },
  ]));
}

if (profileSetupError) {
  app.whenReady().then(async () => {
    const result = await dialog.showMessageBox({ type: 'error', title: 'YYTV 资料移动未完成', message: profileSetupError.message, detail: '资料已保留，不会启动空资料库。若原目录完整，可取消本次移动并重新打开。', buttons: ['退出', '取消移动并使用原位置'], defaultId: 0, cancelId: 0 });
    if (result.response === 1) {
      try {
        if (!cancelPendingLocation(process.env.LIBRETV_DESKTOP_APP_DATA_DIR || app.getPath('appData'))) throw new Error('资料已切换到新位置或原目录不可用，请保留迁移现场并处理后重试');
        app.relaunch();
      } catch (error) { await dialog.showMessageBox({ type: 'error', title: '无法取消资料移动', message: error.message, buttons: ['退出'] }); }
    }
  }).finally(() => app.exit(1));
} else if (!app.requestSingleInstanceLock()) app.quit();
else {
  try {
    const idFile = app.isPackaged ? path.join(process.resourcesPath, 'server-build-id') : path.resolve(__dirname, '../.desktop/server/BUILD_ID');
    const appDataOverride = process.env.LIBRETV_DESKTOP_APP_DATA_DIR;
    const isolatedProfile = !!(process.env.LIBRETV_DESKTOP_DATA_DIR || appDataOverride);
    profileCleanup = new ProfileCleanup(app.getPath('userData'), bundlePath, idFile, {
      appData: appDataOverride || (isolatedProfile ? undefined : app.getPath('appData')),
      library: isolatedProfile ? undefined : path.join(app.getPath('home'), 'Library'),
    });
    const prefix = '--yytv-profile-cleanup=';
    const argument = process.argv.find(arg => arg.startsWith(prefix));
    if (argument && !process.argv.some(arg => arg.startsWith('--yytv-update-'))) profileCleanupResult = profileCleanup.consume(argument.slice(prefix.length));
  } catch { /* The app can still start if the cleanup record or disk is unavailable. */ }
  try { httpCleanupResult = consumeHttpCleanup(app.getPath('userData')); } catch { /* Failed cleanup leaves user data intact. */ }
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (cleanedUp) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    const stopBookshelf = bookshelfApi?.close();
    coverMatcher.reset();
    const stopUpdate = updater?.stop();
    const stopBackend = () => new Promise(resolve => {
      if (!backend) { resolve(); return; }
      const processToStop = backend;
      const timer = setTimeout(() => { processToStop.kill(); resolve(); }, 10000); timer.unref();
      processToStop.once('exit', () => { clearTimeout(timer); resolve(); });
      processToStop.postMessage('shutdown');
    });
    Promise.all([stopBookshelf, bookLogins?.cancel(), javDbLoginWindow?.cancel(), lanServer?.stop(), saves.abortAll(), downloadSegments?.closeAll(), libraryFiles?.abortAll(), stopUpdate, followNotifications?.flush(), hongguo?.stop()])
      .catch((error) => log(`Cleanup failed: ${error.message}`))
      .then(async () => { session.defaultSession.flushStorageData(); await session.defaultSession.cookies.flushStore(); })
      .catch(() => log('Session flush deferred to normal browser shutdown.'))
      .then(stopBackend)
      .finally(() => { cleanedUp = true; app.quit(); });
  });
  app.whenReady().then(async () => {
    const startedAt = Date.now();
    await fs.mkdir(app.getPath('logs'), { recursive: true });
    logPath = path.join(app.getPath('logs'), 'desktop.log');
    try { if ((await fs.stat(logPath)).size > 2 * 1024 * 1024) await fs.rename(logPath, `${logPath}.previous`); } catch { /* First launch. */ }
    log(`Starting YYTV ${app.getVersion()} (${process.arch}); packaged=${app.isPackaged}`);
    if (profileMigration.status === 'migrated') log('User profile migrated to YYTV; verified backup and legacy compatibility path retained.');
    const cacheRoot = process.env.LIBRETV_DESKTOP_DATA_DIR ? undefined : path.join(app.getPath('home'), 'Library', 'Caches', 'YYTV', 'Updates');
    updater = new Updater({
      version: app.getVersion(), appPath: bundlePath, userData: app.getPath('userData'), cacheRoot,
      helperPath: app.isPackaged ? path.join(process.resourcesPath, 'YYTV Update Helper') : path.resolve(__dirname, '../.desktop/YYTV Update Helper'),
      packaged: app.isPackaged,
      notify: value => { if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('libretv:update-state', value); },
      prepare: prepareForUpdate, quit: () => app.quit(), log,
      cleanupProfile: () => profileCleanup?.removeUpdateResiduals() ?? { skipped: 1 },
    });
    await updater.initialize();
    if (quitting) return;
    updater.start(startedAt);
    httpCache = new HttpCache(app.getPath('userData'), session.defaultSession);
    const comicWriter = app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV CBZ Writer') : path.join(__dirname, '../.desktop/YYTV CBZ Writer');
    libraryFiles = new LibraryFiles(app.getPath('userData'), comicWriter);
    const cacheProfile = crypto.createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 24);
    const downloadCache = process.env.LIBRETV_DESKTOP_DATA_DIR || path.join(app.getPath('home'), 'Library', 'Caches', 'YYTV');
    downloadSegments = new DownloadSegments(path.join(downloadCache, 'DownloadSegments', cacheProfile),
      app.isPackaged ? path.join(path.dirname(process.execPath), 'YYTV Media Tools') : path.join(__dirname, '../.desktop/YYTV Media Tools'),
      saves, process.env.LIBRETV_NATIVE_DOWNLOAD === '0' ? undefined : VOD_SERVICE, () => ({ origin: backendOrigin, cookie: sessionCookie }));
    try { await libraryFiles.initialize(); } catch { libraryFiles = null; log('Library download records unavailable; existing files retained.'); }
    if (quitting) return;
    followNotifications = new FollowNotifications({ userData: app.getPath('userData'), NotificationClass: Notification, onOpen: openFollowNotification, log });
    powerMonitor.on('resume', () => {
      if (quitting) return;
      void updater.checkIfDue().catch(() => {});
      void hongguo?.pollReservations();
      if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('libretv:follow-wake');
    });
    app.setAboutPanelOptions({
      applicationName: 'YYTV',
      applicationVersion: app.getVersion(),
      copyright: 'LibreTV contributors · AGPL-3.0-or-later',
      credits: '二次开发作者：YY\n原项目：LibreSpark / LibreTV',
    });
    hongguo = new Hongguo({
      resources: app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../.desktop'),
      directory: path.join(app.getPath('userData'), 'Hongguo'),
      log,
      onDetachedProgress: state => {
        if (!quitting && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('libretv:hongguo-event', state);
      },
      onSeriesFinished: friendsOrigin ? (work, at) => {
        void friendsClient?.call('finished-auto', { work, at, requestId: crypto.randomBytes(16).toString('hex') }).catch(() => {});
      } : null,
      onReservationLogin: reason => {
        if (quitting) return;
        reservationLoginReason = reservationLoginReason === 'expired' ? reservationLoginReason : reason;
        if (reservationLoginReady && mainWindow && !mainWindow.isDestroyed()) {
          hongguo.setReservationLoginVisible(true);
          mainWindow.webContents.send('libretv:short-drama-login-required', reservationLoginReason);
        }
      },
      onFollowChange: reset => {
        if (!quitting && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('libretv:short-drama-follow-change', reset === 'serial' ? 'serial' : reset === true);
      },
      onReserved: row => {
        if (!quitting && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('libretv:short-drama-reserved', row.title);
      },
      onSerialUpdate: row => {
        if (quitting) return;
        void followNotifications.notify([{ id: `short-drama:serial:${row.id}`, title: row.title,
          availability: { state: 'episodes', latestEpisode: row.total, completed: row.status === 'completed' } }]).catch(() => {});
      },
      onReservationOnline: (rows, accountId) => {
        if (quitting) return;
        const updates = rows.map(row => ({ id: `short-drama:${row.seriesId}`, title: row.title, availability: { state: 'online' } }));
        void followNotifications.notify(updates, accountId).catch(() => {});
      },
    });
    void hongguo.initialize();
    configureMenu();
    configureSession();
    createWindow();
    await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>YYTV</title><body style="margin:0;background:#0b101a;color:#eee;font:16px -apple-system;display:grid;place-content:center;height:100vh;text-align:center"><h1>YYTV</h1><p>正在启动…</p><p style="color:#8693a5;font-size:13px">首次启动需要准备本地资源</p></body></html>')).catch(() => log('Startup screen interrupted; continuing to local server.'));
    if (quitting) return;
    await startBackend();
    bookLogins = new BookLogins({ BrowserWindow, session, parent: () => mainWindow, bridge: websiteLoginBridge });
    const nativeLoginBundle = app.isPackaged
      ? path.join(bundlePath, 'Contents', 'Helpers', 'YYTV JavDB Login.app')
      : path.resolve(__dirname, '../.desktop/YYTV JavDB Login.app');
    javDbLoginWindow = new JavDbLoginWindow({
      executable: path.join(nativeLoginBundle, 'Contents', 'MacOS', 'YYTV JavDB Login'),
      read: signal => websiteLoginBridge('read', javDbWebsite, undefined, signal),
      readPrefill: async () => {
        if (process.env.LIBRETV_DESKTOP_DATA_DIR) return undefined;
        // 优先用 H 设置里保存的多账号（第一个），再回退旧的单账号预填文件。
        const account = await readJavDbAccountPrefill(path.join(app.getPath('userData'), 'Metadata', 'javdb-accounts.json'));
        return account ?? readJavDbPrefill(path.join(app.getPath('appData'), 'YYTV-local', 'JavDbLogin.json'));
      },
      save: (cookies, signal) => websiteLoginBridge('replace', javDbWebsite, cookies, signal),
    });
    lanServer = new LanServer({ configPath: path.join(app.getPath('userData'), 'Server', 'lan.json'),
      executable: VOD_SERVICE, backend: () => ({ origin: backendOrigin, cookie: sessionCookie }), sharedData: requestLanData, log });
    if (!quitting) await lanServer.initialize();
    if (!quitting) {
      bookshelfApi = new BookshelfService({ configPath: path.join(app.getPath('userData'), 'Server', 'mcp.json'),
        read: requestLanData, log });
      await bookshelfApi.initialize();
    }
    const cleanupResult = profileCleanupResult || httpCleanupResult;
    if (!quitting) await mainWindow.loadURL(APP_ORIGIN + (profileMigration.status === 'relocated' ? safeReturnPath(profileMigration.returnPath) : cleanupResult ? safeReturnPath(cleanupResult.returnPath) : await restoreUpdateSession()));
  }).catch(async (error) => {
    log(`Startup failed: ${error.stack}`);
    await dialog.showMessageBox({ type: 'error', title: 'YYTV 启动失败', message: error.message, detail: `日志：${logPath || app.getPath('logs')}`, buttons: ['退出'] });
    app.quit();
  });
}
