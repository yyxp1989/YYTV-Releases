const http = require('node:http');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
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
const scrypt = promisify(crypto.scrypt);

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
const DEFAULT_NATIVE = path.resolve(__dirname, '../.desktop/YYTV VOD Service');
const BRIDGE_PARTS = new Set(['reading', 'reading-change', 'reading-source', 'vod-sources', 'library', 'catalog', 'history']);

async function bridgeHandler(req, res, key, sharedData) {
  if (req.method !== 'POST' || req.url !== '/' || req.headers['x-yytv-lan-bridge'] !== key) {
    res.writeHead(404).end();
    return;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 136 * 1024) { res.writeHead(413).end(); return; }
    chunks.push(chunk);
  }
  const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!request || !BRIDGE_PARTS.has(request.part)) { res.writeHead(400).end(); return; }
  if (['library', 'catalog', 'history'].includes(request.part)) request.change ??= undefined;
  const result = await sharedData?.(request);
  if (!result) { res.writeHead(503).end(); return; }
  const body = JSON.stringify(result);
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function openNative(executable, config, backend, sharedData, onExit) {
  const directory = await fs.mkdtemp('/tmp/yytv-lan-');
  const bridge = path.join(directory, 'bridge.sock');
  const bridgeKey = crypto.randomBytes(24).toString('hex');
  const local = http.createServer((req, res) => {
    bridgeHandler(req, res, bridgeKey, sharedData).catch(() => {
      if (!res.headersSent) res.writeHead(503).end();
      else res.destroy();
    });
  });
  local.on('error', () => {});
  let process, closed;
  const cleanup = async () => {
    const stopped = new Promise(resolve => local.close(resolve));
    local.closeAllConnections();
    await stopped;
    await fs.rm(directory, { recursive: true, force: true });
  };
  const stop = async () => {
    if (!process) return cleanup();
    const timer = setTimeout(() => process.kill('SIGKILL'), 2000);
    try { process.stdin.end(); await closed; }
    finally { clearTimeout(timer); }
  };
  try {
    await new Promise((resolve, reject) => {
      local.once('error', reject);
      local.listen(bridge, () => { local.removeListener('error', reject); resolve(); });
    });
    await fs.chmod(bridge, 0o600);
    process = spawn(executable, ['--lan'], { stdio: ['pipe', 'pipe', 'pipe'], env: {} });
    process.stderr.resume();
    closed = new Promise(resolve => process.once('close', resolve)).then(async () => {
      try { await cleanup(); } finally { onExit(process); }
    });
    const ready = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('LAN startup timeout')), 5000);
      const lines = createInterface({ input: process.stdout });
      const fail = () => reject(new Error('LAN process closed during startup'));
      const finish = () => { clearTimeout(timeout); lines.close(); process.removeListener('close', fail); };
      process.stdout.resume();
      process.once('error', reject);
      process.once('close', fail);
      process.stdin.on('error', reject);
      lines.once('line', line => {
        try {
          const result = JSON.parse(line);
          if (result.ready) resolve(finish);
          else reject(Object.assign(new Error('LAN bind failed'), { code: result.error }));
        } catch (error) { reject(error); }
      });
      process.stdin.write(JSON.stringify({ ...config, categories: categoriesFor(config),
        backendOrigin: backend.origin, backendCookie: backend.cookie, bridge, bridgeKey }) + '\n');
      closed.catch(() => {}).finally(finish);
    });
    ready();
    return { process, stop };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  }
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
  constructor({ configPath, backend, sharedData, executable = DEFAULT_NATIVE, log = () => {}, interfaces = () => os.networkInterfaces() }) {
    this.configPath = configPath; this.backend = backend; this.sharedData = sharedData; this.log = log; this.interfaces = interfaces;
    this.config = { port: 8080, autoStart: false, secret: crypto.randomBytes(32).toString('hex') };
    this.executable = executable; this.server = null; this.error = ''; this.queue = Promise.resolve();
  }
  serialize(fn) { const task = this.queue.then(fn, fn); this.queue = task.catch(() => {}); return task; }
  status() {
    const running = !!this.server;
    return { running, port: this.config.port, autoStart: this.config.autoStart, passwordRequired: !!this.config.password, categories: categoriesFor(this.config), showAdultPage: categoriesFor(this.config).includes('adult'), urls: running ? lanAddresses(this.interfaces()).map(ip => `http://${ip}:${this.config.port}`) : [], localUrl: running ? `http://127.0.0.1:${this.config.port}` : '', error: this.error };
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
    if (this.server) return this.status();
    const next = options ? await this.nextConfig(options) : this.config;
    let server;
    try {
      const backend = this.backend();
      if (!backend?.origin || !backend.cookie) throw new Error('YYTV 本地服务尚未就绪');
      if (await portInUse(next.port, lanAddresses(this.interfaces()))) throw Object.assign(new Error('Port occupied'), { code: 'EADDRINUSE' });
      server = await openNative(this.executable, next, backend, this.sharedData, child => {
        if (this.server?.process !== child) return;
        this.server = null;
        this.error = '局域网服务已停止，请重新启用';
        this.log('LAN native process exited');
      });
      if (server.process.exitCode !== null || server.process.signalCode) throw new Error('LAN process exited');
      await this.persist(next);
      if (server.process.exitCode !== null || server.process.signalCode) throw new Error('LAN process exited');
    } catch (error) {
      await server?.stop().catch(() => {});
      this.error = error.code === 'EADDRINUSE' ? `端口 ${next.port} 已被占用，请换一个端口` : error.code === 'EACCES' ? '没有权限使用此端口，请更换端口' : '服务器未能启用，请检查配置后重试';
      throw new Error(this.error);
    }
    this.config = next;
    this.server = server;
    this.error = '';
    this.log(`LAN server started on port ${next.port}`);
    return this.status();
  }); }
  stop() { return this.serialize(async () => {
    const server = this.server;
    this.server = null;
    if (server) { await server.stop(); this.log('LAN server stopped'); }
    this.error = '';
    return this.status();
  }); }
}

module.exports = { LanServer, isLanAddress, lanAddresses, validateOptions };
