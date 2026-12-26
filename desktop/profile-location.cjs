const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { migrateProfile, verifyCopy, assertNoOtherApp } = require('./profile-migration.cjs');

const POINTER = '.yytv-profile-location.json';
const PENDING = '.yytv-profile-location-pending.json';
const exists = file => { try { return fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
const ordinaryDirectory = file => { const stat = exists(file); return stat?.isDirectory() && !stat.isSymbolicLink(); };
function writeJSON(file, value) {
  const temporary = `${file}.tmp`, fd = fs.openSync(temporary, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, file);
}
function validPath(value) { return typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && path.isAbsolute(value) && path.resolve(value) === value && value !== path.parse(value).root; }
function separatePaths(source, target) {
  if (!validPath(source) || !validPath(target) || source === target || source.startsWith(target + path.sep) || target.startsWith(source + path.sep)) throw new Error('请选择与当前资料目录互不包含的新文件夹');
}
function emptyTarget(target) {
  const stat = exists(target);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || fs.readdirSync(target).length)) throw new Error('请选择空文件夹，避免覆盖已有文件');
  if (!ordinaryDirectory(path.dirname(target))) throw new Error('目标文件夹的上级目录不可用');
  fs.accessSync(stat ? target : path.dirname(target), fs.constants.W_OK | fs.constants.R_OK);
}
function readPointer(root) {
  const file = path.join(root, POINTER);
  if (!exists(file)) return null;
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (value.schemaVersion !== 1 || !validPath(value.directory)) throw new Error('资料保存位置记录无效，请保留原资料目录');
  return value.directory;
}
function compatibleAlias(root, source, target) {
  const alias = path.join(root, 'YYTV'), stat = exists(alias);
  if (alias === target) return;
  if (stat) {
    if (!stat.isSymbolicLink() || ![source, target].includes(path.resolve(root, fs.readlinkSync(alias)))) throw new Error('默认资料目录发生冲突，请保留迁移现场');
    fs.unlinkSync(alias);
  }
  fs.symlinkSync(target, alias, 'dir');
}

/** Called before Electron creates its session. No extra profile snapshot is retained. */
function resolveProfileLocation(appData, { assertIdle = assertNoOtherApp, rename = fs.renameSync, copy = fs.cpSync } = {}) {
  fs.mkdirSync(path.resolve(appData), { recursive: true });
  const root = fs.realpathSync(appData), journal = path.join(root, PENDING);
  const current = readPointer(root);
  if (!exists(journal)) {
    if (!current) return migrateProfile(root, { assertIdle });
    if (!ordinaryDirectory(current)) throw new Error('找不到已设置的资料目录，请连接所在磁盘或恢复目录访问后重试。不会创建空资料库。');
    return { directory: current, status: 'custom' };
  }
  const record = JSON.parse(fs.readFileSync(journal, 'utf8'));
  if (record.schemaVersion !== 1 || !/^[a-f0-9]{24}$/.test(record.id) || !['pending', 'moving', 'verified', 'installed'].includes(record.phase)) throw new Error('资料移动记录无效，请保留迁移现场');
  const { source, target } = record;
  separatePaths(source, target);
  if (source !== (current || path.join(root, 'YYTV')) && !(record.phase === 'installed' && current === target)) throw new Error('资料移动记录与当前保存位置不一致');
  assertIdle();
  const staging = path.join(path.dirname(target), `.YYTV-moving-${record.id}`);
  if (record.phase === 'pending') {
    if (!ordinaryDirectory(source)) throw new Error('原资料目录不可用，尚未移动任何资料');
    emptyTarget(target);
    if (exists(target)) fs.rmdirSync(target);
    record.phase = 'moving'; writeJSON(journal, record);
  }
  if (record.phase === 'moving') {
    if (ordinaryDirectory(source)) {
      if (exists(target)) throw new Error('目标目录已被其他文件占用，原资料已保留');
      try { rename(source, target); }
      catch (error) {
        if (error.code !== 'EXDEV') throw error;
        // Cross-volume moves require a temporary copy. Delete the original only after verification and cutover.
        fs.rmSync(staging, { recursive: true, force: true });
        try {
          copy(source, staging, { recursive: true, preserveTimestamps: true, dereference: false, verbatimSymlinks: true, filter: file => !['SingletonLock', 'SingletonCookie', 'SingletonSocket'].includes(path.relative(source, file)) });
          verifyCopy(source, staging); verifyCopy(staging, source);
        } catch (copyError) { fs.rmSync(staging, { recursive: true, force: true }); throw copyError; }
        record.phase = 'verified'; writeJSON(journal, record);
      }
    } else if (!ordinaryDirectory(target) || exists(source)) throw new Error('找不到完整资料目录，已停止启动');
    if (record.phase === 'moving') { record.phase = 'installed'; writeJSON(journal, record); }
  }
  if (record.phase === 'verified') {
    if (exists(staging)) {
      if (exists(target)) throw new Error('目标目录发生冲突，已保留原资料');
      fs.renameSync(staging, target);
    }
    verifyCopy(source, target); verifyCopy(target, source);
    record.phase = 'installed'; writeJSON(journal, record);
  }
  if (!ordinaryDirectory(target)) throw new Error('新资料目录不可用，请保留迁移现场');
  writeJSON(path.join(root, POINTER), { schemaVersion: 1, directory: target });
  if (exists(source)) {
    if (ordinaryDirectory(source)) { verifyCopy(source, target); verifyCopy(target, source); fs.rmSync(source, { recursive: true }); }
    else if (!exists(source).isSymbolicLink() || path.resolve(path.dirname(source), fs.readlinkSync(source)) !== target) throw new Error('原资料目录类型改变，已停止清理');
  }
  compatibleAlias(root, source, target);
  fs.unlinkSync(journal);
  return { directory: target, status: 'relocated', returnPath: record.returnPath };
}

