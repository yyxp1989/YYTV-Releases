const fs = require('node:fs/promises');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require('node:fs').constants;
const { spawn } = require('node:child_process');

const JAVDB_SIGN_IN_URL = 'https://javdb.com/login';
const MAX_COOKIE_FILE_BYTES = 128 * 1024;
const isJavDbLoginCookie = name => typeof name === 'string' && (name === '_jdb_session' || /^(?:_?remember[_-][\w-]*|_?remember)$/i.test(name));

async function readJavDbPrefill(filePath) {
  if (!filePath) return;
  try {
    const file = await fs.open(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.mode & 0o077 || stats.size > 4096) return;
      const buffer = Buffer.alloc(4097);
      const { bytesRead } = await file.read(buffer, { position: 0 });
      if (bytesRead > 4096) return;
      const { username, password } = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      if ([username, password].every(value => typeof value === 'string' && value.length > 0 && value.length <= 512)) {
        return { username, password };
      }
    } finally { await file.close(); }
  } catch { /* Users without a local preset can sign in normally. */ }
}

async function readJavDbAccountPrefill(filePath) {
  if (!filePath) return;
  try {
    const file = await fs.open(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.mode & 0o077 || stats.size > 64 * 1024) return;
      const buffer = Buffer.alloc(64 * 1024 + 1);
      const { bytesRead } = await file.read(buffer, { position: 0 });
      if (bytesRead > 64 * 1024) return;
      const parsed = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      const rows = Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      for (const row of rows) {
        const { username, password } = row || {};
        if ([username, password].every(value => typeof value === 'string' && value.length > 0 && value.length <= 512)) {
          return { username, password };
        }
      }
    } finally { await file.close(); }
  } catch { /* 没有本地账号时正常登录 */ }
}

async function readJavDbCookieFile(filePath) {
  const file = await fs.open(filePath, 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > MAX_COOKIE_FILE_BYTES) throw new Error('JavDB 会话文件过大或无效');
    const buffer = Buffer.alloc(MAX_COOKIE_FILE_BYTES + 1);
    const { bytesRead } = await file.read(buffer, { position: 0 });
    if (bytesRead > MAX_COOKIE_FILE_BYTES) throw new Error('JavDB 会话文件过大');
    const input = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
    if (!Array.isArray(input) || input.length > 256) throw new Error('请选择 JavDB 会话 JSON 文件');
    const cookies = input.flatMap(row => {
      if (!row || !isJavDbLoginCookie(row.name) || !/^\.?javdb\.com$/i.test(row.domain) ||
          typeof row.value !== 'string' || !row.value || row.value.length > 4096 || /[^\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]/.test(row.value)) return [];
      const finiteExpiry = Number.isFinite(row.expirationDate);
      return [{
        name: row.name, value: row.value, domain: 'javdb.com',
        path: typeof row.path === 'string' && row.path.startsWith('/') ? row.path : '/',
        secure: true, httpOnly: row.httpOnly === true, sameSite: row.sameSite,
        ...(finiteExpiry ? { expirationDate: row.expirationDate } : { session: true }),
      }];
    });
    if (!cookies.length || cookies.length > 64) throw new Error('文件中没有可用的 JavDB 会话');
    return cookies;
  } finally {
    await file.close();
  }
}

const nativeFailure = () => ({ cancelled: true, hasSession: false, error: '暂时无法打开 JavDB 登录窗口，可在系统浏览器中登录。' });
const cancelled = () => ({ cancelled: true, hasSession: false });

class JavDbLoginWindow {
  constructor({ executable, read, save, readPrefill, spawnHelper = spawn }) {
    Object.assign(this, { executable, read, save, readPrefill, spawnHelper });
    this.current = undefined;
  }

  open() {
    if (this.current) return this.current.result;
    const controller = new AbortController();
    const run = { controller };
    this.current = run;
    run.result = this.start(controller.signal).catch(() => controller.signal.aborted ? cancelled() : nativeFailure())
      .finally(() => { if (this.current === run) this.current = undefined; });
    return run.result;
  }

  async cancel() {
    const run = this.current;
    run?.controller.abort();
    await run?.result;
    return cancelled();
  }

  async start(signal) {
    const [session, prefill] = await Promise.all([this.read(signal), this.readPrefill?.()]);
    signal.throwIfAborted();
    const initial = JSON.stringify({ type: 'open', cookies: session.cookies ?? [], prefill }) + '\n';
    if (Buffer.byteLength(initial) > MAX_COOKIE_FILE_BYTES) return nativeFailure();
    const child = this.spawnHelper(this.executable, [], { stdio: ['pipe', 'pipe', 'ignore'] });

    return new Promise(resolve => {
      let received = Buffer.alloc(0);
      let saved;
      let saving = false;
      let opened = false;
      let finished = false;
      const closeChild = () => { child.stdin.destroy(); child.kill(); };
      const onAbort = () => settle(cancelled(), true);
      const settle = (result, close = false) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (close) closeChild();
        resolve(result);
      };
      const timer = setTimeout(() => settle(nativeFailure(), true), 15_000);
      timer.unref();
      const send = value => { if (!finished && !child.stdin.destroyed) child.stdin.write(JSON.stringify(value) + '\n'); };
      const save = async cookies => {
        if (!opened || saving || !Array.isArray(cookies) || cookies.length > 64) return;
        saving = true;
        try {
          const result = await this.save(cookies, signal);
          if (finished || signal.aborted) return;
          if (result?.hasSession === true) saved = { hasSession: true, cancelled: false,
            ...(Number.isFinite(result.expiresAt) ? { expiresAt: result.expiresAt } : {}) };
        } catch { /* The native window can show a retry without exposing request data. */ }
        finally {
          saving = false;
          send({ type: 'save-result', saved: !!saved });
        }
      };

      child.stdin.on('error', () => {});
      child.once('error', () => settle(nativeFailure()));
      child.once('close', code => settle(saved ?? (opened && code === 0 ? cancelled() : nativeFailure())));
      child.stdout.on('data', chunk => {
        if (finished) return;
        received = Buffer.concat([received, chunk]);
        let index;
        while ((index = received.indexOf(0x0a)) !== -1) {
          if (index > MAX_COOKIE_FILE_BYTES) { settle(nativeFailure(), true); return; }
          let event;
          try { event = JSON.parse(received.subarray(0, index).toString('utf8')); }
          catch { settle(nativeFailure(), true); return; }
          received = received.subarray(index + 1);
          if (event?.type === 'opened') { opened = true; clearTimeout(timer); }
          else if (event?.type === 'save') void save(event.cookies);
          else if (event?.type === 'failed') { settle(nativeFailure(), true); return; }
        }
        if (received.length > MAX_COOKIE_FILE_BYTES) settle(nativeFailure(), true);
      });
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      child.stdin.write(initial);
    });
  }
}

module.exports = {
  readJavDbAccountPrefill, JAVDB_SIGN_IN_URL, readJavDbCookieFile, readJavDbPrefill, JavDbLoginWindow };
