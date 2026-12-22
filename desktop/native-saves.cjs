const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { NativeSaveWriter } = require('./native-save-writer.cjs');

class NativeSaves {
  #files = new Map();

  constructor(remuxTools) { this.remuxTools = remuxTools; }

  isOpen(id) { const file = this.#files.get(id); return !!file && !file.closing; }

  async open(destination) {
    const id = crypto.randomUUID();
    const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}.${id}.part`);
    const handle = await fs.open(temporary, 'wx', 0o600);
    this.#files.set(id, { handle, temporary, destination, pending: Promise.resolve() });
    return id;
  }

  startMp4(id) {
    if (!this.remuxTools) throw new Error('无法启动 MP4 封装');
    this.startWriter(id, this.remuxTools.executable, [this.remuxTools.ffmpeg], 'MP4 封装');
  }

  startWriter(id, executable, args, operation) {
    const file = this.#files.get(id);
    if (!file || file.started || file.closing) throw new Error(`无法启动${operation}`);
    file.started = true;
    file.writer = new NativeSaveWriter(executable, args, file.handle.fd, operation);
  }

  write(id, data) {
    return this.writeChunks(id, [data]);
  }

  writeChunks(id, chunks) {
    const file = this.#files.get(id);
    if (!file || file.closing) throw new Error('下载文件已关闭');
    if (chunks.some(data => !(data instanceof Uint8Array) || data.byteLength > 32 * 1024 * 1024)) {
      throw new Error('无效的下载数据块');
    }
    // Serialize writes even when a caller submits more than one IPC request at once.
    file.started = true;
    file.pending = file.pending.then(async () => {
      for (const data of chunks) {
        if (file.writer) {
          await file.writer.write(data);
          continue;
        }
        let offset = 0;
        while (offset < data.byteLength) {
          const { bytesWritten } = await file.handle.write(data, offset, data.byteLength - offset);
          if (!bytesWritten) throw new Error('磁盘写入失败');
          offset += bytesWritten;
        }
      }
    });
    return file.pending;
  }

  async close(id) {
    const file = this.#files.get(id);
    if (!file || file.closing) throw new Error('下载文件已关闭');
    file.closing = true;
    try {
      await file.pending;
      if (file.writer) await file.writer.finish();
      else await file.handle.sync();
      const { size } = await file.handle.stat();
      await file.handle.close();
      if (!this.#files.has(id)) throw new Error('下载已取消');
      await fs.rename(file.temporary, file.destination);
      this.#files.delete(id);
      return size;
    } catch (error) {
      await this.abort(id);
      throw error;
    }
  }

  async abort(id) {
    const file = this.#files.get(id);
    if (!file) return;
    this.#files.delete(id);
    try {
      await file.writer?.abort();
      await file.pending.catch(() => {});
    } finally {
      await file.handle.close().catch(() => {});
      await fs.rm(file.temporary, { force: true });
    }
  }

  async abortAll() {
    await Promise.all([...this.#files.keys()].map((id) => this.abort(id)));
  }
}

module.exports = { NativeSaves };
