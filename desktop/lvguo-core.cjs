const fs = require('node:fs/promises');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { Readable } = require('node:stream');

const ID = /^\d{1,30}$/;
const denied = new Set([401, 403, 429]);

function mediaError(status) {
  const text = denied.has(status) ? `短剧来源暂不可用（HTTP ${status}）` : '绿果媒体暂不可用';
  return Object.assign(new Error(text), { mediaStatus: status });
}

function requestMedia(url, token, method, range, signal) {
  return new Promise((resolve, reject) => {
    const headers = { 'x-yytv-media-token': token };
    if (range) headers.range = range;
    const request = http.get(url, { method, agent: false, headers, signal }, resolve);
    request.once('error', reject);
    request.setTimeout(30_000, () => request.destroy(mediaError()));
  });
}

class LvguoCore {
  constructor(binary, directory) {
    this.binary = binary;
    this.directory = directory;
    this.nextId = 0;
    this.retryAt = 0;
    this.child = null;
    this.opening = null;
    this.closed = false;
  }

  async start() {
    if (this.closed || Date.now() < this.retryAt) throw mediaError();
    if (!this.opening) {
      this.opening = this.open().catch(error => {
        this.retryAt = Date.now() + 30_000;
        this.opening = null;
        throw error;
      });
    }
    return this.opening;
  }

