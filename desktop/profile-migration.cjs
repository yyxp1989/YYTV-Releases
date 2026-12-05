const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const JOURNAL = '.yytv-profile-migration.json';
const exists = file => { try { return fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
function json(file, value) {
  const staging = `${file}.tmp`;
  const fd = fs.openSync(staging, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(staging, file);
}
function digest(file) {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(file, 'r'), block = Buffer.alloc(1024 * 1024);
  try { let size; while ((size = fs.readSync(fd, block, 0, block.length, null))) hash.update(block.subarray(0, size)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
const transient = relative => !relative.includes(path.sep) && ['SingletonLock', 'SingletonCookie', 'SingletonSocket'].includes(relative);
function verifyCopy(source, target, relative = '') {
  for (const name of fs.readdirSync(source)) {
    const rel = relative ? path.join(relative, name) : name;
    if (transient(rel)) continue;
    const a = path.join(source, name), b = path.join(target, name), left = fs.lstatSync(a), right = fs.lstatSync(b);
    if (left.isSymbolicLink()) {
      if (!right.isSymbolicLink() || fs.readlinkSync(a) !== fs.readlinkSync(b)) throw new Error('迁移副本链接校验失败');
    } else if (left.isDirectory()) {
      if (!right.isDirectory() || right.isSymbolicLink()) throw new Error('迁移副本目录校验失败');
      verifyCopy(a, b, rel);
    } else if (!left.isFile() || !right.isFile() || left.size !== right.size || digest(a) !== digest(b)) throw new Error('迁移副本内容校验失败');
  }
}

function assertNoOtherApp() {
  const text = execFileSync('/bin/ps', ['-axo', 'pid=,uid=,command='], { encoding: 'utf8' });
  const other = text.split('\n').some(line => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    return m && Number(m[1]) !== process.pid && Number(m[2]) === process.getuid() && /\/Contents\/MacOS\/(?:YYTV|LibreTV)(?:\s|$)/.test(m[3]);
  });
  if (other) throw new Error('请先退出其他正在运行的 YYTV / LibreTV，再重新打开。原资料尚未迁移，不会创建空资料库。');
}

/** Runs synchronously before Electron opens any browser profile or acquires its profile lock. */
function migrateProfile(appData, { assertIdle = assertNoOtherApp, copy = fs.cpSync } = {}) {
  const root = path.resolve(appData), legacy = path.join(root, 'LibreTV'), target = path.join(root, 'YYTV'), journal = path.join(root, JOURNAL);
  fs.mkdirSync(root, { recursive: true });
  let record;
  if (exists(journal)) {
    record = JSON.parse(fs.readFileSync(journal, 'utf8'));
    if (record.schemaVersion !== 1 || !/^[a-f0-9]{24}$/.test(record.id) || !['copying', 'verified', 'committed'].includes(record.phase)) throw new Error('资料迁移记录无效，请保留两个目录及迁移记录。');
  }
  const old = exists(legacy), current = exists(target);
  if (current && (current.isSymbolicLink() || !current.isDirectory())) throw new Error('YYTV 资料路径不是普通目录，已停止迁移。');
  if (!record) {
    if (old?.isSymbolicLink()) {
      if (!current || fs.realpathSync(legacy) !== fs.realpathSync(target)) throw new Error('旧资料路径指向其他位置，已保留原路径。');
      return { directory: target, status: 'existing', legacyAlias: legacy };
    }
    if (old && !old.isDirectory()) throw new Error('旧资料路径不是普通目录，已停止迁移。');
    if (current && old) throw new Error('YYTV 与 LibreTV 两个独立资料目录同时存在，已停止启动以免覆盖资料。请保留两个目录，先确认需要保留的资料。');
    if (current) return { directory: target, status: 'existing' };
    if (!old) { fs.mkdirSync(target, { mode: 0o700 }); return { directory: target, status: 'fresh' }; }
    assertIdle();
    record = { schemaVersion: 1, id: crypto.randomBytes(12).toString('hex'), phase: 'copying', startedAt: new Date().toISOString() };
    json(journal, record);
  } else assertIdle();
  const staging = path.join(root, `.YYTV-profile-${record.id}`), backupRelative = `Backups/before-directory-migration-${record.id}/LibreTV`, backup = path.join(target, backupRelative);
  // A committed rename may have completed just before the journal write was interrupted.
  if (!exists(target)) {
    if (!exists(legacy)?.isDirectory() || exists(legacy)?.isSymbolicLink()) throw new Error('找不到完整旧资料，保留迁移现场。');
    try {
      if (exists(staging)) fs.rmSync(staging, { recursive: true });
      copy(legacy, staging, { recursive: true, preserveTimestamps: true, dereference: false, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE, filter: file => !transient(path.relative(legacy, file)) });
      verifyCopy(legacy, staging);
      fs.chmodSync(staging, 0o700);
      record.phase = 'verified'; json(journal, record);
      fs.renameSync(staging, target);
    } catch (error) {
      // Only disposable copies are removed; the original never changes before verification.
      if (!exists(target)) { fs.rmSync(staging, { recursive: true, force: true }); fs.rmSync(journal, { force: true }); }
      throw error;
    }
  } else if (record.phase === 'copying') throw new Error('迁移目标与未完成的副本发生冲突，已保留现场。');
  record.phase = 'committed'; json(journal, record);
  const remaining = exists(legacy);
  if (remaining && !remaining.isSymbolicLink()) {
    if (exists(backup)) throw new Error('迁移备份已经存在，已停止以免覆盖。');
    fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
    fs.renameSync(legacy, backup);
  }
  if (!exists(legacy)) fs.symlinkSync('YYTV', legacy, 'dir');
  if (fs.realpathSync(legacy) !== fs.realpathSync(target) || !exists(backup)?.isDirectory()) throw new Error('迁移兼容路径校验失败，完整副本和备份均已保留。');
  const receipt = { schemaVersion: 1, completedAt: new Date().toISOString(), from: 'LibreTV', to: 'YYTV', backup: backupRelative };
  json(path.join(target, 'profile-migration.json'), receipt);
  fs.unlinkSync(journal);
  return { directory: target, status: 'migrated', legacyAlias: legacy, backup };
}

module.exports = { migrateProfile, verifyCopy, assertNoOtherApp };
