const { spawn } = require('node:child_process');
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const path = require('node:path');
const { localFetch } = require('./local-fetch.cjs');
const { atomicJSON } = require('./updater.cjs');
const { agentExecutable, DOCK_POLICY } = require('./hghub/agent.cjs');

const ORIGIN = 'https://hghub.localhost';
const RELEASE_API = 'https://api.github.com/repos/zxsos/HGhubX';
const UPDATE_DWELL_MS = 5_000;
const SHOW_VERIFIER = Buffer.from('148f460d865cfc738e66d5344ae6e158ecc3aa687eec993b0b777647cff0347d', 'hex');
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const REVISION = /^[a-f0-9]{40}$/;

function newer(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

async function moduleAt(dir) {
  const meta = JSON.parse(await fs.readFile(path.join(dir, 'module.json'), 'utf8'));
  if (!VERSION.test(meta.version) || !REVISION.test(meta.revision)) throw new Error('HGhub 模块版本无效');
  if (meta.dockPolicy !== DOCK_POLICY) throw new Error('HGhub 模块需要更新后台启动方式');
  const file = agentExecutable(dir);
  await fs.access(file, fs.constants.X_OK);
  return { ...meta, file };
}

class HGHub {
  constructor({ configFile, updatesDir, bundledDir, builder }) {
    Object.assign(this, { configFile, updatesDir, bundledDir, builder });
    this.hidden = true;
    this.epoch = 0;
    this.change = Promise.resolve();
  }

  async initialize() {
    try {
      this.hidden = JSON.parse(await fs.readFile(this.configFile, 'utf8')).hidden !== false;
    } catch {
      this.hidden = true;
    }
  }

  setHidden(hidden, password) {
    const apply = this.change.then(async () => {
      if (typeof hidden !== 'boolean') throw new Error('无效的显示设置');
      if (!hidden) {
        const verifier = typeof password === 'string' && password.length <= 128
          ? createHash('sha256').update('YYTV-HGhub-v1:' + password).digest() : Buffer.alloc(32);
        if (!timingSafeEqual(verifier, SHOW_VERIFIER)) return { error: '密码错误，请重试' };
      }
      await atomicJSON(this.configFile, { hidden });
      this.hidden = hidden;
      if (hidden) this.close();
      return { hidden };
    });
    this.change = apply.catch(() => {});
    return apply;
  }

  async open(userEntry = false) {
    if (this.hidden || this.stopping) throw new Error('HGhub 分页已关闭');
    if (userEntry && !this.checkedThisSession && !this.checkTimer && !this.checkController) {
      const epoch = this.epoch;
      this.checkTimer = setTimeout(() => {
        this.checkTimer = null;
        void this.checkWhileOpen(epoch).catch(() => {});
      }, UPDATE_DWELL_MS);
      this.checkTimer.unref();
    }
    if (this.live) return this.viewURL();
    if (!this.opening) {
      const epoch = this.epoch;
      const operation = this.start(epoch).finally(() => {
        if (this.opening === operation) this.opening = null;
      });
      this.opening = operation;
    }
    return this.opening;
  }

  async start(epoch) {
    const base = await moduleAt(this.bundledDir).catch(() => null);
    if (!base) throw new Error('当前安装包缺少 HGhub 模块');
    const active = await this.staged(base).catch(() => null);
    if (epoch !== this.epoch || this.hidden) throw new Error('HGhub 分页已关闭');
    if (active) {
      try { await this.launch(active, epoch); }
      catch {
        if (epoch !== this.epoch) throw new Error('HGhub 分页已关闭');
        await fs.rm(path.join(this.updatesDir, 'pending.json'), { force: true }).catch(() => {});
        await this.launch(base, epoch);
      }
    } else {
      await this.launch(base, epoch);
    }
    return this.viewURL();
  }

  async checkWhileOpen(epoch) {
    await this.opening;
    if (epoch !== this.epoch || this.hidden || this.stopping || !this.live ||
        this.checkedThisSession || this.checkController) return;
    const controller = new AbortController();
    this.checkController = controller;
    try {
      if (await this.check(this.live.module, controller.signal)) this.checkedThisSession = true;
    } finally {
      if (this.checkController === controller) this.checkController = null;
    }
  }

  viewURL() {
    return ORIGIN + '/?view=' + this.live.viewKey;
  }

  async staged(base) {
    const { revision } = JSON.parse(await fs.readFile(path.join(this.updatesDir, 'pending.json'), 'utf8'));
    if (!REVISION.test(revision)) return null;
    const staged = await moduleAt(path.join(this.updatesDir, revision + '-' + DOCK_POLICY));
    return staged.revision === revision && newer(staged.version, base.version) ? staged : null;
  }

  async launch(module, epoch) {
    if (epoch !== this.epoch || this.hidden) throw new Error('HGhub 分页已关闭');
    const key = randomBytes(32).toString('hex');
    const child = spawn(module.file, [], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, HG_EMBED_KEY: key },
    });
    child.stdin.on('error', () => {});
    const handle = { child, key, module, viewKey: randomBytes(32).toString('hex') };
    this.starting = handle;
    child.once('exit', () => { if (this.live === handle) this.live = null; });
    try {
      handle.port = await new Promise((resolve, reject) => {
        const lines = createInterface({ input: child.stdout });
        const finish = (error, port) => {
          clearTimeout(timer);
          child.off('exit', onExit);
          lines.removeAllListeners('line');
          if (error) reject(error); else resolve(port);
        };
        const onExit = () => finish(new Error('HGhub 模块启动失败'));
        const timer = setTimeout(onExit, 10_000);
        child.once('error', onExit);
        child.once('exit', onExit);
        lines.on('line', (line) => {
          const match = /^HG_EMBED_PORT=(\d{1,5})$/.exec(line);
          const port = Number(match?.[1]);
          if (port > 0 && port <= 65535) finish(null, port);
        });
      });
      for (let attempt = 0; epoch === this.epoch && attempt < 60; attempt++) {
        const ready = await this.forward(handle, '/ready', { method: 'GET' }).catch(() => null);
        if (ready?.ok && epoch === this.epoch && child.exitCode === null) {
          this.live = handle;
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('HGhub 模块尚未就绪，请重试');
    } catch (error) {
      child.stdin.end();
      child.kill();
      throw error;
    } finally {
      if (this.starting === handle) this.starting = null;
    }
  }

  close() {
    this.epoch++;
    clearTimeout(this.checkTimer);
    this.checkTimer = null;
    this.checkController?.abort();
    this.checkController = null;
    for (const handle of [this.live, this.starting]) handle?.child.stdin.end();
    this.live = this.starting = this.opening = null;
  }

  stop() {
    this.close();
    this.stopping = true;
    if (this.build) {
      try { process.kill(-this.build.pid, 'SIGTERM'); } catch {}
    }
  }

  async forward(handle, target, options) {
    return localFetch(`http://127.0.0.1:${handle.port}${target}`, {
      ...options,
      headers: { ...options.headers, 'x-yy-hg-key': handle.key },
      redirect: 'error',
    });
  }

  async route(request) {
    const url = new URL(request.url);
    const live = this.live;
    const requestOrigin = request.headers.get('origin');
    if (this.hidden || !live || (requestOrigin && requestOrigin !== ORIGIN)) {
      return new Response('HGhub unavailable', { status: 403 });
    }
    // Chromium's protocol hook can omit Origin even for a same-origin POST.
    // The view capability is only returned to the YYTV main frame on /hghub.
    if ((url.pathname === '/' || url.pathname === '/index.html') &&
      url.searchParams.get('view') !== live.viewKey) {
      return new Response('HGhub view required', { status: 403 });
    }
    if (url.pathname === '/invoke' &&
      (request.method !== 'POST' || request.headers.get('x-yy-hg-view') !== live.viewKey)) {
      return new Response('HGhub view required', { status: 403 });
    }
    const headers = {};
    let pathname = url.pathname;
    if (pathname.startsWith('/media/')) {
      const mediaRoot = '/media/' + live.viewKey;
      if (!pathname.startsWith(mediaRoot + '/')) return new Response('HGhub view required', { status: 403 });
      pathname = '/media' + pathname.slice(mediaRoot.length);
      headers['x-yy-hg-view'] = live.viewKey;
    }
    for (const name of ['content-type', 'range', 'if-range']) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    try {
      const upstream = await this.forward(live, pathname + url.search, {
        method: request.method, headers, signal: request.signal,
        body: request.method === 'POST' ? request.body : undefined, duplex: 'half',
      });
      const out = new Headers(upstream.headers);
      for (const key of ['connection', 'transfer-encoding', 'set-cookie']) out.delete(key);
      if (['/', '/index.html', '/embed-browser.js', '/invoke'].includes(pathname)) out.set('cache-control', 'no-store');
      return new Response(upstream.body, { headers: out, status: upstream.status });
    } catch {
      return new Response('HGhub unavailable', { status: 502 });
    }
  }

  async check(current, signal) {
    if (this.stopping || this.hidden || this.build) return false;
    const get = async endpoint => {
      signal.throwIfAborted();
      const response = await fetch(RELEASE_API + endpoint, {
        headers: { Accept: 'application/vnd.github+json' }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) throw new Error('无法读取 HGhub 发布页');
      return response.json();
    };
    const release = await get('/releases/latest');
    const version = typeof release.tag_name === 'string' ? release.tag_name.slice(1) : '';
    if (release.draft || release.prerelease || release.tag_name !== 'v' + version || !VERSION.test(version)) return false;
    if (!newer(version, current.version)) return true;
    signal.throwIfAborted();
    const env = {
      ELECTRON_RUN_AS_NODE: '1',
      HOME: require('node:os').homedir(),
      TMPDIR: require('node:os').tmpdir(),
      PATH: ['/opt/homebrew/bin', '/usr/local/bin', path.join(require('node:os').homedir(), '.cargo/bin'), process.env.PATH].filter(Boolean).join(':'),
    };
    const { spawnSync } = require('node:child_process');
    for (const command of ['git', 'cargo', 'pnpm', 'node']) {
      if (spawnSync('/usr/bin/which', [command], { env, stdio: 'ignore' }).status !== 0) return true;
    }
    const commit = await get('/commits/' + release.tag_name);
    if (commit.author?.login !== 'zxsos' || commit.commit?.verification?.verified !== true ||
        !REVISION.test(commit.sha)) return false;
    const output = path.join(this.updatesDir, commit.sha + '-' + DOCK_POLICY);
    let candidate = await moduleAt(output).catch(() => null);
    if (!candidate) {
      signal.throwIfAborted();
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [this.builder, output, commit.sha], { env, stdio: 'ignore', detached: true });
        this.build = child;
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('HGhub 新版构建失败')));
      }).finally(() => { this.build = null; });
      candidate = await moduleAt(output);
    }
    if (!this.stopping && candidate.version === version && candidate.revision === commit.sha) {
      await atomicJSON(path.join(this.updatesDir, 'pending.json'), { revision: commit.sha });
      return true;
    }
    return false;
  }
}

module.exports = { HGHub, ORIGIN };
