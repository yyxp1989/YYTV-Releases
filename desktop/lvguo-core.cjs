const fs = require('node:fs/promises');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { Readable } = require('node:stream');

const ID = /^\d{1,30}$/;
const SOCIAL_ID = /^\d{6,30}$/;
const MAX_DANMAKU = 3000;
const denied = new Set([401, 403, 429]);

function catalogQuery(value) {
  const query = typeof value === 'string' ? value.trim() : '';
  if (!query || Array.from(query).length > 100) throw new Error('请输入 1 到 100 字的剧名');
  return query;
}

function mediaError(status) {
  const text = denied.has(status) ? `短剧来源暂不可用（HTTP ${status}）` : '绿果媒体暂不可用';
  return Object.assign(new Error(text), { mediaStatus: status });
}

function socialError(label, error) {
  if (error?.mediaStatus === 429) return `${label}请求过于频繁，请稍后重试`;
  if (error?.name === 'TimeoutError') return `${label}加载超时，请重试`;
  return `${label}暂不可用，请稍后重试`;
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
    this.directoryRequests = new Map();
    this.directoryCache = new Map();
    this.danmakuRequests = new Map();
    this.danmakuCache = new Map();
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
        else pending?.reject(body?.timeout === true ? new DOMException('短剧请求超时', 'TimeoutError') : mediaError(body?.status));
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

  async searchCatalog(query, page, { deadline } = {}) {
    const q = catalogQuery(query);
    if (!Number.isInteger(page) || page < 1 || page > 50) throw new Error('无效的短剧搜索页码');
    const limit = deadline ? Math.min(8500, deadline - Date.now()) : 8500;
    if (limit <= 0) throw new DOMException('短剧搜索超时', 'TimeoutError');
    const { data } = await this.call('search', { q, page }, AbortSignal.timeout(limit));
    if (data?.page !== page || !Array.isArray(data.items) || typeof data.more !== 'boolean') throw mediaError();
    return data;
  }

  async suggestCatalog(query) {
    const q = catalogQuery(query);
    const { data } = await this.call('suggest', { q }, AbortSignal.timeout(5500));
    if (!Array.isArray(data?.items) || !Array.isArray(data.series)) throw mediaError();
    const items = [...data.items, ...data.series.map(row => row?.title)];
    return [...new Set(items.filter(row => typeof row === 'string').map(row => row.trim())
      .filter(row => row && row !== q && row.length <= 100))].slice(0, 8);
  }

  async seriesSeasons(id) {
    if (typeof id !== 'string' || !ID.test(id)) return [];
    const { data } = await this.call('seasons', { id }, AbortSignal.timeout(8500));
    if (!Array.isArray(data?.items)) throw mediaError();
    return data.items;
  }

  async creatorsFor(id) {
    if (typeof id !== 'string' || !ID.test(id)) return [];
    const { data } = await this.call('cast.groups', { id }, AbortSignal.timeout(6000));
    if (data?.seriesId !== id || data.listType !== 'creators' || !Array.isArray(data.groups)) return [];
    // The flat items array can also include unrelated popular actors.
    return data.groups.flatMap(group => (Array.isArray(group?.members) ? group.members : []).map(row => ({
      name: row.name, role: row.role || group.role, group: group.role, intro: row.description,
      avatar: row.avatar, userId: row.userId,
    })));
  }

  async directoryFor(id, { deadline = 0, limit = 3200 } = {}) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    if (deadline) limit = Math.min(limit, deadline - Date.now() - 1000);
    if (limit <= 0) return null;
    const cached = this.directoryCache.get(id);
    if (cached?.expires > Date.now()) return cached.data;
    let pending = this.directoryRequests.get(id);
    if (!pending) {
      pending = this.call('detail', { id }, AbortSignal.timeout(5500)).then(({ data }) => {
        if (data?.id !== id) throw mediaError();
        if (!this.closed && Array.isArray(data.episodes) && data.episodes.length &&
            !(data.count > data.episodes.length)) {
          this.directoryCache.delete(id);
          this.directoryCache.set(id, { data, expires: Date.now() + 30_000 });
          if (this.directoryCache.size > 24) this.directoryCache.delete(this.directoryCache.keys().next().value);
        }
        return data;
      }).finally(() => this.directoryRequests.delete(id));
      this.directoryRequests.set(id, pending);
    }
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DOMException('短剧目录请求超时', 'TimeoutError')), limit);
    });
    try { return await Promise.race([pending, timeout]); }
    finally { clearTimeout(timer); }
  }

  async episodeComments(options) {
    const { seriesId, episodeId, cursor = null } = options ?? {};
    const result = { series_id: seriesId, episode_id: episodeId, items: [], next_cursor: null, has_more: false };
    if (typeof seriesId !== 'string' || typeof episodeId !== 'string' ||
        !SOCIAL_ID.test(seriesId) || !SOCIAL_ID.test(episodeId) ||
        (cursor !== null && (typeof cursor !== 'string' || Buffer.byteLength(cursor) > 4096))) {
      return { ...result, success: false, error: '评论请求参数无效' };
    }
    try {
      const { data } = await this.call('comments', { id: seriesId, vid: episodeId, cursor: cursor ?? '' }, AbortSignal.timeout(10_000));
      if (!Array.isArray(data?.items)) throw Error();
      const next = typeof data.cursor === 'string' && data.cursor && Buffer.byteLength(data.cursor) <= 4096 &&
        data.cursor !== cursor ? data.cursor : null;
      return {
        ...result, success: true,
        items: data.items.flatMap(row => typeof row?.id === 'string' && typeof row.text === 'string' && row.text.trim()
          ? [{ id: row.id, content: row.text }] : []),
        total: Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null,
        next_cursor: next, has_more: data.has_more === true && next !== null,
      };
    } catch (error) {
      return { ...result, success: false, error: socialError('评论', error) };
    }
  }

  async episodeDanmaku(options) {
    const { seriesId, vid, fresh = false, limit = MAX_DANMAKU } = options ?? {};
    const empty = { series_id: seriesId, episode_id: vid, items: [], source: 'official' };
    if (typeof seriesId !== 'string' || typeof vid !== 'string' || !SOCIAL_ID.test(seriesId) || !SOCIAL_ID.test(vid) ||
        !Number.isInteger(limit) || limit < 1 || limit > MAX_DANMAKU) {
      return { ...empty, success: false, error: '弹幕请求参数无效' };
    }
    const key = `${seriesId}:${vid}`;
    const cached = this.danmakuCache.get(key);
    if (fresh) this.danmakuCache.delete(key);
    let pending = this.danmakuRequests.get(key);
    if (!pending && (fresh || !cached || cached.expires <= Date.now())) {
      pending = this.loadDanmaku(seriesId, vid, empty).then(result => {
        if (!this.closed && result.success) {
          this.danmakuCache.delete(key);
          this.danmakuCache.set(key, { expires: Date.now() + 5 * 60_000, result });
          if (this.danmakuCache.size > 16) this.danmakuCache.delete(this.danmakuCache.keys().next().value);
        }
        return result;
      }).finally(() => this.danmakuRequests.delete(key));
      this.danmakuRequests.set(key, pending);
    }
    const result = pending ? await pending : cached.result;
    return { ...result, items: result.items.slice(0, limit), truncated: result.truncated || result.items.length > limit };
  }

  async loadDanmaku(seriesId, vid, empty) {
    try {
      const { data } = await this.call('danmaku', { id: seriesId, vid }, AbortSignal.timeout(22_000));
      if (!Array.isArray(data?.items)) throw Error();
      const partial = data.partial === true;
      return {
        ...empty, success: !partial, partial, truncated: data.truncated === true,
        total: Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null,
        ...(partial && { error: '已保留部分弹幕，可重试继续加载' }),
        items: data.items.flatMap(row => {
          if (!row || typeof row.text !== 'string' || !row.text.trim() ||
              !Number.isSafeInteger(row.offsetMs) || row.offsetMs < 0) return [];
          return [{ time: row.offsetMs / 1000, text: row.text,
            color: /^#[\da-f]{6}$/i.test(row.color) ? row.color : '#FFFFFF',
            mode: ['top', 'bottom'].includes(row.mode) ? row.mode : 'scroll' }];
        }),
      };
    } catch (error) {
      return { ...empty, success: false, error: socialError('弹幕', error) };
    }
  }

  async prepare(id, quality, signal, { fresh = false, prefetch = false, exact720 = false, exact1080 = false, codec: preferredCodec } = {}) {
    if (!ID.test(id)) return null;
    const lookup = AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    const { child, data } = await this.call('play', { id, quality, fresh, prefetch, exact720, exact1080, codec: preferredCodec }, lookup);
    const url = typeof data?.url === 'string' && URL.parse(data.url);
    const codec = /^(h264|avc1?|h265|hevc|hvc1|hev1)$/i.exec(data?.codec)?.[0]?.toLowerCase();
    if (!url || url.origin !== child.origin || url.pathname !== `/media/${id}.mp4` || url.username || url.password
        || url.hash || !codec || !Number.isInteger(data.shortSide) || data.shortSide <= 0) throw mediaError();
    if ((exact720 && data.shortSide !== 720) || (exact1080 && data.shortSide !== 1080)) throw new Error('所选清晰度暂无可用片源');
    const response = await requestMedia(url, child.token, 'HEAD', 'bytes=0-0', lookup);
    response.resume();
    const size = Number(/^bytes 0-0\/(\d+)$/.exec(response.headers['content-range'])?.[1]);
    if (response.statusCode !== 206 || !Number.isSafeInteger(size) || size < 1) throw mediaError(response.statusCode);
    return { child, url, size, codec, quality: data.shortSide === 1080 ? '1080p' : data.shortSide === 720 ? '720p' : 'auto' };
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
    this.directoryCache.clear();
    this.danmakuCache.clear();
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
