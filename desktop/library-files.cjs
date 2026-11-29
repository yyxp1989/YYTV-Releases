const fs = require('node:fs/promises');
const path = require('node:path');
const { NativeSaves } = require('./native-saves.cjs');
const { atomicJSON } = require('./updater.cjs');
const UUID = /^[a-f0-9-]{36}$/;
class LibraryFiles {
  constructor(userData) { this.file = path.join(userData, 'Downloads/library-files.json'); this.saves = new NativeSaves(); this.records = {}; this.queue = Promise.resolve(); }
  async initialize() {
    this.file = path.join(await fs.realpath(path.dirname(path.dirname(this.file))), 'Downloads/library-files.json');
    const parent = path.dirname(this.file); await fs.mkdir(parent, { recursive: true });
    const stat = await fs.lstat(parent); if (stat.isSymbolicLink() || !stat.isDirectory() || await fs.realpath(parent) !== parent) throw Error('下载管理目录不可用');
    try {
      const s = await fs.lstat(this.file); if (!s.isFile() || s.isSymbolicLink() || s.size > 2 * 1024 * 1024) throw Error('下载记录不可用');
      const value = JSON.parse(await fs.readFile(this.file, 'utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('下载记录不可用'); this.records = value;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    // Only remove temporary files recorded by our own file picker, never finished files.
    for (const [id, record] of Object.entries(this.records)) if (UUID.test(id) && record.pending && typeof record.destination === 'string') {
      await fs.rm(path.join(path.dirname(record.destination), `.${path.basename(record.destination)}.${id}.part`), { force: true }); delete this.records[id];
    }
    await this.persist();
  }
  persist() { this.queue = this.queue.catch(() => {}).then(() => atomicJSON(this.file, this.records)); return this.queue; }
  async open(destination) {
    if (Object.keys(this.records).length >= 5000) throw Error('下载记录过多，请先移除旧记录');
    const id = await this.saves.open(destination); this.records[id] = { destination, pending: true };
    try { await this.persist(); return id; } catch (e) { delete this.records[id]; await this.saves.abort(id); throw e; }
  }
  write(id, data) { return this.saves.write(id, data); }
  async close(id) {
    if (!UUID.test(id) || !this.records[id]?.pending) throw Error('下载任务不存在');
    await this.saves.close(id); this.records[id].pending = false;
    // File completion is authoritative: a metadata write error must not delete the file.
    await this.persist();
  }
  async abort(id) { await this.saves.abort(id); if (this.records[id]?.pending) { delete this.records[id]; await this.persist(); } }
  async abortAll() { await this.saves.abortAll(); for (const [id, r] of Object.entries(this.records)) if (r.pending) delete this.records[id]; await this.persist(); }
  async destination(id) {
    const r = UUID.test(id) && this.records[id]; if (!r || r.pending) throw Error('未找到已下载文件');
    const s = await fs.stat(r.destination).catch(() => null); if (!s?.isFile()) throw Error('文件已移动或删除'); return r.destination;
  }
  async forget(id) { if (UUID.test(id) && !this.records[id]?.pending) { delete this.records[id]; await this.persist(); } }
}
module.exports = { LibraryFiles };