// Only an uncommitted move with an intact source can be cancelled. Never remove a chosen folder's contents.
function cancelPendingLocation(appData) {
  const root = fs.realpathSync(appData), journal = path.join(root, PENDING);
  if (!exists(journal)) return false;
  const record = JSON.parse(fs.readFileSync(journal, 'utf8'));
  if (record.schemaVersion !== 1 || !/^[a-f0-9]{24}$/.test(record.id) || !['pending', 'moving'].includes(record.phase) || !ordinaryDirectory(record.source)) return false;
  separatePaths(record.source, record.target);
  if (record.source !== (readPointer(root) || path.join(root, 'YYTV'))) return false;
  fs.rmSync(path.join(path.dirname(record.target), `.YYTV-moving-${record.id}`), { recursive: true, force: true });
  fs.unlinkSync(journal); return true;
}

class ProfileLocation {
  constructor({ appData, directory, enabled = true }) { this.root = enabled ? fs.realpathSync(appData) : path.resolve(appData); this.directory = enabled ? fs.realpathSync(directory) : path.resolve(directory); this.enabled = enabled; this.selection = null; this.queued = false; }
  status() { return { directory: this.directory, enabled: this.enabled }; }
  select(folder) {
    if (!this.enabled || this.queued) throw new Error('当前无法更改资料保存位置');
    const target = fs.realpathSync(folder);
    separatePaths(this.directory, target); emptyTarget(target);
    this.selection = { token: crypto.randomBytes(24).toString('hex'), directory: target };
    return this.selection;
  }
  validate(token) {
    if (!this.enabled || this.queued || !this.selection || token !== this.selection.token) throw new Error('请重新选择资料保存文件夹');
    const target = this.selection.directory;
    if (fs.realpathSync(target) !== target) throw new Error('目标文件夹位置已改变，请重新选择');
    separatePaths(this.directory, target); emptyTarget(target);
    return target;
  }
  schedule(token, returnPath) {
    const target = this.validate(token), journal = path.join(this.root, PENDING);
    if (exists(journal)) throw new Error('已有待完成的资料移动，请先重新打开 App');
    writeJSON(journal, { schemaVersion: 1, id: crypto.randomBytes(12).toString('hex'), source: this.directory, target, phase: 'pending', returnPath });
    this.queued = true;
  }
}
module.exports = { ProfileLocation, resolveProfileLocation, cancelPendingLocation, POINTER, PENDING };