  async open() {
    await fs.access(this.binary);
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (this.closed) throw mediaError();
    return new Promise((resolve, reject) => {
      const token = randomBytes(32).toString('hex');
      const subprocess = spawn(this.binary, [this.directory], {
        stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, YYTV_LVGUO_MEDIA_TOKEN: token },
      });
      const child = { process: subprocess, token, calls: new Map(), origin: null };
      this.child = child;
      const lines = createInterface({ input: subprocess.stdout, terminal: false });
      const fail = () => {
        if (this.child !== child) return;
        clearTimeout(timeout);
        lines.close();
        this.child = this.opening = null;
        this.retryAt = Date.now() + 30_000;
        const error = mediaError();
        reject(error);
        for (const { reject: rejectCall } of child.calls.values()) rejectCall(error);
        subprocess.kill();
      };
      const timeout = setTimeout(fail, 2000);
      subprocess.once('error', fail);
      subprocess.once('exit', fail);
      subprocess.stdin.on('error', fail);
      lines.on('line', line => {
        let body;
        try { body = JSON.parse(line); } catch { fail(); return; }
        if (!child.origin) {
          const url = typeof body?.media === 'string' && URL.parse(body.media);
          if (!body?.ready || body.abi !== 1 || !url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
              || !url.port || url.href !== url.origin + '/') { fail(); return; }
          clearTimeout(timeout);
          child.origin = url.origin;
          resolve(child);
          return;
        }
        const pending = child.calls.get(body?.requestId);
        if (body?.ok === true) pending?.resolve(body.data);
        else pending?.reject(mediaError(body?.status));
      });
    });
  }

  async call(action, params, signal) {
    signal.throwIfAborted();
    const child = await this.start();
    signal.throwIfAborted();
    if (child !== this.child || child.calls.size >= 16) throw mediaError();
    const requestId = ++this.nextId;
    let cancel;
    try {
      const data = await new Promise((resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        child.calls.set(requestId, { resolve, reject });
        child.process.stdin.write(JSON.stringify({ requestId, action, params }) + '\n');
      });
      return { child, data };
    } finally {
      child.calls.delete(requestId);
      signal.removeEventListener('abort', cancel);
    }
  }

  async directoryFor(id, { deadline = 0 } = {}) {
    if (!ID.test(id)) return null;
    const limit = deadline ? Math.min(3200, deadline - Date.now() - 1000) : 3200;
    if (limit <= 0) return null;
    const { data } = await this.call('detail', { id }, AbortSignal.timeout(limit));
    return data;
  }

  async prepare(id, quality, signal, { fresh = false, prefetch = false } = {}) {
    if (!ID.test(id)) return null;
    const lookup = AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    const { child, data } = await this.call('play', { id, quality, fresh, prefetch }, lookup);
    const url = typeof data?.url === 'string' && URL.parse(data.url);
    const codec = /^(h264|avc1?|h265|hevc|hvc1|hev1)$/i.exec(data?.codec)?.[0]?.toLowerCase();
    if (!url || url.origin !== child.origin || url.pathname !== `/media/${id}.mp4` || url.username || url.password
        || url.hash || !codec || !Number.isInteger(data.shortSide) || data.shortSide <= 0) throw mediaError();
    const response = await requestMedia(url, child.token, 'HEAD', 'bytes=0-0', lookup);
    response.resume();
    const size = Number(/^bytes 0-0\/(\d+)$/.exec(response.headers['content-range'])?.[1]);
    if (response.statusCode !== 206 || !Number.isSafeInteger(size) || size < 1) throw mediaError(response.statusCode);
    return { child, url, size, codec, quality: data.shortSide >= 1080 ? '1080p' : data.shortSide >= 720 ? '720p' : 'auto' };
  }

  async offline(file, size, method, range, signal, onClose) {
    const { child, data } = await this.call('offline', { file }, AbortSignal.any([signal, AbortSignal.timeout(4000)]));
    const url = typeof data?.url === 'string' && URL.parse(data.url);
    if (!url || url.origin !== child.origin || !/^\/offline\/\d+$/.test(url.pathname)
        || url.search || url.hash || url.username || url.password) throw mediaError();
    return this.stream({ child, url, size }, method, range, signal, onClose);
  }

  async downloadStream(entry, { method = 'GET', headers = {}, signal, cancelToken } = {}) {
    if (entry.child !== this.child) throw mediaError();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    cancelToken?.subscribe(cancel);
    const cleanup = () => cancelToken?.unsubscribe(cancel);
    try {
      const response = await requestMedia(entry.url, entry.child.token, method, headers.Range || headers.range,
        signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
      if (![200, 206].includes(response.statusCode)) {
        response.destroy();
        throw mediaError(response.statusCode);
      }
      response.once('close', cleanup);
      return { status: response.statusCode, headers: response.headers, data: response };
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  async stream(entry, method, range, signal, onClose) {
    if (entry.child !== this.child) throw mediaError();
    const media = await requestMedia(entry.url, entry.child.token, method, range, signal);
    const { statusCode, headers } = media;
    const size = statusCode === 206 ? Number(/\/(\d+)$/.exec(headers['content-range'])?.[1]) : Number(headers['content-length']);
    if (statusCode === 416) {
      media.resume();
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${entry.size}` } });
    }
    if (![200, 206].includes(statusCode) || size !== entry.size || headers['content-type'] !== 'video/mp4') {
      media.destroy();
      throw mediaError(statusCode);
    }
    if (!/^\d+$/.test(headers['content-length'] || '')) {
      media.destroy();
      throw mediaError();
    }
    const result = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Type': 'video/mp4', 'Content-Length': headers['content-length'] };
    if (statusCode === 206) result['Content-Range'] = headers['content-range'];
    if (method === 'HEAD') media.resume();
    else media.once('close', onClose);
    return new Response(method === 'HEAD' ? null : Readable.toWeb(media, {
      strategy: { highWaterMark: 64 * 1024, size: chunk => chunk.byteLength },
    }), { status: statusCode, headers: result });
  }

  stop() {
    this.closed = true;
    const child = this.child;
    if (!child) return Promise.resolve();
    child.stopping ??= new Promise(resolve => {
      const subprocess = child.process;
      const timeout = setTimeout(() => {
        subprocess.kill('SIGKILL');
        resolve();
      }, 750);
      subprocess.once('close', () => { clearTimeout(timeout); resolve(); });
      subprocess.stdin.end();
    });
    return child.stopping;
  }
}

module.exports = { LvguoCore, isLvguoDenied: error => denied.has(error?.mediaStatus) };
