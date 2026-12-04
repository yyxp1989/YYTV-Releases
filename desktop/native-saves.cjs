const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

class NativeSaves {
  #files = new Map();

  async open(destination) {
    const id = crypto.randomUUID();
    const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}.${id}.part`);
    const handle = await fs.open(temporary, 'wx', 0o600);
    this.#files.set(id, { handle, temporary, destination, pending: Promise.resolve() });
    return id;
  }

  write(id, data) {
    const file = this.#files.get(id);
    if (!file) throw new Error('下载文件已关闭');
    if (!(data instanceof Uint8Array) || data.byteLength > 32 * 1024 * 1024) {
      throw new Error('无效的下载数据块');
    }
    // Serialize writes even when a caller submits more than one IPC request at once.
    file.pending = file.pending.then(async () => {
      let offset = 0;
      while (offset < data.byteLength) {
        const { bytesWritten } = await file.handle.write(data, offset, data.byteLength - offset);
        if (!bytesWritten) throw new Error('磁盘写入失败');
        offset += bytesWritten;
      }
    });
    return file.pending;
  }

  async close(id) {
    const file = this.#files.get(id);
    if (!file) throw new Error('下载文件已关闭');
    try {
      await file.pending;
      await file.handle.sync();
      await file.handle.close();
      await fs.rename(file.temporary, file.destination);
      this.#files.delete(id);
    } catch (error) {
      await this.abort(id);
      throw error;
    }
  }

  async abort(id) {
    const file = this.#files.get(id);
    if (!file) return;
    this.#files.delete(id);
    await file.pending.catch(() => {});
    await file.handle.close().catch(() => {});
    await fs.rm(file.temporary, { force: true });
  }

  async abortAll() {
    await Promise.all([...this.#files.keys()].map((id) => this.abort(id)));
  }
}

module.exports = { NativeSaves };
