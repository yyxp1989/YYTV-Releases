const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isLvguoDenied } = require('./lvguo-core.cjs');
const { pipeline } = require('node:stream/promises');
const { manageOnlineCache, createOnlineCacheCleanup } = require('./hongguo-cache.cjs');

class ShortCache {
  files = new Map();
  transfers = new Map();
  constructor(host) {
    this.host = host;
    this.directory = path.join(host.data, 'YYTVCache');
    this.cleanup = createOnlineCacheCleanup(async (id, index) => {
      this.clearEpisode(id,index);
      return { busy:this.active(id,index) };
    });
  }
  active(key,index) {
    const target = this.host.playerTarget;
    return target?.id === key && target.episode === index;
  }
  init() {
    if (this.initialized) return;
    fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
    if (!fs.lstatSync(this.directory).isDirectory()) throw Error('缓存目录无效');
    for (const name of fs.readdirSync(this.directory)) {
      const match = /^(\d+)_(\d+)_(\d+)_(1080p|720p|auto)(?:_h26[45])?\.mp4$/.exec(name);
      if (!match) continue;
      const filePath = path.join(this.directory,name);
      const stat = fs.lstatSync(filePath, { throwIfNoEntry:false });
      if (stat?.isFile() && stat.size > 0) this.files.set(name,{ filePath,size:stat.size,
        seriesId:match[1],vidIndex:Number(match[2]),quality:match[4] });
    }
    this.initialized = true;
  }
  lookup(name) {
    const row = this.files.get(name);
    if (!row) return;
    const stat = fs.lstatSync(row.filePath, { throwIfNoEntry:false });
    if (stat?.isFile() && stat.size === row.size) return row;
    this.files.delete(name);
  }
  file(key, index, vid, quality, codec) {
    const name = [key,index,vid,quality,codec].filter(Boolean).join('_')+'.mp4';
    try {
      this.init();
      const row = this.lookup(name);
      if (row) return { file:row.filePath,size:row.size,cached:true,quality:row.quality };
    } catch { /* An unavailable cache must not block online playback. */ }
  }
  clearEpisode(key,index) {
    if (this.active(key,index)) return;
    for (const [name,row] of this.files) {
      if (row.seriesId === key && row.vidIndex === index) this.discard(name);
    }
  }
  discard(name) {
    const row = this.files.get(name);
    if (!row || this.active(row.seriesId,row.vidIndex)) return;
    try { fs.unlinkSync(row.filePath); } catch (e) { if (e.code !== 'ENOENT') return; }
    this.files.delete(name);
  }
  // Only false requests a retry. Cancellation and access denials must stay stopped.
  schedule(key, ep, entry, codec) {
    if (!entry || this.closed || this.active(key,ep.vid_index) || this.host.playerTarget?.id !== key) return;
    const name = [key,ep.vid_index,ep.vid,entry.quality,codec].filter(Boolean).join('_')+'.mp4';
    if (!/^\d+_\d+_\d+_(1080p|720p|auto)(?:_h26[45])?\.mp4$/.test(name) || entry.size > 300 * 1024 * 1024) return;
    if (this.transfers.has(name)) return this.transfers.get(name).job;
    if (this.transfers.size >= 2) return false;
    try {
      this.init();
      if (this.lookup(name)) return true;
    } catch { return; }
    const controller = new AbortController();
    const job = this.save(name,key,ep,entry,controller.signal)
      .catch(error => controller.signal.aborted || isLvguoDenied(error) ? undefined : false)
      .finally(() => this.transfers.delete(name));
    this.transfers.set(name,{ controller,job });
    return job;
  }
  async save(name,seriesId,ep,entry,signal) {
    const filePath = path.join(this.directory,name);
    const temp = filePath + '.' + randomUUID() + '.part';
    try {
      const response = await this.host.lvguo.downloadStream(entry,{ signal });
      await pipeline(response.data,fs.createWriteStream(temp,{flags:'wx',mode:0o600}),{signal});
      if ((await fs.promises.stat(temp)).size !== entry.size) return false;
      signal.throwIfAborted();
      await fs.promises.rename(temp,filePath);
      this.files.set(name,{filePath,size:entry.size,seriesId,vidIndex:ep.vid_index,quality:entry.quality});
      // Cancellation can race the final asynchronous rename.
      if (signal.aborted) return this.discard(name);
      for (const key of this.files.keys()) {
        if (this.files.size <= 12) break;
        this.discard(key);
      }
      return true;
    } finally { await fs.promises.unlink(temp).catch(()=>{}); }
  }
  async cancel() {
    for (const transfer of this.transfers.values()) transfer.controller.abort();
    await Promise.allSettled([...this.transfers.values()].map(t=>t.job));
  }
  async summary(clear,titles) {
    this.init();
    if (clear) await this.cancel();
    const sessions = new Map([...this.files].filter(([,row])=>this.active(row.seriesId,row.vidIndex))
      .map(([key,entry])=>[key,{entry}]));
    return manageOnlineCache(this.files,sessions,key=>this.discard(key),clear,titles);
  }
  async close() {
    this.closed = true;
    this.cleanup.close();
    await this.cancel();
  }
}
module.exports = { ShortCache };
