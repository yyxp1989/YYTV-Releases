// Bundle operations must use the real filesystem: Electron's ASAR-aware fs
// treats app.asar as a virtual directory during recursive removal.
const disk = (() => { try { return require('original-fs'); } catch { return require('node:fs'); } })();
const fs = disk.promises;
const { createReadStream } = disk;
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { UpdateError, REPOSITORY, APP_ID, MANIFEST_NAME, compareVersions, visibleUpdateNotes, verifyManifest, inspectZip, releaseUrl } = require('./update-manifest.cjs');
const trust = require('./update-trust.json');
const { pruneUpdateHistory } = require('./update-retention.cjs');
const run = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const allowedHosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

const proxyHint = '请运行 Clash 国际代理后再次尝试。';
const connectionTimeout = `连接更新服务器超时。${proxyHint}`;
const connectionFailure = `暂时无法连接更新服务器。${proxyHint}`;
class UpdateConnectionError extends UpdateError {}
const cachedArchiveName = /^update-\d+\.\d+\.\d+-[a-f0-9]{64}\.zip$/;

function requestError(error, signal) {
  const reason = signal?.aborted ? signal.reason : error;
  if (reason instanceof UpdateError || (signal?.aborted && reason?.name === 'AbortError')) return reason;
  const code = reason?.cause?.code || reason?.code || '';
  const timedOut = reason?.name === 'TimeoutError' || /(?:TIMEOUT|ETIMEDOUT)$/.test(code);
  return new UpdateConnectionError(timedOut ? connectionTimeout : connectionFailure, { cause: error });
}

async function* responseChunks(response, signal) {
  if (!response.body) throw new UpdateError('更新服务器没有返回内容，请稍后重试。');
  try {
    yield* response.body;
  } catch (error) {
    throw requestError(error, signal);
  }
}

function updateMessage(error, fallback) {
  if (error instanceof UpdateError) return error.message;
  if (error?.code === 'ENOSPC') return '磁盘空间不足，请清理空间后重试。';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return '无法写入更新文件，请检查应用及资料目录的权限。';
  return fallback;
}

