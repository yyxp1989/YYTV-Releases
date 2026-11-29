// Age-based Simple Cache eviction runs before Electron opens its network session.
// Never touch Cookies, CacheStorage, IndexedDB or any unknown cache backend.
const fs = (() => { try { return require('original-fs'); } catch { return require('node:fs'); } })();
const path = require('node:path');
const { atomicJSON } = require('./updater.cjs');
const DAY = 86400000;
function ordinary(file, dir = false) {
  try { const s = fs.lstatSync(file); return !s.isSymbolicLink() && (dir ? s.isDirectory() && fs.realpathSync(file) === file : s.isFile()) ? s : null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function entries(userData) {
  const root = fs.realpathSync(userData), cache = path.join(root, 'Cache'), data = path.join(cache, 'Cache_Data');
  if (!ordinary(cache, true) || !ordinary(data, true)) return { data, groups: [] };
  const groups = new Map();
  for (const name of fs.readdirSync(data)) {
    const match = /^([a-f0-9]{16})_(?:0|1|s)$/.exec(name); if (!match) continue;
    const file = path.join(data, name), s = ordinary(file); if (!s) continue;
    const group = groups.get(match[1]) || { files: [], bytes: 0, time: 0 };
    group.files.push(file); group.bytes += s.size; group.time = Math.max(group.time, s.mtimeMs); groups.set(match[1], group);
  }
  return { data, groups: [...groups.values()] };
}
function coldClear(userData, cutoff) {
  const { data, groups } = entries(userData); let bytes = 0, count = 0;
  for (const group of groups) if (group.time < cutoff) {
    for (const file of group.files) { if (!ordinary(file)) throw Error('缓存文件已变化'); fs.unlinkSync(file); }
    bytes += group.bytes; count++;
  }
  // Chromium reconstructs its disposable index from the remaining entry files.
  if (count) {
    const index = path.join(data, 'index'); if (ordinary(index)) fs.unlinkSync(index);
    const dir = path.join(data, 'index-dir');
    if (ordinary(dir, true)) for (const name of ['the-real-index', 'temp-index']) { const file = path.join(dir, name); if (ordinary(file)) fs.unlinkSync(file); }
  }
  return { bytes, count };
}
function recordPath(userData) {
  const root = fs.realpathSync(userData), dir = path.join(root, 'Maintenance');
  if (fs.existsSync(dir) && !ordinary(dir, true)) throw Error('缓存管理目录不可用');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'http-cache.json');
  if (fs.existsSync(file) && !ordinary(file)) throw Error('缓存管理记录不可用');
  return file;
}
function read(file) { const s = ordinary(file); return s && s.size < 32768 ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; }
function consumeHttpCleanup(userData) {
  const file = recordPath(userData); let job;
  try { job = read(file); } catch { return null; }
  if (!job?.pending || job.schema !== 1 || ![7, 30].includes(job.days) || !Number.isFinite(job.cutoff) || job.cutoff > Date.now() - job.days * DAY + 60000 || job.cutoff < Date.now() - (job.days + 7) * DAY) return null;
  let result;
  try { result = { ...job, ...coldClear(userData, job.cutoff), pending: false, at: Date.now() }; }
  catch { result = { ...job, pending: false, at: Date.now(), error: '部分 HTTP 缓存未能清理，可稍后重试' }; }
  fs.writeFileSync(file, JSON.stringify(result), { mode: 0o600 }); return result;
}
class HttpCache {
  constructor(userData, session) { this.userData = userData; this.session = session; }
  async status() {
    let last = null; try { last = read(recordPath(this.userData)); } catch { /* Optional receipt. */ }
    return { bytes: await this.session.getCacheSize(), last: last?.pending ? null : last };
  }
  async clearAll() {
    const before = await this.session.getCacheSize(); await this.session.clearCache();
    await atomicJSON(recordPath(this.userData), { schema: 1, pending: false, at: Date.now(), days: 'all', bytes: before });
    return this.status();
  }
  async schedule(days, returnPath) {
    if (![7, 30].includes(days)) throw Error('无效的清理范围');
    await atomicJSON(recordPath(this.userData), { schema: 1, pending: true, days, cutoff: Date.now() - days * DAY, returnPath });
  }
}
module.exports = { HttpCache, consumeHttpCleanup, coldClear };
