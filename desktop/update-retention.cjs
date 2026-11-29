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
  const report = { removed: [], skipped: [], kept: null };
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
  const keptApp = path.join(parent, previousName(current));
  // Failed rename leaves the old application at the swap location; preserve that exact fallback too.
  const fallbackApp = path.join(parent, `.YYTV-update-${current.nonce}.app`);
  const keep = result.previousApp === keptApp ? keptApp : result.previousApp === fallbackApp ? fallbackApp : null;
  if (!keep || !(await ordinaryDirectory(keep))) return report;
  const validSnapshot = async (directory, job) => {
    const snapshot = await json(path.join(directory, 'backup.json'));
    if (snapshot.fromVersion !== job.fromVersion || snapshot.version !== job.version || !Array.isArray(snapshot.items) || !snapshot.items.every(item => snapshotItems.has(item))) return false;
    for (const item of snapshot.items) {
      const target = path.join(directory, item), stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()) || await fs.realpath(target) !== target) return false;
    }
    return true;
  };
  const snapshotFor = async (job, work) => {
    let receipt;
    try { receipt = await json(path.join(work, 'snapshot.json')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (receipt && (receipt.fromVersion !== job.fromVersion || receipt.version !== job.version)) return null;
    if (receipt?.kind === 'none') return { path: null };
    if (!(await ordinaryDirectory(backups))) return null;
    const base = path.join(backups, backupName(job));
    if (receipt) {
      if (receipt.kind !== 'zip' || !/^[a-f0-9]{64}$/.test(receipt.sha256)) return null;
      const file = `${base}.zip`;
      let stat;
      try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      return stat.isFile() && stat.size > 0 && await fs.realpath(file) === file ? { path: file, sha256: receipt.sha256 } : null;
    }
    if (!(await ordinaryDirectory(base)) || !(await validSnapshot(base, job))) return null;
    return { path: base };
  };
  const currentSnapshot = await snapshotFor(current, currentWork);
  if (!currentSnapshot || (currentSnapshot.path ? !(await samePath(result.backup, currentSnapshot.path)) : result.backup != null)
      || result.backupSHA256 !== currentSnapshot.sha256) return report;
  await validateBundle(keep, current.fromVersion);
  report.kept = { app: keep, backup: currentSnapshot.path, job: currentWork };
  const stillCurrent = async () => {
    const latest = await json(path.join(updates, 'result.json')), pendingNow = await json(path.join(updates, 'pending.json'));
    return latest.status === 'updated' && latest.at === result.at && latest.version === version && pendingNow.nonce === current.nonce;
  };
  for (const name of (await fs.readdir(jobs)).filter(name => NONCE.test(name)).slice(0, 500)) {
    if (name === current.nonce) continue;
    const work = path.join(jobs, name);
    try {
      if (!(await ordinaryDirectory(work))) continue;
      const job = await json(path.join(work, 'job.json')), health = await json(path.join(work, 'healthy.json'));
      if (job.nonce !== name || health.nonce !== name || health.version !== job.version || !(await samePath(job.appPath, appPath)) || !(await samePath(job.userData, userData)) || compareVersions(job.version, version) >= 0 || compareVersions(job.fromVersion, current.fromVersion) >= 0 || compareVersions(job.version, job.fromVersion) <= 0) continue;
      const snapshot = await snapshotFor(job, work);
      const previous = path.join(parent, previousName(job)), swapped = path.join(parent, `.YYTV-update-${name}.app`);
      if (!snapshot || (snapshot.path && snapshot.path === currentSnapshot.path)) continue;
      // A physical delete can stop midway. A prior approval binds the remaining directory inode
      // to the originally verified App, so retry need not execute/validate a half-deleted bundle.
      const approvalFile = path.join(work, 'retention-approved.json');
      let approval;
      try { approval = await json(approvalFile); } catch { /* First attempt. */ }
      const approved = approval?.nonce === name && approval.appPath === appPath && approval.userData === userData && approval.fromVersion === job.fromVersion && approval.version === job.version && Array.isArray(approval.apps);
      const apps = [];
      for (const candidate of [previous, swapped]) {
        try { await fs.lstat(candidate); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        if (!(await ordinaryDirectory(candidate))) throw new Error('旧应用路径类型异常');
        const stat = await fs.lstat(candidate), retained = approved && approval.apps.find(row => row.path === candidate && row.dev === stat.dev && row.ino === stat.ino);
        if (!retained) await validateBundle(candidate, job.fromVersion);
        apps.push({ path: candidate, dev: stat.dev, ino: stat.ino });
      }
      if (!(await stillCurrent())) break;
      const temporary = `${approvalFile}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify({ nonce: name, appPath, userData, fromVersion: job.fromVersion, version: job.version, apps }), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, approvalFile);
      for (const candidate of apps) { await remove(candidate.path); report.removed.push(candidate.path); }
      // Keep the old backup/job if removing its old application failed, so the next launch can retry.
      if (!(await stillCurrent())) break;
      if (snapshot.path) { await remove(snapshot.path); report.removed.push(snapshot.path); }
      await remove(work); report.removed.push(work);
    } catch (error) { report.skipped.push({ nonce: name, code: error.code || 'unverified' }); }
  }
  return report;
}

module.exports = { pruneUpdateHistory };