async function githubFetch(url, options = {}, fetchImpl = fetch) {
  for (let redirects = 0; redirects < 8; redirects++) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !allowedHosts.has(parsed.hostname)) throw new UpdateError('更新下载被重定向到不可信地址');
    let response;
    try {
      response = await fetchImpl(url, { ...options, redirect: 'manual', headers: { 'User-Agent': 'YYTV-Updater', ...options.headers } });
    } catch (error) {
      throw requestError(error, options.signal);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const target = response.headers.get('location'); await response.body?.cancel();
      if (!target) throw new UpdateError('更新下载地址无效'); url = new URL(target, url).href; continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 408 || response.status === 504) throw new UpdateConnectionError(connectionTimeout);
      const rateLimited = response.status === 429 || (response.status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')));
      if (rateLimited) throw new UpdateError('GitHub 暂时限制请求，请稍后重试。');
      if (response.status === 403 || response.status === 407 || response.status >= 500) throw new UpdateConnectionError(connectionFailure);
      throw new UpdateError('更新服务器暂时无法提供所需文件，请稍后重试。');
    }
    return response;
  }
  throw new UpdateError('更新下载重定向过多');
}
async function smallJSON(url, fetchImpl = fetch) {
  const signal = AbortSignal.timeout(20000);
  const response = await githubFetch(url, { signal }, fetchImpl);
  let length = 0; const chunks = [];
  for await (const chunk of responseChunks(response, signal)) { length += chunk.length; if (length > 256 * 1024) throw new UpdateError('更新信息过大'); chunks.push(chunk); }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    throw new UpdateError('更新服务器返回的版本信息无效，请稍后重试。', { cause: error });
  }
}
async function hashFile(file) {
  const hash = crypto.createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex');
}
async function validateBundle(appPath, version) {
  for (const [key, expected] of [['CFBundleIdentifier', APP_ID], ['CFBundleShortVersionString', version], ['CFBundleVersion', version], ['CFBundleExecutable', 'YYTV']]) {
    const { stdout } = await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path.join(appPath, 'Contents/Info.plist')]);
    if (stdout.trim() !== expected) throw new UpdateError('更新包的应用身份或版本不正确');
  }
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { timeout: 60000 });
  const { stdout } = await run('/usr/bin/lipo', ['-archs', path.join(appPath, 'Contents/MacOS/YYTV')]);
  if (stdout.trim() !== 'arm64') throw new UpdateError('更新包不是 Apple Silicon 专用版本');
}
async function prepareUpdateBundle({ zip, prepared, appPath, version, signal, validate = validateBundle }) {
  // userData may live in iCloud Drive. File Provider can attach FinderInfo to
  // extracted bundles there, making otherwise valid code signatures fail.
  // Keep only the job/ZIP in userData; extract in a private local directory.
  const temporaryRoot = await fs.realpath(os.tmpdir());
  const staging = await fs.mkdtemp(path.join(temporaryRoot, 'yytv-update-'));
  try {
    await fs.chmod(staging, 0o700); signal?.throwIfAborted();
    await run('/usr/bin/ditto', ['-x', '-k', zip, staging], { timeout: 120000 });
    const incoming = path.join(staging, 'YYTV.app');
    await validate(incoming, version); signal?.throwIfAborted();
    await run('/usr/bin/ditto', [incoming, prepared], { timeout: 120000 });
    // Preserve macOS trust metadata; do not strip attributes or re-sign code.
    let quarantine;
    try { quarantine = (await run('/usr/bin/xattr', ['-p', 'com.apple.quarantine', appPath])).stdout.trim(); }
    catch (error) { if (!error.stderr?.includes('No such xattr')) throw error; }
    if (quarantine) await run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantine, prepared]);
    await validate(prepared, version); signal?.throwIfAborted();
  } finally {
    await fs.rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
async function atomicJSON(file, value, maxBytes = Infinity) {
  const json = JSON.stringify(value);
  if (maxBytes !== Infinity && Buffer.byteLength(json) > maxBytes) throw Error('资料超出容量限制');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, json, { mode: 0o600 });
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

const UPDATE_STARTUP_DELAY_MS = 1_500;
const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000;
class Updater {
  constructor({ version, appPath, userData, cacheRoot, helperPath, packaged = true, notify = () => {}, prepare, quit, log = () => {}, fetchImpl = fetch, validate = validateBundle, trustConfig = trust, cleanupProfile }) {
    Object.assign(this, { version, appPath, userData, cacheRoot, helperPath, packaged, notify, prepare, quit, log, fetchImpl, validate, trustConfig, cleanupProfile });
    this.root = path.join(userData, 'Updates'); this.state = { currentVersion: version, phase: 'idle', prompt: false, downloaded: 0, total: 0 };
  }
  snapshot() { return { ...this.state }; }
  publish(patch) { this.state = { ...this.state, ...patch }; this.notify(this.snapshot()); return this.snapshot(); }
  async initialize() {
    await fs.mkdir(this.userData, { recursive: true, mode: 0o700 });
    this.userData = await fs.realpath(this.userData); this.root = path.join(this.userData, 'Updates');
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    try { this.preferences = JSON.parse(await fs.readFile(path.join(this.root, 'preferences.json'), 'utf8')); } catch { this.preferences = {}; }
    await this.readResult();
  }
  start(startedAt = Date.now()) {
    clearTimeout(this.startTimer); clearInterval(this.timer);
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      if (!this.state.checkedAt) void this.check().catch(() => {});
    }, Math.max(0, UPDATE_STARTUP_DELAY_MS - (Date.now() - startedAt)));
    this.timer = setInterval(() => void this.check().catch(() => {}), UPDATE_CHECK_INTERVAL_MS);
    this.startTimer.unref(); this.timer.unref();
  }
  checkIfDue() {
    if (this.startTimer && !this.state.checkedAt) return Promise.resolve(this.snapshot());
    const elapsed = Date.now() - this.state.checkedAt;
    return !this.state.checkedAt || elapsed < 0 || elapsed >= UPDATE_CHECK_INTERVAL_MS ? this.check() : Promise.resolve(this.snapshot());
  }
  stop() { clearTimeout(this.startTimer); clearInterval(this.timer); if (this.state.phase !== 'installing') { this.controller?.abort(); return Promise.allSettled([this.installing, this.retentionTask]); } }
  async readResult() {
    try {
      const result = JSON.parse(await fs.readFile(path.join(this.root, 'result.json'), 'utf8'));
      const matchesInstall = Number.isFinite(result.at) && await fs.realpath(result.appPath) === await fs.realpath(this.appPath);
      const applies = matchesInstall && Date.now() - result.at < 7 * 86400000;
      const updated = matchesInstall && result.status === 'updated' && result.version === this.version;
      const resultKey = JSON.stringify([result.at, result.status, result.version, result.fromVersion, result.message, result.errorCode]);
      if (applies && this.resultKey !== resultKey) {
        this.resultKey = resultKey;
        this.resultAt = result.at;
        if (updated) this.publish({ phase: 'updated', message: `已更新至 YYTV ${this.version}，资料已保留`, backup: undefined, prompt: this.preferences.seenResultAt !== result.at });
        else if (result.status !== 'updated' && result.fromVersion === this.version) {
          const message = result.status === 'rolled-back' ? '新版未能完成安装，已恢复旧版。请重新检查更新后再试。'
            : String(result.message).includes('；恢复未完成：') ? '更新未完成，旧版也未能恢复。请重新安装 YYTV。'
            : result.errorCode === 'icloud-profile-unavailable' ? 'iCloud 资料未能下载。请在 Finder 下载 YYTV 资料目录后重试。'
            : '上次更新未完成。请重新检查更新后再试。';
          this.publish({ phase: 'error', message, backup: result.backup, prompt: this.preferences.seenResultAt !== result.at });
        }
      }
      if (updated && /^[a-f0-9]{64}$/.test(result.archiveSHA256 ?? '')) {
        const cache = this.localUpdateCache();
        if (await fs.realpath(cache).catch(() => '') === cache) {
          await fs.unlink(path.join(cache, `update-${this.version}-${result.archiveSHA256}.zip`)).catch(() => {});
        }
      }
      if (updated && this.cleanupReady && !this.installing) {
        if (!this.retentionTask && this.retentionAttemptAt !== result.at) {
          this.retentionAttemptAt = result.at;
          this.retentionTask = this.cleanupSuccessfulUpdate(result).finally(() => { this.retentionTask = null; });
        }
        await this.retentionTask;
      }
      return updated;
    } catch { /* No prior installation. */ }
  }
  async cleanupSuccessfulUpdate(result) {
    const file = path.join(this.root, 'retention.json');
    try {
      let receipt;
      try { receipt = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* First attempt. */ }
      if (receipt?.completed === true && receipt.version === this.version && receipt.resultAt === result.at) return;
      const report = await pruneUpdateHistory({ appPath: this.appPath, userData: this.userData, version: this.version, result, validateBundle: this.validate });
      if (!report.currentCleaned) { this.log('Post-update cleanup deferred.'); return; }
      const profile = await this.cleanupProfile?.();
      const removed = report.removed.length + (profile?.removed ?? 0);
      const skipped = report.skipped.length + (profile?.skipped ?? 0);
      if (!skipped) await atomicJSON(file, { completed: true, version: this.version, resultAt: result.at, at: Date.now() });
      this.log(`Post-update cleanup: ${removed} removed, ${skipped} skipped.`);
    } catch { this.log('Post-update cleanup deferred.'); }
  }
  async dismiss() {
    this.preferences = { seenResultAt: this.resultAt };
    await atomicJSON(path.join(this.root, 'preferences.json'), this.preferences); return this.publish({ prompt: false });
  }
  async check() {
    if (this.checking) return this.checking;
    if (this.installing) return this.snapshot();
    this.checking = (async () => {
      this.publish({ phase: 'checking', message: undefined, checkConnectionError: undefined });
      try {
        const release = await smallJSON(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, this.fetchImpl);
        if (release.draft || release.prerelease || typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) throw new UpdateError('发行版本信息无效');
        const version = release.tag_name.slice(1);
        if (compareVersions(version, this.version) <= 0) { this.available = undefined; return this.publish({ phase: 'current', version: undefined, noteGroups: undefined, prompt: false, checkedAt: Date.now() }); }
        if (!release.assets?.some(a => a.name === MANIFEST_NAME && a.state === 'uploaded')) throw new UpdateError('新版更新清单尚未就绪，请稍后重试');
        const envelope = await smallJSON(releaseUrl(version, MANIFEST_NAME), this.fetchImpl);
        const data = verifyManifest(envelope, this.trustConfig, version, this.version);
        this.available = { data, envelope };
        return this.publish({ phase: 'available', version, noteGroups: visibleUpdateNotes(data.notes, version, this.version, data.noteDates), total: data.size, downloaded: 0, prompt: true, checkedAt: Date.now(), releaseUrl: `https://github.com/${REPOSITORY}/releases/tag/v${version}` });
      } catch (error) {
        const message = updateMessage(error, '暂时无法检查更新，请稍后重试。');
        return this.publish({ phase: 'error', message, checkConnectionError: error instanceof UpdateConnectionError ? message : undefined,
          prompt: false, checkedAt: Date.now() });
      }
    })().finally(() => { this.checking = null; });
    return this.checking;
  }
  async install() {
    if (this.checking) await this.checking;
    if (this.retentionTask) await this.retentionTask;
    if (this.installing) return this.installing;
    if (!this.available) throw new UpdateError('请先检查并确认可用更新');
    if (!this.packaged || process.platform !== 'darwin' || process.arch !== 'arm64') throw new UpdateError('自动安装仅支持已打包的 Apple Silicon Mac App');
    this.installing = this.performInstall().finally(() => { this.installing = null; }); return this.installing;
  }
  cancel() { if (['downloading', 'verifying'].includes(this.state.phase)) this.controller?.abort(); return this.snapshot(); }
  localUpdateCache() {
    const root = this.cacheRoot || path.join(this.userData, 'Updates', 'Downloads');
    const scope = crypto.createHash('sha256').update(JSON.stringify([this.appPath, this.userData])).digest('hex');
    return path.join(root, scope);
  }
  async cachedArchive(data, signal) {
    const directory = this.localUpdateCache();
    const name = `update-${data.version}-${data.sha256}.zip`;
    if (!cachedArchiveName.test(name)) throw new UpdateError('更新包缓存标识无效');
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(directory)).isDirectory() || await fs.realpath(directory) !== directory) throw new UpdateError('更新缓存目录不可用');
    for (const entry of await fs.readdir(directory)) {
      const stalePart = entry.endsWith('.part') && cachedArchiveName.test(entry.slice(0, -5));
      if (stalePart || (entry !== name && cachedArchiveName.test(entry))) await fs.unlink(path.join(directory, entry)).catch(() => {});
    }
    const file = path.join(directory, name);
    try {
      const stat = await fs.lstat(file);
      if (stat.isFile() && stat.size === data.size && await hashFile(file) === data.sha256) {
        signal.throwIfAborted();
        return { file, reusable: true };
      }
      await fs.unlink(file);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    signal.throwIfAborted();
    return { file, reusable: false };
  }
  async preflight() {
    const actual = await fs.realpath(this.appPath);
    if (actual !== this.appPath || (await fs.lstat(this.appPath)).isSymbolicLink() || actual.includes('/AppTranslocation/') || actual.startsWith('/Volumes/')) throw new UpdateError('请先将 YYTV 拖入 Applications 后重新打开，再进行更新');
    await fs.access(path.dirname(actual), fs.constants.W_OK);
    const dataSpace = await fs.statfs(this.userData), appSpace = await fs.statfs(path.dirname(actual)), temporarySpace = await fs.statfs(os.tmpdir());
    const required = this.available.data.size * 5 + 100 * 1024 * 1024;
    if ([dataSpace, appSpace, temporarySpace].some(space => space.bavail * space.bsize < required)) throw new UpdateError('磁盘空间不足，请为更新包预留空间');
  }
  async performInstall() {
    const nonce = crypto.randomBytes(24).toString('hex'), work = path.join(this.root, 'jobs', nonce);
    const prepared = path.join(path.dirname(this.appPath), `.YYTV-update-${nonce}.app`);
    let helper, helperReady = false, committed = false, pending, part;
    this.controller = new AbortController(); const signal = this.controller.signal;
    const { data, envelope } = this.available;
    try {
      this.publish({ phase: 'verifying', message: '正在检查安装位置和可用空间', checkConnectionError: undefined, prompt: false });
      await this.preflight(); signal.throwIfAborted(); await fs.mkdir(work, { recursive: true, mode: 0o700 });
      const { file: zip, reusable } = await this.cachedArchive(data, signal);
      if (!reusable) {
        part = `${zip}.part`;
        this.publish({ phase: 'downloading', downloaded: 0, total: data.size, message: undefined });
        const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)]);
        const headerTimer = setTimeout(() => this.controller?.abort(new UpdateConnectionError(connectionTimeout)), 30000);
        let response;
        try { response = await githubFetch(data.url, { signal: downloadSignal }, this.fetchImpl); }
        finally { clearTimeout(headerTimer); }
        const length = response.headers.get('content-length'); if (length && Number(length) !== data.size) { await response.body?.cancel(); throw new UpdateError('下载文件大小与签名清单不符'); }
        const file = await fs.open(part, 'wx', 0o600), hash = crypto.createHash('sha256'); let received = 0, lastNotify = 0;
        const stalled = setInterval(() => { if (Date.now() - lastChunk > 45000) this.controller.abort(new UpdateConnectionError(connectionTimeout)); }, 5000);
        let lastChunk = Date.now();
        try {
          for await (const chunk of responseChunks(response, downloadSignal)) {
            downloadSignal.throwIfAborted(); lastChunk = Date.now(); received += chunk.length;
            if (received > data.size) throw new UpdateError('下载文件超过签名清单大小');
            hash.update(chunk); await file.writeFile(chunk);
            if (Date.now() - lastNotify > 120) { lastNotify = Date.now(); this.publish({ downloaded: received }); }
          }
          await file.sync();
        } finally { clearInterval(stalled); await file.close(); }
        if (downloadSignal.aborted) throw requestError(downloadSignal.reason, downloadSignal);
        if (received !== data.size || hash.digest('hex') !== data.sha256) throw new UpdateError('安装包完整性校验失败，请重新下载');
        await fs.rename(part, zip);
      }
      this.publish({ phase: 'verifying', downloaded: data.size, total: data.size, message: reusable ? '正在验证已下载的更新包' : '正在验证应用签名与版本' });
      await inspectZip(zip); signal.throwIfAborted();
      try {
        await prepareUpdateBundle({ zip, prepared, appPath: this.appPath, version: data.version, signal, validate: this.validate });
      } catch (error) {
        if (signal.aborted || error instanceof UpdateError || error.code === 'ENOSPC') throw error;
        throw new UpdateError('无法解压或验证更新包。请重新下载后再试。', { cause: error });
      }
      await fs.writeFile(path.join(work, 'manifest.json'), JSON.stringify(envelope), { mode: 0o600 });
      const job = { schemaVersion: 1, appPath: this.appPath, userData: this.userData, nonce, parentPid: process.pid, version: data.version, fromVersion: this.version, archive: zip, isolatedProfile: Boolean(process.env.LIBRETV_DESKTOP_DATA_DIR) };
      const jobFile = path.join(work, 'job.json'); await atomicJSON(jobFile, job);
      await fs.copyFile(this.helperPath, path.join(work, 'YYTV Update Helper')); await fs.chmod(path.join(work, 'YYTV Update Helper'), 0o700);
      const env = Object.fromEntries(['HOME', 'TMPDIR', 'USER', 'LOGNAME', 'PATH', 'LANG', '__CF_USER_TEXT_ENCODING'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
      helper = spawn(path.join(work, 'YYTV Update Helper'), [jobFile], { detached: true, stdio: 'ignore', env });
      let spawnError; helper.on('error', error => { spawnError = error; }); helper.unref();
      for (let i = 0; i < 150; i++) { if (spawnError) throw spawnError; try { const ready = JSON.parse(await fs.readFile(path.join(work, 'helper-ready.json'), 'utf8')); if (ready.nonce === nonce) { helperReady = true; break; } } catch { /* Wait for helper preflight. */ } await sleep(100); }
      if (!helperReady) throw new UpdateError('安装助手未能启动，已保留当前版本');
      signal.throwIfAborted();
      this.publish({ phase: 'preparing', message: '正在保存进度、配置与同步队列' });
      const returnPath = await this.prepare(nonce).catch(error => {
        throw new UpdateError('观看资料未能安全保存，请关闭并重新打开 YYTV 后再试。', { cause: error });
      });
      signal.throwIfAborted();
      pending = { jobFile, nonce, version: data.version, fromVersion: this.version, returnPath };
      await atomicJSON(path.join(this.root, 'pending.json'), pending);
      this.publish({ phase: 'installing', message: '即将重启，配置、关注和观看记录将保留' });
      committed = true; this.quit(); return this.snapshot();
    } catch (error) {
      if (helper) { await fs.writeFile(path.join(work, 'cancel'), '').catch(() => {}); await sleep(helperReady ? 500 : 1500); }
      const cancelled = signal.aborted && signal.reason?.name === 'AbortError';
      this.log(`Update stopped: ${error?.cause?.message || error.message}`);
      const reason = signal.aborted ? signal.reason : error;
      const fallback = reason?.name === 'TimeoutError' ? connectionTimeout : '更新未完成，请稍后重试。';
      return this.publish({ phase: cancelled ? 'available' : 'error', message: cancelled ? '已取消下载' : updateMessage(reason, fallback), downloaded: 0, prompt: false });
    } finally {
      if (part) await fs.unlink(part).catch(() => {});
      if (!committed) { await fs.rm(prepared, { recursive: true, force: true }).catch(() => {}); await fs.rm(work, { recursive: true, force: true }).catch(() => {}); if (pending) await fs.rm(path.join(this.root, 'pending.json'), { force: true }); }
      this.controller = null;
    }
  }
}

module.exports = { Updater, UPDATE_CHECK_INTERVAL_MS, githubFetch, smallJSON, hashFile, validateBundle, prepareUpdateBundle, atomicJSON };
