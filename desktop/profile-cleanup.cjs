const fs = (() => { try { return require('original-fs'); } catch { return require('node:fs'); } })();
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { atomicJSON } = require('./updater.cjs');

const run = promisify(execFile);
const GROUPS = ['runtime', 'browser', 'duplicates', 'legacyBackups', 'legacyHghub'];
const EMBEDDED_HGHUB_ID = 'com.hghubx.yytv-embedded';
const BUILD_ID = /^[\w-]{1,128}$/;
const BROWSER_CACHES = ['Code Cache', 'GPUCache', 'GPUPersistentCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache'];
const DIAGNOSTIC_COPY = /^(?:LOG \d+(?:\.old)?|LOG\.old \d+)$/;

function stat(file) {
  try { return fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
}

function directory(file) {
  return stat(file)?.isDirectory() && fs.realpathSync(file) === file;
}

function list(dir) {
  return directory(dir) ? fs.readdirSync(dir) : [];
}

function buildId(file) {
  const info = stat(file);
  if (!info?.isFile() || info.size > 256) return null;
  const value = fs.readFileSync(file, 'utf8').trim();
  return BUILD_ID.test(value) ? value : null;
}

function rollbackBuilds(appPath, currentBuild) {
  const protectedBuilds = new Set([currentBuild]);
  const parent = path.dirname(appPath);
  for (const name of list(parent)) {
    if (!/^\.YYTV-(?:previous-\d+\.\d+\.\d+-[a-f0-9]{8}|update-[a-f0-9]{48})\.app$/.test(name)) continue;
    const bundle = path.join(parent, name);
    if (!directory(bundle)) continue;
    const resources = path.join(bundle, 'Contents/Resources');
    const id = directory(resources) ? buildId(path.join(resources, 'server-build-id')) : null;
    if (id) protectedBuilds.add(id);
  }
  return protectedBuilds;
}

function targets(root, group, currentBuild, appPath) {
  if (group === 'runtime') {
    if (!currentBuild) return [];
    const protectedBuilds = rollbackBuilds(appPath, currentBuild);
    const runtime = path.join(root, 'Runtime');
    return list(runtime).filter(name => BUILD_ID.test(name) && !protectedBuilds.has(name))
      .map(name => path.join(runtime, name))
      .filter(dir => directory(dir) && stat(path.join(dir, '.ready'))?.isFile()
        && directory(path.join(dir, 'node_modules/next')) && stat(path.join(dir, 'node_modules/next/package.json'))?.isFile());
  }
  if (group === 'browser') return BROWSER_CACHES.map(name => path.join(root, name)).filter(directory);
  if (group === 'legacyBackups') {
    const backups = path.join(root, 'Backups');
    const jobs = path.join(root, 'Updates/jobs');
    const knownJobs = new Set(list(jobs).filter(name => /^[a-f0-9]{48}$/.test(name) && directory(path.join(jobs, name))
      && stat(path.join(jobs, name, 'job.json'))?.isFile()).map(name => name.slice(0, 8)));
    return list(backups).filter(name => /^before-update-\d+\.\d+\.\d+-to-\d+\.\d+\.\d+-[a-f0-9]{8}$/.test(name)).map(name => path.join(backups, name))
      .filter(dir => directory(dir) && (stat(path.join(dir, 'backup.json'))?.isFile() || knownJobs.has(dir.slice(-8))));
  }
  if (group !== 'duplicates') throw new Error('无效的配置清理范围');
  const indexed = path.join(root, 'IndexedDB');
  const databases = [path.join(root, 'Local Storage/leveldb'), path.join(root, 'Session Storage'),
    ...list(indexed).filter(name => name.endsWith('.indexeddb.leveldb')).map(name => path.join(indexed, name))];
  const files = databases.flatMap(dir => list(dir).filter(name => DIAGNOSTIC_COPY.test(name))
    .map(name => path.join(dir, name)).filter(file => stat(file)?.isFile()));
  for (const name of fs.readdirSync(root)) {
    const file = path.join(root, name), info = stat(file);
    if ((/^Singleton(?:Cookie|Lock|Socket) \d+$/.test(name) && info?.isSymbolicLink())
        || (/^DIPS-wal \d+$/.test(name) && info?.isFile())) files.push(file);
  }
  return files;
}

function retiredHghubTargets(root, appPath, { appData, library }) {
  const candidates = [path.join(root, 'HGhubHost'), path.join(root, 'HGhubModules')];
  if (appData) candidates.push(path.join(appData, 'YYTV HGhub', 'Modules'), path.join(appData, EMBEDDED_HGHUB_ID));
  if (library) candidates.push(path.join(library, 'Caches', EMBEDDED_HGHUB_ID), path.join(library, 'WebKit', EMBEDDED_HGHUB_ID));
  return candidates.filter(candidate => [root, appPath].every(active => active !== candidate && !active.startsWith(candidate + path.sep)) &&
    directory(candidate));
}

function validGroups(groups) {
  return Array.isArray(groups) && groups.length > 0 && new Set(groups).size === groups.length && groups.every(group => GROUPS.includes(group));
}

function usage(output) {
  return output.split('\n').reduce((sum, line) => sum + Number(/^\d+(?=\s)/.exec(line)?.[0] || 0) * 1024, 0);
}

function args(items) { return ['-skP', ...items]; }
function fileBytes(file) { return (stat(file)?.blocks || 0) * 512; }

function removable(file, info, group) {
  if (!directory(path.dirname(file))) return false;
  return group === 'duplicates' ? info.isFile() || info.isSymbolicLink() : directory(file);
}

class ProfileCleanup {
  constructor(userData, appPath, idFile, locations = {}) {
    this.root = fs.realpathSync(userData);
    this.appPath = fs.realpathSync(appPath);
    this.currentBuild = buildId(idFile);
    this.locations = locations;
  }

  targets(group) {
    return group === 'legacyHghub'
      ? retiredHghubTargets(this.root, this.appPath, this.locations)
      : targets(this.root, group, this.currentBuild, this.appPath);
  }

  record(create = false) {
    const dir = path.join(this.root, 'Maintenance');
    if (create && !stat(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!directory(dir)) {
      if (!create) return null;
      throw new Error('无法保存清理任务');
    }
    const file = path.join(dir, 'profile-cleanup.json'), info = stat(file);
    if (info && (!info.isFile() || info.size > 16384)) throw new Error('配置清理记录不可用');
    return file;
  }

  read() {
    const file = this.record();
    return file && stat(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  }

  status() {
    const result = this.read();
    return result?.schema === 1 && !result.pending ? result : null;
  }

  async scan() {
    return Promise.all(GROUPS.map(async id => {
      const items = this.targets(id);
      const bytes = id === 'duplicates' ? items.reduce((sum, file) => sum + fileBytes(file), 0)
        : items.length ? usage((await run('/usr/bin/du', args(items))).stdout) : 0;
      return { id, count: items.length, bytes };
    }));
  }

  async removeUpdateResiduals() {
    const report = { removed: 0, skipped: 0 };
    // Chromium's active caches are handled by the separate manual cleanup.
    // The updater verifies rollback backups against successful jobs before removing them.
    for (const group of ['runtime', 'duplicates', 'legacyHghub']) {
      let items;
      try { items = this.targets(group); } catch { report.skipped++; continue; }
      for (const file of items) {
        try {
          const info = stat(file);
          if (!info) continue;
          if (!removable(file, info, group)) { report.skipped++; continue; }
          if (group === 'duplicates') await fs.promises.unlink(file);
          else await fs.promises.rm(file, { recursive: true });
          report.removed++;
        } catch (error) { if (error.code !== 'ENOENT') report.skipped++; }
      }
    }
    return report;
  }

  async schedule(groups, returnPath) {
    if (!validGroups(groups) || !this.currentBuild) throw new Error('无效的配置清理范围');
    const nonce = randomUUID();
    await atomicJSON(this.record(true), { schema: 1, pending: true, nonce, at: Date.now(), groups, returnPath,
      appPath: this.appPath, buildId: this.currentBuild });
    return nonce;
  }

  consume(nonce) {
    if (!nonce) return null;
    const job = this.read();
    if (job?.schema !== 1 || job.pending !== true || job.nonce !== nonce || !validGroups(job.groups)) return null;
    const result = { schema: 1, pending: false, at: Date.now(), count: 0, bytes: 0, skipped: 0, returnPath: job.returnPath };
    if (!this.currentBuild || job.buildId !== this.currentBuild || job.appPath !== this.appPath) {
      result.error = '应用版本已变化，请重新扫描并清理。';
    } else {
      // Consume the explicit request before removing anything. A crash requires a fresh scan and confirmation.
      fs.writeFileSync(this.record(true), JSON.stringify(result));
      for (const group of job.groups) {
        let items;
        try { items = this.targets(group); }
        catch { result.skipped++; continue; }
        if (!items.length) continue;
        let sizes = new Map();
        if (group !== 'duplicates') {
          try {
            const output = execFileSync('/usr/bin/du', args(items), { encoding: 'utf8' });
            sizes = new Map(output.trimEnd().split('\n').map(line => {
              const [kilobytes, file] = line.split('\t');
              return [file, Number(kilobytes) * 1024];
            }));
          } catch { /* File removal can still proceed without a size estimate. */ }
        }
        for (const file of items) {
          try {
            const info = stat(file);
            if (!info) continue;
            if (!removable(file, info, group)) { result.skipped++; continue; }
            if (group === 'duplicates') fs.unlinkSync(file);
            else fs.rmSync(file, { recursive: true });
            result.count++;
            result.bytes += group === 'duplicates' ? info.blocks * 512 : sizes.get(file) || 0;
          } catch { result.skipped++; }
        }
      }
    }
    fs.writeFileSync(this.record(true), JSON.stringify(result));
    return result;
  }
}

module.exports = { ProfileCleanup };
