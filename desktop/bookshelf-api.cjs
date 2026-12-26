const http = require('node:http');
const { open, readFile } = require('node:fs/promises');
const { once } = require('node:events');
const { atomicJSON } = require('./updater.cjs');
const { constants } = require('node:fs');

const HOST = '127.0.0.1';
const PORT = 19392;
const MAX_CHAPTER = 8 * 1024 * 1024;
const unavailable = {
  unbound: '尚未选择阅读版本，请在 YYTV 中为这本书选择阅读来源',
  missing: '原书源已移除且没有对应的本地内容，请在 YYTV 中换源',
  disabled: '书源已停用且没有对应的本地内容，请在 YYTV 中启用书源',
};
const errors = {
  400: '请求参数无效', 403: '仅允许本机程序访问', 404: '未找到书架小说或章节',
  405: '仅支持 GET', 413: '章节过大', 429: '请求过多，请稍后重试',
  502: '书源暂不可用，请在 YYTV 检查书源或登录状态', 503: '图书馆暂未就绪或没有可用书源',
};

function startBookshelfApi(read, log = () => {}, port = PORT) {
  let active = 0;
  const server = http.createServer({ headersTimeout: 5000, requestTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    const send = (status, data) => {
      const text = typeof data === 'string' && status === 200;
      res.writeHead(status, { 'Content-Type': (text ? 'text/plain' : 'application/json') + '; charset=utf-8' });
      const body = status === 409 ? { reason: data, error: unavailable[data] } : status === 200 ? data : { error: errors[status] };
      res.end(text ? data : JSON.stringify(body));
    };
    const headers = req.headers;
    if (req.socket.remoteAddress !== HOST || headers.host !== HOST + ':' + req.socket.localPort ||
        Object.keys(headers).some(k => ['origin', 'referer', 'forwarded', 'upgrade'].includes(k) ||
          (k.startsWith('sec-fetch-') && k !== 'sec-fetch-mode') || k.startsWith('x-forwarded-'))) return send(403);
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(405); }
    if (headers['transfer-encoding'] || Number(headers['content-length'] || 0)) return send(400);
    const [path, query] = req.url.split(/\?(.*)/s);
    const match = /^\/api\/bookshelf(?:\/([A-Za-z0-9_-]{1,128})(?:\/(chapters)(?:\/(0|[1-9]\d{0,5}))?)?)?$/.exec(path);
    if (!match) return send(404);
    const [, id, chapters, index] = match;
    if (query && (index === undefined || !['format=text', 'format=json'].includes(query))) return send(400);
    if (active >= 4) return send(429);
    active++;
    try {
      const part = !id ? 'list' : !chapters ? 'detail' : index === undefined ? 'chapters' : 'content';
      const result = await read({ part: 'local-bookshelf', action: part, id, index: index === undefined ? undefined : Number(index) });
      if (result?.status === 409 && Object.hasOwn(unavailable, result.reason)) return send(409, result.reason);
      if (result?.status !== 200) return send(Object.hasOwn(errors, result?.status) ? result.status : 503);
      if (part === 'content' && Buffer.byteLength(result.data.content) > MAX_CHAPTER) return send(413);
      send(200, query === 'format=text' ? result.data.content : result.data);
    } catch { if (!res.headersSent) send(503); }
    finally { active--; }
  });
  server.maxConnections = 32;
  server.on('error', error => log('Bookshelf API unavailable: ' + error.code));
  server.listen(port, HOST);
  return server;
}

// MCP and direct local reads share one listener. A port override never grants access.
class BookshelfService {
  pending = Promise.resolve();
  enabled = false;
  closed = false;

  constructor({ configPath, read, log = () => {}, port = process.env.YYTV_BOOKSHELF_PORT }) {
    this.configPath = configPath;
    this.read = read;
    this.log = log;
    this.port = port === undefined ? PORT : /^\d{1,5}$/.test(port) && +port >= 1024 && +port <= 65535 ? Number(port) : null;
  }

  async initialize() {
    try {
      this.enabled = JSON.parse(await readFile(this.configPath, 'utf8'))?.enabled === true;
    } catch (error) {
      if (error.code !== 'ENOENT') this.log('MCP settings unavailable, keeping bookshelf closed');
    }
    if (this.enabled && this.port && !this.closed) await this.start();
  }

  async start() {
    try {
      const server = startBookshelfApi(this.read, this.log, this.port);
      await once(server, 'listening');
      this.server = server;
      if (this.closed) this.stop();
      this.error = undefined;
    } catch (error) {
      this.error = error.code === 'EADDRINUSE' ? '书架端口已被占用，请释放端口后重新开启。' : '本机书架服务启动失败，请稍后重试。';
    }
  }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
  }

  status() {
    return { enabled: this.enabled, port: this.server?.address()?.port ?? null,
      error: this.port ? this.error : '本次启动已通过环境变量停用书架服务。' };
  }

  setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('MCP 开关参数无效');
    this.pending = this.pending.then(async () => {
      if (this.closed || (enabled && !this.port)) return this.status();
      if (!enabled) this.stop();
      else if (!this.server) {
        await this.start();
        if (!this.server) return this.status();
      }
      try {
        await atomicJSON(this.configPath, { enabled });
        this.enabled = enabled;
        this.error = undefined;
      } catch {
        this.stop();
        this.error = '服务已停止，但设置未保存。请检查资料目录权限后重试。';
      }
      return this.status();
    });
    return this.pending;
  }

  close() {
    this.closed = true;
    this.stop();
    return this.pending;
  }
}

// Existing TXT exports contain a BOM, book metadata, then title/body pairs.
// Read only files registered by the native save dialog, never a caller-supplied path.
async function downloadedChapter(files, { receipt, bytes, name, author, titles, position }) {
  if (!files || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 64 * 1024 * 1024 ||
      !Array.isArray(titles) || titles.length > 50000 || !Number.isInteger(position) || position < 0 || position >= titles.length) return;
  const destination = await files.destination(receipt);
  const file = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== bytes) return;
    const header = Buffer.from('\uFEFF' + name + '\r\n' + author + '\r\n\r\n' + titles[0] + '\r\n\r\n');
    let buffer = Buffer.alloc(0), chapter = 0, started = false;
    const boundary = i => Buffer.from('\r\n\r\n' + titles[i] + '\r\n\r\n');
    let marker = boundary(1);
    for await (const chunk of file.createReadStream({ autoClose: false, end: bytes - 1 })) {
      buffer = Buffer.concat([buffer, chunk]);
      if (!started) {
        if (buffer.length < header.length) continue;
        if (!buffer.subarray(0, header.length).equals(header)) return;
        buffer = buffer.subarray(header.length);
        started = true;
      }
      while (chapter + 1 < titles.length) {
        const end = buffer.indexOf(marker);
        if (end < 0) break;
        if (chapter === position) return buffer.toString('utf8', 0, end).replace(/\r\n/g, '\n');
        buffer = buffer.subarray(end + marker.length);
        marker = boundary(++chapter + 1);
      }
      if (buffer.length > MAX_CHAPTER) return;
    }
    if (started && chapter === position && position === titles.length - 1 && buffer.subarray(-4).toString() === '\r\n\r\n')
      return buffer.subarray(0, -4).toString('utf8').replace(/\r\n/g, '\n');
  } finally { await file.close(); }
}

module.exports = { BookshelfService, startBookshelfApi, downloadedChapter };
