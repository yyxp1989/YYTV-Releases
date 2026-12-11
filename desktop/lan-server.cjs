const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const categoryLabels = require('./lan-categories.json');
const vodKinds = ['movie', 'tv', 'anime'];
const defaultCategories = [...vodKinds, 'library'];
function categoriesFor(config) {
  return config.categories ?? [...defaultCategories, ...(config.showAdultPage ? ['adult'] : [])];
}
function routeCategory(pathname, params) {
  if (pathname === '/adult' || pathname.startsWith('/api/hg/') || pathname.startsWith('/api/lan/h-library') ||
      pathname === '/api/adult-rankings' || pathname === '/api/adult-metadata') return 'adult';
  if (pathname === '/library' || pathname.startsWith('/library/') || pathname === '/api/books' || pathname === '/api/lan/reading' ||
      pathname.startsWith('/api/books/')) return 'library';
  if (pathname === '/short-drama') return 'short';
  if (pathname.startsWith('/anime/') || ['/api/recommend/calendar', '/api/recommend/anime-ranking', '/api/recommend/monthly-anime'].includes(pathname)) return 'anime';
  if (pathname === '/movie/discover') return 'movie';
  if (pathname === '/tv/discover') return 'tv';
  if (['/', '/watch', '/api/detail', '/api/recommend', '/api/recommend/featured', '/api/recommend/discovery'].includes(pathname)) {
    const kind = params.get('kind');
    if (vodKinds.includes(kind) || kind === 'adult') return kind;
  }
}

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'yytv_lan_session';
const TTL = 30 * 24 * 60 * 60 * 1000;
const HOP_HEADERS = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function isLanAddress(value) {
  const ip = String(value || '').replace(/^::ffff:/i, '');
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return false;
  const [a, b, c, d] = ip.split('.').map(Number);
  return [a, b, c, d].every(n => n <= 255) && (a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127));
}
function lanAddresses(interfaces = os.networkInterfaces()) {
  return [...new Set(Object.values(interfaces).flat().filter(item => item && !item.internal && (item.family === 'IPv4' || item.family === 4) && isLanAddress(item.address)).map(item => item.address))];
}
function validateOptions(options) {
  if (!options || typeof options !== 'object' || !Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw new Error('端口须为 1024—65535 的整数');
  if (typeof options.autoStart !== 'boolean') throw new Error('自动启用设置无效');
  if (options.showAdultPage !== undefined && typeof options.showAdultPage !== 'boolean') throw new Error('H 分页显示设置无效');
  const { categories } = options;
  if (categories !== undefined && (!Array.isArray(categories) || categories.length > Object.keys(categoryLabels).length ||
      categories.some(category => typeof category !== 'string' || !Object.hasOwn(categoryLabels, category)) ||
      new Set(categories).size !== categories.length)) throw new Error('网页栏目设置无效');
  if (options.password !== undefined && (typeof options.password !== 'string' || (options.password && (options.password.length < 4 || !options.password.trim())) || options.password.length > 128 || /[\x00-\x1f\x7f]/.test(options.password))) throw new Error('访问密码须为 4—128 个字符，或留空关闭密码');
  return { port: options.port, autoStart: options.autoStart, password: options.password,
    ...(categories !== undefined ? { categories: Object.keys(categoryLabels).filter(category => categories.includes(category)) } : {}),
    ...(options.showAdultPage !== undefined ? { showAdultPage: options.showAdultPage } : {}) };
}
function safeEqual(a, b) { const left = Buffer.from(a), right = Buffer.from(b); return left.length === right.length && crypto.timingSafeEqual(left, right); }
function tokenFor(config, now = Date.now()) { const expiry = String(now + TTL); return `${expiry}.${crypto.createHmac('sha256', config.secret).update(expiry).digest('hex')}`; }
function authorized(cookie, config) {
  if (!config.password) return true;
  const raw = String(cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  if (!raw || !/^\d{13}\.[a-f0-9]{64}$/.test(raw)) return false;
  const [expiry, sig] = raw.split('.');
  return Number(expiry) > Date.now() && Number(expiry) <= Date.now() + TTL && safeEqual(sig, crypto.createHmac('sha256', config.secret).update(expiry).digest('hex'));
}
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function readJson(req, limit) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('请求内容过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function readLogin(req) {
  const value = await readJson(req, 4096);
  if (!value || typeof value.password !== 'string' || value.password.length > 128) throw new Error('密码格式无效');
  return value.password;
}
function publicPath(pathname) {
  return ['/', '/watch', '/live', '/about', '/following', '/adult', '/movie/discover', '/tv/discover', '/favicon.ico', '/manifest.webmanifest', '/robots.txt'].includes(pathname) || pathname.startsWith('/_next/static/') || pathname.startsWith('/icons/');
}
async function portInUse(port, addresses) {
  // macOS may allow a wildcard bind beside an existing specific-address listener.
  const checks = await Promise.all(['127.0.0.1', ...addresses].map(host => new Promise(resolve => {
    const socket = net.connect({ host, port });
    const finish = used => { socket.destroy(); resolve(used); };
    socket.once('connect', () => finish(true)); socket.once('error', () => finish(false)); socket.setTimeout(500, () => finish(false));
  })));
  return checks.some(Boolean);
}

class LanServer {
  constructor({ configPath, backend, sharedData, log = () => {}, interfaces = () => os.networkInterfaces() }) {
    this.configPath = configPath; this.backend = backend; this.sharedData = sharedData; this.log = log; this.interfaces = interfaces;
    this.config = { port: 8080, autoStart: false, secret: crypto.randomBytes(32).toString('hex') };
    this.server = null; this.error = ''; this.queue = Promise.resolve(); this.attempts = new Map(); this.authActive = 0;
  }
  serialize(fn) { const task = this.queue.then(fn, fn); this.queue = task.catch(() => {}); return task; }
  status() {
    return { running: !!this.server?.listening, port: this.config.port, autoStart: this.config.autoStart, passwordRequired: !!this.config.password, categories: categoriesFor(this.config), showAdultPage: categoriesFor(this.config).includes('adult'), urls: this.server?.listening ? lanAddresses(this.interfaces()).map(ip => `http://${ip}:${this.config.port}`) : [], localUrl: this.server?.listening ? `http://127.0.0.1:${this.config.port}` : '', error: this.error };
  }
  async initialize() {
    try {
      const saved = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      validateOptions({ port: saved.port, autoStart: saved.autoStart, showAdultPage: saved.showAdultPage, categories: saved.categories });
      if (!/^[a-f0-9]{64}$/.test(saved.secret || '') || (saved.password && (!/^[a-f0-9]{32}$/.test(saved.password.salt || '') || !/^[a-f0-9]{128}$/.test(saved.password.digest || '')))) throw new Error('服务器配置文件无效，请重新保存设置');
      this.config = { port: saved.port, autoStart: saved.autoStart, categories: categoriesFor(saved), showAdultPage: categoriesFor(saved).includes('adult'), secret: saved.secret, password: saved.password || undefined };
      if (this.config.autoStart) await this.start();
    } catch (error) { if (error.code !== 'ENOENT') { this.error = error.message; this.log(`LAN startup: ${error.message}`); } }
    return this.status();
  }
  async nextConfig(options) {
    const clean = validateOptions(options), next = { ...this.config, port: clean.port, autoStart: clean.autoStart };
    next.categories = clean.categories ?? (clean.showAdultPage === undefined ? categoriesFor(next)
      : [...categoriesFor(next).filter(category => category !== 'adult'), ...(clean.showAdultPage ? ['adult'] : [])]);
    next.showAdultPage = next.categories.includes('adult');
    if (clean.password !== undefined) {
      next.secret = crypto.randomBytes(32).toString('hex');
      const salt = crypto.randomBytes(16).toString('hex');
      next.password = clean.password ? { salt, digest: (await scrypt(clean.password, salt, 64)).toString('hex') } : undefined;
    }
    return next;
  }
  async persist(config) {
    await fs.mkdir(path.dirname(this.configPath), { recursive: true, mode: 0o700 });
    const temporary = this.configPath + '.tmp';
    await fs.writeFile(temporary, JSON.stringify({ version: 1, ...config }, null, 2), { mode: 0o600 });
    await fs.rename(temporary, this.configPath);
  }
  save(options) { return this.serialize(async () => {
    if (this.server) throw new Error('请先停止服务器再修改设置');
    const next = await this.nextConfig(options); await this.persist(next); this.config = next; this.error = ''; return this.status();
  }); }
  start(options) { return this.serialize(async () => {
    if (this.server?.listening) return this.status();
    const next = options ? await this.nextConfig(options) : this.config;
    const server = http.createServer((req, res) => { this.handle(req, res, next).catch(() => { if (!res.headersSent) json(res, 502, { error: '本地服务暂不可用，请稍后重试' }); else res.destroy(); }); });
    server.requestTimeout = 120000; server.headersTimeout = 15000;
    try {
      if (await portInUse(next.port, lanAddresses(this.interfaces()))) throw Object.assign(new Error('Port occupied'), { code: 'EADDRINUSE' });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(next.port, '0.0.0.0', () => { server.removeListener('error', reject); resolve(); }); });
      await this.persist(next);
    } catch (error) {
      server.closeAllConnections(); await new Promise(resolve => server.close(() => resolve()));
      this.error = error.code === 'EADDRINUSE' ? `端口 ${next.port} 已被占用，请换一个端口` : error.code === 'EACCES' ? '没有权限使用此端口，请更换端口' : '服务器未能启用，请检查配置后重试';
      throw new Error(this.error);
    }
    this.config = next; this.server = server; this.error = ''; this.attempts.clear();
    server.on('error', error => { this.error = '局域网服务发生错误，请停止后重新启用'; this.log(`LAN server error: ${error.code || 'unknown'}`); });
    this.log(`LAN server started on port ${next.port}`); return this.status();
  }); }
  stop() { return this.serialize(async () => {
    const server = this.server; this.server = null;
    if (server) { const closed = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closed; this.log('LAN server stopped'); }
    this.error = ''; return this.status();
  }); }
  async handle(req, res, config) {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Cross-Origin-Resource-Policy', 'same-origin'); res.setHeader('X-Frame-Options', 'DENY');
    if (!isLanAddress(req.socket.remoteAddress)) return json(res, 403, { error: '仅支持局域网访问' });
    if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\\x00-\x1f]/.test(req.url)) return json(res, 400, { error: '请求地址无效' });
    let host, url, pathname;
    try {
      host = new URL(`http://${req.headers.host}`); url = new URL(req.url, host); pathname = decodeURIComponent(url.pathname).replace(/\/$/, '') || '/';
      if (host.port !== String(config.port) || !['127.0.0.1', 'localhost', ...lanAddresses(this.interfaces())].includes(host.hostname) || /[\\\x00-\x1f]/.test(pathname) || pathname.split('/').includes('..')) throw new Error();
    } catch { return json(res, 400, { error: '请使用 App 中显示的局域网地址访问' }); }
    if ((req.headers.origin && req.headers.origin !== host.origin) || (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')) return json(res, 403, { error: '请从服务器页面发起操作' });
    const verified = authorized(req.headers.cookie, config);
    if (pathname === '/api/auth') {
      if (req.method === 'GET') return json(res, 200, { success: true, verified });
      if (req.method === 'DELETE') { res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`); return json(res, 200, { success: true }); }
      if (req.method !== 'POST') return json(res, 405, { error: '不支持此请求方式' });
      const ip = req.socket.remoteAddress, now = Date.now();
      for (const [key, attempt] of this.attempts) if (now > attempt.until) this.attempts.delete(key);
      const attempt = this.attempts.get(ip) || { count: 0, until: now + 600000 }; this.attempts.set(ip, attempt);
      if (attempt.count++ >= 10 || this.authActive >= 2) return json(res, 429, { error: '尝试次数过多，请稍后再试' });
      this.authActive++;
      try {
        const password = await readLogin(req);
        if (config.password && !safeEqual((await scrypt(password, config.password.salt, 64)).toString('hex'), config.password.digest)) return json(res, 401, { error: '密码错误' });
        this.attempts.delete(ip);
        res.setHeader('Set-Cookie', `${COOKIE}=${tokenFor(config)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TTL / 1000}`);
        return json(res, 200, { success: true });
      } catch { return json(res, 400, { error: '请求格式错误' }); }
      finally { this.authActive--; }
    }
    if (pathname === '/api/books/login') return json(res, 403, { error: '网站登录仅供本机 App 使用' });
    const backend = this.backend();
    if (!backend?.origin || !backend.cookie) return json(res, 503, { error: 'YYTV 本地服务尚未就绪' });
    const categories = categoriesFor(config);
    if (pathname === '/api/status') {
      if (req.method !== 'GET') return json(res, 405, { error: '不支持此请求方式' });
      const response = await fetch(backend.origin + '/api/status', { headers: { cookie: backend.cookie }, signal: AbortSignal.timeout(5000) });
      if (!response.ok) return json(res, 503, { error: 'YYTV 本地服务暂不可用' });
      return json(res, 200, { ...await response.json(), passwordRequired: true, verified, lanAccess: true, lanAdultPageEnabled: categories.includes('adult'), lanCategories: categories });
    }
    if (!verified && (!['GET', 'HEAD'].includes(req.method) || !publicPath(pathname))) return json(res, 401, { error: '请输入访问密码' });
    const category = routeCategory(pathname, url.searchParams);
    if (category && !categories.includes(category)) return json(res, 404, { error: '该栏目未在局域网服务器启用' });
    if (category === 'short') {
      if (!verified) return json(res, 401, { error: '请输入访问密码' });
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: '不支持此请求方式' });
      res.writeHead(302, { Location: 'https://hongguoduanju.com/', 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (pathname === '/api/lan/reading') {
      if (!['GET', 'POST'].includes(req.method)) return json(res, 405, { error: '不支持此请求方式' });
      let request = { part: 'reading' };
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: '请求格式无效' });
        try { request = { part: 'reading-change', change: await readJson(req, 128 * 1024) }; }
        catch { return json(res, 400, { error: '图书馆操作格式无效' }); }
      }
      try {
        const reading = await this.sharedData?.(request);
        if (reading) return json(res, reading.error ? 400 : 200, reading);
      } catch { /* The Mac window may be unlocking or reloading. */ }
      return json(res, 503, { error: '暂时无法读取 Mac 上的图书馆，请重试' });
    }
    if (pathname === '/api/lan/vod-sources') {
      if (req.method !== 'GET') return json(res, 405, { error: '不支持此请求方式' });
      try {
        const snapshot = await this.sharedData?.({ part: 'vod-sources' });
        if (snapshot) return json(res, 200, {
          sources: snapshot.sources.flatMap(source => {
            const scoped = vodKinds.filter(kind => categories.includes(kind) && (!source.scope || source.scope === kind)
              && (!source.vodKinds || source.vodKinds.includes(kind)));
            return scoped.length ? [{ ...source, vodKinds: scoped }] : [];
          }),
        });
      } catch { /* The desktop may still be loading its source settings. */ }
      return json(res, 503, { error: '暂时无法读取 Mac 上的点播源，请重试' });
    }
    if (['/api/lan/h-library', '/api/lan/h-library/catalog', '/api/lan/h-library/history'].includes(pathname)) {
      const part = pathname === '/api/lan/h-library/catalog' ? 'catalog' : pathname === '/api/lan/h-library/history' ? 'history' : 'library';
      if (part === 'catalog' && req.method !== 'GET' || part === 'history' && req.method !== 'POST') {
        return json(res, 405, { error: '不支持此请求方式' });
      }
      let change;
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: '请求格式无效' });
        try {
          change = await readJson(req, 128 * 1024);
          if (part === 'history') {
            const id = change?.entry?.id ?? change?.remove;
            if (typeof id !== 'string' || id.length > 4608 || !!change.entry === !!change.remove) throw new Error();
          } else if (!change?.item || typeof change.selected !== 'boolean' || !Array.isArray(change.ids) ||
            !change.ids.length || change.ids.length > 32 || !['short', 'movie', 'anime'].includes(change.section) ||
            change.ids.some(id => typeof id !== 'string' || id.length > 4608)) throw new Error();
        } catch { return json(res, 400, { error: 'H 资料请求无效' }); }
      } else if (req.method !== 'GET') return json(res, 405, { error: '不支持此请求方式' });
      try {
        const library = await this.sharedData?.({ part, change });
        if (library) return json(res, 200, library);
      } catch { /* Preserve the current browser view until the desktop can respond. */ }
      return json(res, 503, { error: '暂时无法读取 Mac 上的 H 资料，请重试' });
    }
    if (pathname === '/api/javdb-accounts' || pathname === '/api/javdb-app' || pathname.startsWith('/api/javdb-app/') ||
      (pathname === '/api/adult-metadata' && req.method === 'DELETE')) {
      return json(res, 403, { error: '此操作仅供本机 App 使用' });
    }
    const headers = { ...req.headers };
    for (const key of [...HOP_HEADERS, 'host', 'cookie', 'origin', 'authorization', 'x-yytv-book-login', 'x-yytv-lan-reading', 'x-yytv-lan-h-disabled', 'x-yytv-lan-vod-kinds', 'forwarded', 'x-forwarded-for', 'x-real-ip', 'x-forwarded-host', 'x-forwarded-proto']) delete headers[key];
    for (const key of String(req.headers.connection || '').split(',')) delete headers[key.trim().toLowerCase()];
    for (const key of Object.keys(headers)) if (key.startsWith('x-middleware-') || ['x-matched-path', 'x-invoke-path', 'x-invoke-query', 'x-invoke-output', 'x-now-route-matches'].includes(key)) delete headers[key];
    headers.cookie = verified ? backend.cookie : ''; headers.host = new URL(backend.origin).host; headers['x-forwarded-proto'] = 'http';
    let readingBody;
    if (pathname === '/api/books' && req.method === 'POST') {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: '请求格式无效' });
      let input;
      try { input = await readJson(req, 128 * 1024); } catch { return json(res, 400, { error: '书源请求格式无效' }); }
      if (typeof input?.sourceId !== 'string' || !/^(?:book|comic)-source-[a-z0-9]+$/.test(input.sourceId) || input.sourceId.length > 64) {
        return json(res, 400, { error: '请选择 Mac 上已启用的书源' });
      }
      let source;
      try { ({ source } = await this.sharedData?.({ part: 'reading-source', sourceId: input.sourceId }) || {}); }
      catch { return json(res, 503, { error: '暂时无法读取 Mac 上的书源，请重试' }); }
      if (!source) return json(res, 404, { error: '书源已在 Mac 上停用或移除' });
      if (res.destroyed) return;
      readingBody = JSON.stringify({ ...input, source });
      headers['content-length'] = Buffer.byteLength(readingBody);
      headers['x-yytv-lan-reading'] = '1';
    }
    if (pathname === '/api/search') {
      if (!categories.includes('adult')) headers['x-yytv-lan-h-disabled'] = '1';
      const scope = vodKinds.filter(kind => categories.includes(kind));
      if (scope.length < vodKinds.length) headers['x-yytv-lan-vod-kinds'] = scope.join(',');
    }
    const proxy = http.request(new URL(url.pathname + url.search, backend.origin), { method: req.method, headers }, upstream => {
      const outgoing = { ...upstream.headers };
      for (const key of [...HOP_HEADERS, 'set-cookie', 'access-control-allow-origin', 'access-control-allow-credentials']) delete outgoing[key];
      for (const key of String(upstream.headers.connection || '').split(',')) delete outgoing[key.trim().toLowerCase()];
      if (outgoing.location?.startsWith(backend.origin)) outgoing.location = outgoing.location.replace(backend.origin, host.origin);
      res.writeHead(upstream.statusCode, outgoing); upstream.pipe(res);
      upstream.on('error', () => res.destroy());
    });
    proxy.on('error', () => { if (!res.headersSent) json(res, 502, { error: '本地服务暂不可用，请稍后重试' }); else res.destroy(); });
    proxy.setTimeout(120000, () => proxy.destroy()); req.on('aborted', () => proxy.destroy()); res.on('close', () => { if (!res.writableEnded) proxy.destroy(); });
    if (readingBody) proxy.end(readingBody);
    else req.pipe(proxy);
  }
}

module.exports = { LanServer, isLanAddress, lanAddresses, validateOptions };
