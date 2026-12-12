const { spawn } = require('node:child_process');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');

const taskPattern = /^[\w-]{1,100}$/;
const namePattern = /^[1-9]\d{0,6}-[a-f0-9]{64}$/;

class SegmentWorker {
  constructor(executable, directory) {
    this.child = spawn(executable, ['download-cache', directory], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.directory = directory;
    this.queue = Promise.resolve();
    this.exited = new Promise(resolve => this.child.once('close', resolve));
    this.child.once('error', error => this.waiter?.reject(error));
    this.child.once('close', () => {
      this.closed = true;
      this.waiter?.reject(Error('分片缓存助手已退出'));
    });
    this.child.stdin.on('error', error => this.waiter?.reject(error));
    createInterface({ input: this.child.stdout }).on('line', line => {
      try {
        const reply = JSON.parse(line);
        if (reply.error) this.waiter?.reject(Error(reply.error));
        else this.waiter?.resolve(reply.value);
      } catch (error) { this.waiter?.reject(error); }
    });
  }
  request(action, name, chunk) {
    const next = this.queue.then(async () => {
      if (this.closed || this.ending) throw Error('分片缓存助手已关闭');
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          this.waiter = { resolve, reject };
          timer = setTimeout(() => {
            this.child.kill('SIGKILL');
            reject(Error('分片缓存处理超时'));
          }, 20_000);
          this.child.stdin.cork();
          this.child.stdin.write(JSON.stringify({ action, name, bytes: chunk?.byteLength }) + '\n');
          if (chunk) this.child.stdin.write(chunk);
          this.child.stdin.uncork();
        });
      } finally { clearTimeout(timer); this.waiter = undefined; }
    });
    this.queue = next.catch(() => {});
    return next;
  }
  async close() {
    this.ending = true;
    this.child.stdin.end();
    const deadline = setTimeout(() => this.child.kill('SIGKILL'), 1500);
    try { await this.exited; } finally { clearTimeout(deadline); }
  }
}

class SegmentFetcher {
  constructor(executable, directory, backend) {
    const { origin, cookie } = backend();
    this.child = spawn(executable, ['--download', directory], {
      stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, YYTV_DOWNLOAD_ORIGIN: origin || '', YYTV_DOWNLOAD_COOKIE: cookie || '' },
    });
    this.pending = new Map();
    this.nextId = 0;
    this.child.on('error', () => this.fail('分片下载助手无法启动'));
    this.child.stdin.on('error', () => this.fail('分片下载助手连接中断'));
    this.exited = new Promise(resolve => this.child.once('close', () => {
      this.settle('分片下载助手已退出');
      resolve();
    }));
    createInterface({ input: this.child.stdout }).on('line', line => {
      try {
        const result = JSON.parse(line);
        if (!Number.isInteger(result.id) || typeof result.ok !== 'boolean') throw Error();
        const handler = this.pending.get(result.id);
        if (!handler) return;
        this.pending.delete(result.id);
        clearTimeout(handler.timer);
        handler.resolve(result);
      } catch { this.fail('分片下载助手返回无效数据'); }
    });
  }
  settle(message, cancelled = false) {
    this.closed = true;
    for (const handler of this.pending.values()) {
      clearTimeout(handler.timer);
      if (cancelled) handler.reject(Error(message));
      else handler.resolve({ ok: false, error: message, retryable: true });
    }
    this.pending.clear();
  }
  fail(message) {
    if (this.closed) return;
    this.settle(message);
    this.child.kill('SIGKILL');
  }
  request(name, options) {
    if (this.closed) return Promise.reject(Error('分片下载助手已关闭'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail('分片下载助手响应超时'), 20_000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ ...options, name, id }) + '\n');
    });
  }
  async close() {
    this.settle('分片下载已停止', true);
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 1500);
    try { await this.exited; } finally { clearTimeout(timer); }
  }
}

