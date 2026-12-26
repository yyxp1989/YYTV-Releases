// Delete physical bundles, never Electron's virtual app.asar directory entries.
const fs = (() => { try { return require('original-fs').promises; } catch { return require('node:fs/promises'); } })();
const path = require('node:path');
const crypto = require('node:crypto');
const { compareVersions } = require('./update-manifest.cjs');

const NONCE = /^[a-f0-9]{48}$/;
const snapshotItems = new Set(['Local Storage', 'IndexedDB', 'Sync', 'Server', 'Metadata', 'Preferences', 'WebStorage', 'Session Storage', 'Network', 'Cookies']);
async function ordinaryDirectory(directory) {
  try { const stat = await fs.lstat(directory); return stat.isDirectory() && !stat.isSymbolicLink() && await fs.realpath(directory) === directory; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function json(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw new Error('更新清理记录无效');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
async function samePath(value, expected) {
  try { return typeof value === 'string' && await fs.realpath(value) === expected; } catch { return false; }
}
const backupName = job => `before-update-${job.fromVersion}-to-${job.version}-${job.nonce.slice(0, 8)}`;
const previousName = job => `.YYTV-previous-${job.fromVersion}-${job.nonce.slice(0, 8)}.app`;

/** Prune only completed, identifiable upgrades for this exact installation/profile. */
async function pruneUpdateHistory({ appPath, userData, version, result, validateBundle, remove = (target) => fs.rm(target, { recursive: true, force: true }) }) {
  const report = { removed: [], skipped: [], currentCleaned: false };
  if (result?.status !== 'updated' || result.version !== version || compareVersions(result.version, result.fromVersion) <= 0) return report;
  appPath = await fs.realpath(appPath); userData = await fs.realpath(userData);
  const parent = path.dirname(appPath), updates = path.join(userData, 'Updates'), jobs = path.join(updates, 'jobs'), backups = path.join(userData, 'Backups');
  if (!(await ordinaryDirectory(updates)) || !(await ordinaryDirectory(jobs)) || !(await samePath(result.appPath, appPath))) return report;
  const pending = await json(path.join(updates, 'pending.json'));
  if (!NONCE.test(pending.nonce) || pending.version !== version || pending.fromVersion !== result.fromVersion) return report;
  const currentWork = path.join(jobs, pending.nonce);
  if (!(await ordinaryDirectory(currentWork)) || !(await samePath(pending.jobFile, path.join(currentWork, 'job.json')))) return report;
  const current = await json(path.join(currentWork, 'job.json')), healthy = await json(path.join(currentWork, 'healthy.json'));
  if (current.nonce !== pending.nonce || current.version !== version || current.fromVersion !== result.fromVersion || healthy.nonce !== current.nonce || healthy.version !== version || !(await samePath(current.appPath, appPath)) || !(await samePath(current.userData, userData))) return report;
  if (result.pid !== undefined && healthy.pid !== result.pid) return report;
  const previous = path.join(parent, previousName(current)), swapped = path.join(parent, `.YYTV-update-${current.nonce}.app`);
  if (result.previousApp !== previous && result.previousApp !== swapped) return report;

  const validSnapshot = async (directory, job) => {
    const snapshot = await json(path.join(directory, 'backup.json'));
    if (snapshot.fromVersion !== job.fromVersion || snapshot.version !== job.version || !Array.isArray(snapshot.items) || !snapshot.items.every(item => snapshotItems.has(item))) return false;
    for (const item of snapshot.items) {
      const target = path.join(directory, item), stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()) || await fs.realpath(target) !== target) return false;
    }
    return true;
  };
  const identity = (file, stat) => ({ path: file, dev: stat.dev, ino: stat.ino });
  const sameIdentity = (a, b) => a?.path === b.path && a.dev === b.dev && a.ino === b.ino;
  const statIfPresent = async file => {
    try { return await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const snapshotFor = async (job, work, approved) => {
    let receipt;
    try { receipt = await json(path.join(work, 'snapshot.json')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (receipt && (receipt.fromVersion !== job.fromVersion || receipt.version !== job.version)) throw new Error('回滚备份版本异常');
    if (receipt?.kind === 'none' || (!receipt && job === current && result.backup == null)) return {};
    if (receipt && (receipt.kind !== 'zip' || !/^[a-f0-9]{64}$/.test(receipt.sha256))) throw new Error('回滚备份记录异常');
    const base = path.join(backups, backupName(job)), file = receipt ? base + '.zip' : base;
    const root = await statIfPresent(backups);
    if (root && !(await ordinaryDirectory(backups))) throw new Error('回滚备份目录异常');
    const stat = root && await statIfPresent(file);
    const target = stat && identity(file, stat);
    if (stat && (await fs.realpath(file) !== file || (receipt ? !stat.isFile() || stat.size === 0
      : !stat.isDirectory() || (!sameIdentity(approved, target) && !(await validSnapshot(file, job)))))) throw new Error('回滚备份路径异常');
    return { file, target, sha256: receipt?.sha256 };
  };
  const stillCurrent = async () => {
    const latest = await json(path.join(updates, 'result.json')), pendingNow = await json(path.join(updates, 'pending.json'));
    return latest.status === 'updated' && latest.at === result.at && latest.version === version && pendingNow.nonce === current.nonce;
  };
  const forget = async file => { await remove(file); report.removed.push(file); };
  const pruneJob = async (job, work, candidates) => {
    const { nonce, fromVersion } = job;
    // Bind approval to the verified inode so an interrupted removal can resume without trusting a replacement.
    const approvalFile = path.join(work, 'retention-approved.json');
    let approval;
    try {
      const record = await json(approvalFile);
      if (record.nonce === nonce && record.appPath === appPath && record.userData === userData && record.fromVersion === fromVersion
          && record.version === job.version && Array.isArray(record.apps)) approval = record;
    } catch { /* First attempt. */ }
    const snapshot = await snapshotFor(job, work, approval?.snapshot);
    if (job === current && (snapshot.file ? result.backup !== snapshot.file && !(await samePath(result.backup, snapshot.file))
      : result.backup != null)) throw new Error('回滚备份与更新结果不匹配');
    if (job === current && result.backupSHA256 !== snapshot.sha256) throw new Error('回滚备份摘要不匹配');
    const apps = [];
    for (const file of candidates) {
      const stat = await statIfPresent(file);
      if (!stat) continue;
      if (!(await ordinaryDirectory(file))) throw new Error('旧应用路径类型异常');
      const target = identity(file, stat);
      if (!approval?.apps.some(row => sameIdentity(row, target))) await validateBundle(file, fromVersion);
      apps.push(target);
    }
    if (!(await stillCurrent())) return false;
    const temporary = `${approvalFile}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify({ nonce, appPath, userData, fromVersion, version: job.version, apps, snapshot: snapshot.target }), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, approvalFile);
    for (const target of apps) await forget(target.path);
    if (!(await stillCurrent())) return false;
    if (snapshot.target) await forget(snapshot.target.path);
    if (job === current) {
      for (const name of ['update.zip', 'payload', 'YYTV Update Helper']) {
        const file = path.join(work, name);
        if (await statIfPresent(file)) await forget(file);
      }
    } else await forget(work);
    return true;
  };

  for (const name of (await fs.readdir(jobs)).filter(name => NONCE.test(name))) {
    if (name === current.nonce) continue;
    const work = path.join(jobs, name);
    try {
      if (!(await ordinaryDirectory(work))) continue;
      const job = await json(path.join(work, 'job.json')), health = await json(path.join(work, 'healthy.json')).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (job.nonce !== name || health?.nonce !== name || health.version !== job.version || !(await samePath(job.appPath, appPath)) || !(await samePath(job.userData, userData)) || compareVersions(job.version, version) >= 0 || compareVersions(job.fromVersion, current.fromVersion) >= 0 || compareVersions(job.version, job.fromVersion) <= 0) continue;
      if (!(await pruneJob(job, work, [path.join(parent, previousName(job)), path.join(parent, `.YYTV-update-${name}.app`)]))) return report;
    } catch (error) { report.skipped.push({ nonce: name, code: error.code || 'unverified' }); }
  }
  try { report.currentCleaned = await pruneJob(current, currentWork, [result.previousApp]); }
  catch (error) { report.skipped.push({ nonce: current.nonce, code: error.code || 'unverified' }); }
  return report;
}

module.exports = { pruneUpdateHistory };
