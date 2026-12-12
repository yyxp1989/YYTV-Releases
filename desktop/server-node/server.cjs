const http = require('node:http');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

process.title = 'YYTV Local Server';

const staticRoot = path.join(__dirname, 'static');
const mime = {
  '.html': 'text/html; charset=utf-8', '.txt': 'text/x-component; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.gif': 'image/gif', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  const pathname = decodeURIComponent(url.pathname);
  if (/[\\\x00-\x1f]/.test(pathname) || pathname.split('/').includes('..')) return res.writeHead(400).end();
  const target = pathname === '/' ? '/index' : pathname.replace(/\/$/, '');
  const candidates = path.extname(target) ? [target] : req.headers.rsc === '1'
    ? [target + '.txt'] : [target + '.html'];
  for (const name of candidates) {
    const file = path.join(staticRoot, name);
    const stat = await fs.stat(file).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    });
    if (!stat?.isFile()) continue;
    const type = path.extname(file) === '.txt' && !req.headers.rsc ? 'text/plain; charset=utf-8' : mime[path.extname(file)];
    res.writeHead(200, { 'Content-Type': type || 'application/octet-stream', 'Content-Length': stat.size,
      'Cache-Control': name.startsWith('/_next/static/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', Vary: 'RSC' });
    if (req.method === 'HEAD') return res.end();
    return pipeline(createReadStream(file), res);
  }
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
  if (req.method === 'HEAD') return res.end();
  return pipeline(createReadStream(path.join(staticRoot, '404.html')), res);
}

const jsonError = (message, status, headers) => Response.json({ error: message }, { status, headers });
async function handleApi(req, res, url, routes) {
  let load = routes[url.pathname.replace(/\/$/, '')];
  let params = {};
  if (!load) {
    const match = /^(\/api\/(?:proxy|live\/stream))\/([^/]+)\/?$/.exec(url.pathname);
    if (match) {
      load = routes[match[1] + '/[url]'];
      params = { url: decodeURIComponent(match[2]) };
    }
  }
  const abort = new AbortController();
  req.on('aborted', () => abort.abort());
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  const route = load && await load();
  const methods = route && ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
    .filter(method => typeof route[method] === 'function' || method === 'OPTIONS' || method === 'HEAD' && typeof route.GET === 'function');
  const allow = methods && { Allow: methods.join(', ') };
  const handler = methods?.includes(req.method) && (route[req.method] || (req.method === 'HEAD' ? route.GET : undefined));
  const request = new Request(url, { method: req.method, headers: req.headers, signal: abort.signal,
    ...(['HEAD','GET'].includes(req.method) ? {} : { body: Readable.toWeb(req), duplex: 'half' }) });
  const result = handler ? await handler(request, { params: Promise.resolve(params) })
    : route && req.method === 'OPTIONS' ? new Response(null, { status: 204, headers: allow })
      : route ? jsonError('不支持此请求方式', 405, allow) : jsonError('接口不存在', 404);
  const headers = Object.fromEntries(result.headers);
  const cookies = result.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(result.status, headers);
  if (!result.body || req.method === 'HEAD') return res.end();
  return pipeline(Readable.fromWeb(result.body), res, { signal: abort.signal });
}

async function main() {
  const { routes, openSyncStore, closeSyncStore, closeCmsService } = await import('./api/routes.mjs');
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('本地服务端口无效');
  const server = http.createServer((req, res) => {
    const task = async () => {
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\\x00-\x1f]/.test(req.url)) {
        return res.writeHead(400).end();
      }
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      if (url.pathname.startsWith('/api/')) return handleApi(req, res, url, routes);
      return serveStatic(req, res, url);
    };
    task().catch(error => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      console.error('Local request failed:', error.name);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '本地服务请求失败' }));
    });
  });
  if (process.env.LIBRETV_SYNC_STORE_BIN) await openSyncStore();
  if (process.parentPort) process.parentPort.once('message', async ({ data }) => {
    if (data !== 'shutdown') return;
    server.close();
    server.closeAllConnections();
    try { await Promise.all([closeSyncStore(), closeCmsService()]); } finally { process.exit(); }
  });
  server.listen(port, '127.0.0.1');
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