class DownloadSegments {
  constructor(root, executable, saves, fetcher, backend) {
    this.root = root;
    this.executable = executable;
    this.saves = saves;
    this.fetcher = fetcher;
    this.backend = backend;
    this.sessions = new Map();
  }
  async request(saveId, action, name, chunk) {
    if (action === 'open') {
      if (typeof name !== 'string' || !taskPattern.test(name) || !this.saves.isOpen(saveId)) throw Error('下载任务无效');
      if (this.sessions.has(saveId) || [...this.sessions.values()].some(entry => entry.task === name)) throw Error('分片缓存已在使用');
      const entry = { task: name, ready: this.open(name) };
      this.sessions.set(saveId, entry);
      try { return await (await entry.ready).request('list'); }
      catch (error) { await this.close(saveId); throw error; }
    }
    if (action === 'close') return this.close(saveId);
    const session = this.sessions.get(saveId);
    if (action === 'cancel-fetches') {
      if (session) {
        session.cancelled = true;
        await session.fetches?.close();
      }
      return;
    }
    if (!session || typeof name !== 'string' || !namePattern.test(name)) throw Error('无效的下载分片');
    const worker = await session.ready;
    if (action === 'fetch') {
      if (!this.fetcher) return undefined;
      const validUrl = url => typeof url === 'string' && url.length > 0 && url.length <= 16384 &&
        /^(?:https?:\/\/|\/api\/proxy(?:\/|\?url=))/.test(url);
      if (!validUrl(chunk?.url) || typeof chunk.fresh !== 'boolean' || (chunk.encryption &&
        (!validUrl(chunk.encryption.url) || !/^[a-f0-9]{32}$/.test(chunk.encryption.iv)))) throw Error('无效的分片下载参数');
      if (session.fetches?.closed) await session.fetches.exited;
      if (session.cancelled || session.closing) throw Error('分片下载已停止');
      if (!session.fetches || session.fetches.closed) session.fetches = new SegmentFetcher(this.fetcher, worker.directory, this.backend);
      return session.fetches.request(name, { url: chunk.url, fresh: chunk.fresh,
        encryption: chunk.encryption && { url: chunk.encryption.url, iv: chunk.encryption.iv } });
    }
    if (action === 'copy') {
      const start = await worker.request('check', name);
      if (!start) return false;
      for await (const data of createReadStream(path.join(worker.directory, name + '.seg'), { start, highWaterMark: 256 * 1024 })) {
        await this.saves.write(saveId, data);
      }
      return true;
    }
    if (!['begin', 'append', 'commit', 'discard'].includes(action) ||
        (action === 'append' ? !(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength > 1024 * 1024 : chunk !== undefined)) {
      throw Error('分片缓存操作无效');
    }
    return worker.request(action, name, chunk);
  }
  async open(task) {
    await fs.mkdir(this.root, { mode: 0o700, recursive: true });
    const directory = path.join(await fs.realpath(this.root), task);
    await fs.mkdir(directory, { mode: 0o700, recursive: true });
    if (await fs.realpath(directory) !== directory) throw Error('分片缓存目录不可用');
    return new SegmentWorker(this.executable, directory);
  }
  async close(saveId) {
    const entry = this.sessions.get(saveId);
    if (!entry) return;
    if (!entry.closing) entry.closing = (async () => {
      try { await entry.fetches?.close(); await (await entry.ready).close(); } catch {}
      finally { this.sessions.delete(saveId); }
    })();
    await entry.closing;
  }
  async closeAll() {
    await Promise.all([...this.sessions.keys()].map(id => this.close(id)));
  }
  async clear(task) {
    if (typeof task !== 'string' || !taskPattern.test(task) || [...this.sessions.values()].some(entry => entry.task === task)) return;
    const root = await fs.realpath(this.root).catch(() => '');
    if (!root) return;
    const directory = path.join(root, task);
    if (await fs.realpath(directory).catch(() => '') === directory) await fs.rm(directory, { recursive: true, force: true });
  }
}
module.exports = { DownloadSegments };
