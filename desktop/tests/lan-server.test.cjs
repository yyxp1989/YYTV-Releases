const { before, test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { createHmac, scryptSync } = require('node:crypto');
const assert = require('node:assert/strict');
const http = require('node:http'), fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { LanServer, isLanAddress, lanAddresses, validateOptions } = require('../lan-server.cjs');

const manifest = path.join(__dirname, '../vod-service/Cargo.toml');
const executable = process.env.YYTV_TEST_LAN_BINARY || path.join(__dirname, '../vod-service/target/release/yytv-vod-service');
before(() => {
  if (!process.env.YYTV_TEST_LAN_BINARY) {
    execFileSync('cargo', ['build', '--locked', '--release', '--manifest-path', manifest], { stdio: 'inherit' });
  }
});

async function listen(server, port = 0) { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); }); return server.address().port; }
async function close(server) { const done = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await done; }
async function freePort() { const probe = http.createServer(); const port = await listen(probe); await close(probe); return port; }
async function fixture(t, sharedData) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-lan-unit-')), seen = [];
  let streamClosed;
  const closedStream = new Promise(resolve => { streamClosed = resolve; });
  const upstream = http.createServer(async (req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie, method: req.method, headers: req.headers });
    if (req.url === '/api/status') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ passwordRequired: true, verified: req.headers.cookie === 'ltv_session=internal-only', defaultSources: [{ key: 'a' }] })); }
    if (req.url === '/api/range') { res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-3/100', 'Content-Length': '4', 'Set-Cookie': 'ltv_session=must-never-escape', 'Access-Control-Allow-Origin': '*' }); return res.end('data'); }
    if (req.url === '/api/stream') { res.setHeader('Content-Type', 'application/x-ndjson'); res.write('{"part":1}\n'); return setTimeout(() => res.end('{"part":2}\n'), 10); }
    if (req.url === '/api/stream-open') {
      res.setHeader('Content-Type', 'video/x-flv');
      res.write('FLV');
      const interval = setInterval(() => res.write('.'), 50);
      res.once('close', () => { clearInterval(interval); streamClosed(); });
      return;
    }
    if (req.url === '/api/redirect') { res.writeHead(307, { Location: `http://127.0.0.1:${upstream.address().port}/watch` }); return res.end(); }
    if (req.method === 'POST') { const body = []; for await (const chunk of req) body.push(chunk); return res.end(Buffer.concat(body)); }
    res.end('<!doctype html><title>YYTV</title>');
  });
  const backendPort = await listen(upstream), port = await freePort(), configPath = path.join(root, 'Server/lan.json');
  const create = () => new LanServer({ configPath, sharedData, executable, backend: () => ({ origin: `http://127.0.0.1:${backendPort}`, cookie: 'ltv_session=internal-only' }) });
  const server = create(), url = `http://127.0.0.1:${port}`;
  t.after(async () => { await server.stop(); await close(upstream); await fs.rm(root, { recursive: true, force: true }); });
  return { server, url, port, configPath, seen, create, closedStream };
}
const options = (port, patch = {}) => ({ port, autoStart: false, ...patch });
async function login(url, password) { return fetch(url + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) }); }
function raw(url, headers = {}) { return new Promise((resolve, reject) => { const req = http.get(url, { headers }, res => { let body = ''; res.on('data', chunk => body += chunk); res.on('end', () => resolve({ status: res.statusCode, body })); }); req.on('error', reject); }); }

test('only lists unique LAN IPv4 addresses and validates unprivileged ports and optional passwords', () => {
  for (const value of ['127.0.0.1', '10.0.0.2', '172.16.2.3', '172.31.1.2', '192.168.2.1', '169.254.1.1', '::ffff:192.168.0.1', '100.100.1.1']) assert.equal(isLanAddress(value), true);
  for (const value of ['8.8.8.8', '172.32.1.1', '192.168.256.1', 'evil.test', '::1', '0.0.0.0']) assert.equal(isLanAddress(value), false);
  const iface = (address, internal = false) => ({ address, internal, family: 'IPv4' });
  assert.deepEqual(lanAddresses({ a: [iface('192.168.1.2'), iface('192.168.1.2')], b: [iface('127.0.0.1', true), iface('8.8.8.8'), { address: '::1', family: 'IPv6' }] }), ['192.168.1.2']);
  assert.deepEqual(validateOptions(options(8080)), options(8080, { password: undefined }));
  for (const port of [0, 80, 65536, 8080.5, '8080', NaN]) assert.throws(() => validateOptions(options(port)), /端口/);
  for (const password of ['abc', '    ', 'pass\nword', 1234, 'x'.repeat(129)]) assert.throws(() => validateOptions(options(8080, { password })), /密码/);
  assert.throws(() => validateOptions({ port: 8080, autoStart: 'true' }), /自动/);
});
test('first launch is stopped, creates no config file, and saving does not bind a server', async t => {
  const f = await fixture(t); const status = await f.server.initialize(); assert.equal(status.running, false); assert.equal(status.autoStart, false); assert.equal(status.port, 8080); assert.deepEqual(status.urls, []);
  await assert.rejects(fs.access(f.configPath));
  await f.server.save(options(f.port)); assert.equal(f.server.status().running, false); await fs.access(f.configPath);
});
test('password-free opt-in proxies requests with internal auth while returning only LAN auth state', async t => {
  const f = await fixture(t); await f.server.start(options(f.port));
  const status = await fetch(f.url + '/api/status').then(r => r.json()); assert.equal(status.verified, true); assert.equal(status.lanAccess, true); assert.deepEqual(status.defaultSources, [{ key: 'a' }]);
  const response = await fetch(f.url + '/api/anything', { headers: { cookie: 'ltv_session=forged; irrelevant=bad', authorization: 'Bearer attacker', 'x-forwarded-for': '8.8.8.8', 'x-yytv-book-login': 'fixture' } }); assert.equal(response.status, 200);
  const seen = f.seen.at(-1); assert.equal(seen.cookie, 'ltv_session=internal-only'); assert.equal(seen.headers.authorization, undefined); assert.equal(seen.headers['x-forwarded-for'], undefined); assert.equal(seen.headers['x-yytv-book-login'], undefined);
  assert.equal((await fetch(f.url + '/api/auth').then(r => r.json())).verified, true);
});
test('streams media ranges, HEAD, NDJSON and request bodies while stripping upstream cookies and wildcard CORS', async t => {
  const f = await fixture(t); await f.server.start(options(f.port));
  const range = await fetch(f.url + '/api/range', { headers: { range: 'bytes=0-3' } }); assert.equal(range.status, 206); assert.equal(range.headers.get('content-range'), 'bytes 0-3/100'); assert.equal(range.headers.get('set-cookie'), null); assert.equal(range.headers.get('access-control-allow-origin'), null); assert.equal(await range.text(), 'data');
  assert.equal(f.seen.at(-1).headers.range, 'bytes=0-3');
  const head = await fetch(f.url + '/api/range', { method: 'HEAD' }); assert.equal(head.status, 206); assert.equal(await head.text(), '');
  const stream = await fetch(f.url + '/api/stream'); assert.equal(await stream.text(), '{"part":1}\n{"part":2}\n');
  const echo = await fetch(f.url + '/api/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"wd":"电影"}' }); assert.equal(await echo.text(), '{"wd":"电影"}');
  const redirect = await fetch(f.url + '/api/redirect', { redirect: 'manual' }); assert.equal(redirect.headers.get('location'), f.url + '/watch');
});

test('closes an active upstream media stream when the browser cancels', { timeout: 2500 }, async t => {
  const f = await fixture(t);
  await f.server.start(options(f.port));
  const abort = new AbortController();
  const response = await fetch(f.url + '/api/stream-open', { signal: abort.signal });
  const reader = response.body.getReader();
  const { value } = await reader.read();
  assert.equal(Buffer.from(value).toString().slice(0, 3), 'FLV');
  abort.abort();
  await f.closedStream;
});

test('accepts an existing Node session and password when the native listener starts', async t => {
  const f = await fixture(t);
  const secret = 'ab'.repeat(32), salt = 'cd'.repeat(16), password = 'prior-install-password';
  const digest = scryptSync(password, salt, 64).toString('hex');
  const expiry = String(Date.now() + 60_000);
  const signature = createHmac('sha256', secret).update(expiry).digest('hex');
  await fs.mkdir(path.dirname(f.configPath), { recursive: true });
  await fs.writeFile(f.configPath, JSON.stringify({ ...options(f.port), autoStart: true, secret, password: { salt, digest } }));
  assert.equal((await f.server.initialize()).running, true);
  const headers = { cookie: `yytv_lan_session=${expiry}.${signature}` };
  assert.equal((await fetch(f.url + '/api/anything', { headers })).status, 200);
  assert.equal((await login(f.url, password)).status, 200);
});
test('hashes configured passwords, hides secrets in status and gates APIs while serving the login page', async t => {
  const f = await fixture(t); await f.server.start(options(f.port, { password: 'private-pass' }));
  const saved = await fs.readFile(f.configPath, 'utf8'); assert.ok(!saved.includes('private-pass')); assert.ok(JSON.parse(saved).password.digest);
  assert.equal((await fs.stat(f.configPath)).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(f.server.status()).includes('digest')); assert.ok(!JSON.stringify(f.server.status()).includes('secret'));
  assert.equal((await fetch(f.url + '/api/status').then(r => r.json())).verified, false);
  assert.equal((await fetch(f.url + '/api/anything')).status, 401);
  assert.equal((await fetch(f.url + '/%61pi/anything')).status, 401);
  assert.equal((await fetch(f.url + '/')).status, 200); assert.equal(f.seen.at(-1).cookie, '');
  for (const page of ['/movie/discover?section=classics', '/tv/discover?section=variety']) {
    assert.equal((await fetch(f.url + page)).status, 200); assert.equal(f.seen.at(-1).cookie, '');
  }
  assert.equal((await fetch(f.url + '/api/recommend/discovery?kind=movie&section=classics')).status, 401);
  assert.equal((await fetch(f.url + '/_next/static/test.js', { headers: { 'x-invoke-path': '/api/anything' } })).status, 200); assert.equal(f.seen.at(-1).cookie, ''); assert.equal(f.seen.at(-1).headers['x-invoke-path'], undefined);
});
test('LAN login accepts only the configured password, uses an independent HttpOnly cookie and supports logout', async t => {
  const f = await fixture(t); await f.server.start(options(f.port, { password: 'pass1234' }));
  assert.equal((await login(f.url, 'wrong')).status, 401);
  const accepted = await login(f.url, 'pass1234'); assert.equal(accepted.status, 200); const cookie = accepted.headers.get('set-cookie'); assert.ok(cookie.startsWith('yytv_lan_session=')); assert.ok(cookie.includes('HttpOnly')); assert.ok(cookie.includes('SameSite=Lax')); assert.ok(!cookie.includes('internal-only'));
  const headers = { cookie: cookie.split(';')[0] }; assert.equal((await fetch(f.url + '/api/status', { headers }).then(r => r.json())).verified, true); assert.equal((await fetch(f.url + '/api/anything', { headers })).status, 200);
  assert.equal((await fetch(f.url + '/api/anything', { headers: { cookie: 'ltv_session=internal-only' } })).status, 401);
  assert.equal((await fetch(f.url + '/api/anything', { headers: { cookie: 'yytv_lan_session=9999999999999.fake' } })).status, 401);
  const logout = await fetch(f.url + '/api/auth', { method: 'DELETE', headers }); assert.ok(logout.headers.get('set-cookie').includes('Max-Age=0'));
});
test('persists opt-in auto start and LAN sessions across restart, with password replacement invalidating old sessions', async t => {
  const f = await fixture(t); await f.server.start(options(f.port, { autoStart: true, password: 'first-pass' }));
  const cookie = (await login(f.url, 'first-pass')).headers.get('set-cookie').split(';')[0]; await f.server.stop();
  const restored = f.create(); t.after(() => restored.stop()); await restored.initialize(); assert.equal(restored.status().running, true);
  assert.equal((await fetch(f.url + '/api/status', { headers: { cookie } }).then(r => r.json())).verified, true);
  await restored.stop(); await restored.save(options(f.port, { password: 'next-pass' })); await restored.start();
  assert.equal((await fetch(f.url + '/api/anything', { headers: { cookie } })).status, 401); assert.equal((await login(f.url, 'first-pass')).status, 401); assert.equal((await login(f.url, 'next-pass')).status, 200);
});
test('can retain or remove a password explicitly without returning its value to the UI', async t => {
  const f = await fixture(t); await f.server.save(options(f.port, { password: 'keep-me' })); await f.server.save(options(f.port)); await f.server.start(); assert.equal((await login(f.url, 'keep-me')).status, 200);
  await f.server.stop(); await f.server.save(options(f.port, { password: '' })); await f.server.start(); assert.equal(f.server.status().passwordRequired, false); assert.equal((await fetch(f.url + '/api/status').then(r => r.json())).verified, true);
});
test('reports port conflicts without persisting a failed enable or taking down the backend', async t => {
  const f = await fixture(t), occupied = http.createServer(); await listen(occupied, f.port); t.after(() => close(occupied));
  await assert.rejects(f.server.start(options(f.port)), /已被占用/); assert.equal(f.server.status().running, false); await assert.rejects(fs.access(f.configPath));
  await close(occupied); await f.server.start(options(f.port)); assert.equal(f.server.status().running, true);
});
test('rejects untrusted hosts and cross-origin operations and does not trust forwarded client identities', async t => {
  const f = await fixture(t); await f.server.start(options(f.port));
  assert.equal((await raw(f.url + '/', { host: 'attacker.test:' + f.port })).status, 400);
  assert.equal((await raw(f.url + '/api/status', { origin: 'https://attacker.test' })).status, 403);
  assert.equal((await raw(f.url + '/api/status', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' })).status, 403);
  assert.equal((await raw(f.url + '/', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).status, 200);
  assert.equal((await fetch(f.url + '/api/status', { headers: { origin: f.url, 'x-forwarded-for': '8.8.8.8' } })).status, 200);
});
test('bounds password attempts per real peer and returns format/method errors without backend login', async t => {
  const f = await fixture(t); await f.server.start(options(f.port, { password: 'a-good-password' }));
  assert.equal((await fetch(f.url + '/api/auth', { method: 'PUT' })).status, 405);
  assert.equal((await fetch(f.url + '/api/auth', { method: 'POST', body: '{}' })).status, 400);
  for (let i = 0; i < 9; i++) assert.equal((await login(f.url, 'wrong')).status, 401);
  assert.equal((await login(f.url, 'a-good-password')).status, 429);
  assert.ok(!f.seen.some(request => request.url === '/api/auth'));
});
test('serializes enable/disable, prevents edits while active and releases its listening port', async t => {
  const f = await fixture(t); const statuses = await Promise.all([f.server.start(options(f.port)), f.server.start(options(f.port))]); assert.ok(statuses.every(s => s.running));
  await assert.rejects(f.server.save(options(f.port)), /先停止/);
  await Promise.all([f.server.stop(), f.server.stop()]); assert.equal(f.server.status().running, false);
  const replacement = http.createServer(); await listen(replacement, f.port); await close(replacement);
});
test('LAN browser cannot call the native-only source login bridge', async t => {
  const f = await fixture(t); await f.server.start(options(f.port));
  const response = await fetch(f.url + '/api/books/login', { method: 'POST', headers: { 'x-yytv-book-login': 'forged', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 403); assert.match(await response.text(), /仅供本机/);
});

test('shares authenticated reading data and resolves requests with Mac source rules', async t => {
  const requests = [], sourceId = 'comic-source-fixture';
  const source = { id: sourceId, bookSourceUrl: 'https://books.example/', header: '{"Cookie":"fixture-only"}' };
  const f = await fixture(t, request => {
    requests.push(request);
    if (request.part === 'reading') return { books: [], sources: [{ id: sourceId }] };
    if (request.part === 'reading-change') return { checking: true };
    return { source: request.sourceId === sourceId ? source : undefined };
  });
  await f.server.start(options(f.port, { password: 'fixture-password' }));
  const reading = f.url + '/api/lan/reading', books = f.url + '/api/books';
  assert.equal((await fetch(reading)).status, 401);
  const session = (await login(f.url, 'fixture-password')).headers.get('set-cookie').split(';')[0];
  const headers = { cookie: session, 'Content-Type': 'application/json' };
  assert.deepEqual(await fetch(reading, { headers }).then(r => r.json()), { books: [], sources: [{ id: sourceId }] });
  const post = (url, body) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.deepEqual(await post(reading, { action: 'check' }).then(r => r.json()), { checking: true });
  assert.equal((await post(books, { source, action: 'search' })).status, 400);
  assert.equal((await post(books, { sourceId: 'book-source-inactive', action: 'search' })).status, 404);
  const forwarded = await post(books, { sourceId, source: { header: 'not-a-Mac-rule' }, action: 'search' }).then(r => r.json());
  assert.deepEqual(forwarded.source, source);
  assert.equal(f.seen.at(-1).headers['x-yytv-lan-reading'], '1');
  assert.deepEqual(requests.at(-1), { part: 'reading-source', sourceId });
  await f.server.stop();
  await f.server.start(options(f.port, { categories: ['movie'], password: '' }));
  assert.equal((await fetch(reading)).status, 404);
  assert.equal((await post(books, { sourceId, action: 'search' })).status, 404);
});

test('shares H only when enabled and keeps native account and cache controls on the Mac', async t => {
  const requests = [];
  const library = { sources: [{ key: 'h-fixture' }], favorites: [], animeLinks: [], history: [{ id: 'viewed' }] };
  const catalog = { movie: [{ id: 'movie' }], anime: [{ id: 'anime' }] };
  const f = await fixture(t, request => {
    requests.push(request);
    return request.part === 'catalog' ? catalog : request.part === 'history' ? {} : library;
  });
  await f.server.start(options(f.port, { password: 'lan-fixture' }));
  assert.equal((await fetch(f.url + '/api/status').then(r => r.json())).lanAdultPageEnabled, false);
  assert.equal((await fetch(f.url + '/adult')).status, 404);
  const accepted = await login(f.url, 'lan-fixture');
  const headers = { cookie: accepted.headers.get('set-cookie').split(';')[0] };
  const search = extra => fetch(f.url + '/api/search', { method: 'POST', body: '{}', headers: { ...headers, ...extra } });
  assert.equal((await fetch(f.url + '/watch?kind=adult', { headers })).status, 404);
  const libraryURL = f.url + '/api/lan/h-library';
  const catalogURL = libraryURL + '/catalog';
  const historyURL = libraryURL + '/history';
  assert.equal((await fetch(libraryURL, { headers })).status, 404);
  assert.equal((await fetch(catalogURL, { headers })).status, 404);
  assert.equal((await fetch(historyURL, { headers, method: 'POST' })).status, 404);
  await search();
  assert.equal(f.seen.at(-1).headers['x-yytv-lan-h-disabled'], '1');
  await f.server.stop();

  await f.server.start(options(f.port, { showAdultPage: true }));
  assert.equal(JSON.parse(await fs.readFile(f.configPath, 'utf8')).showAdultPage, true);
  assert.equal((await fetch(f.url + '/api/status').then(r => r.json())).lanAdultPageEnabled, true);
  assert.equal((await fetch(f.url + '/adult')).status, 200);
  assert.equal(f.seen.at(-1).cookie, '');
  assert.equal((await fetch(f.url + '/api/hg/ranks')).status, 401);
  assert.equal((await fetch(libraryURL)).status, 401);
  assert.equal((await fetch(catalogURL)).status, 401);
  assert.equal((await fetch(historyURL, { method: 'POST' })).status, 401);
  assert.deepEqual(requests, []);
  assert.deepEqual(await fetch(libraryURL, { headers }).then(response => response.json()), library);
  assert.deepEqual(requests, [{ part: 'library', change: undefined }]);
  const catalogResponse = await fetch(catalogURL, { headers });
  assert.equal(catalogResponse.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await catalogResponse.json(), catalog);
  const favorite = { item: { name: 'fixture' }, section: 'short', ids: ['fixture'], selected: true };
  const change = (body, origin = f.url) => fetch(libraryURL, { method: 'POST', body: JSON.stringify(body),
    headers: { ...headers, origin, 'content-type': 'application/json' } });
  assert.equal((await change(favorite, 'https://other.example')).status, 403);
  assert.equal((await change({ ...favorite, selected: 1 })).status, 400);
  assert.equal((await change(favorite)).status, 200);
  const historyChange = data => fetch(historyURL, { method: 'POST', body: JSON.stringify(data),
    headers: { ...headers, origin: f.url, 'content-type': 'application/json' } });
  assert.equal((await fetch(catalogURL, { headers, method: 'POST' })).status, 405);
  assert.equal((await fetch(historyURL, { headers })).status, 405);
  assert.equal((await historyChange({ entry: { id: 'viewed' }, remove: 'viewed' })).status, 400);
  assert.equal((await historyChange({ remove: 'viewed' })).status, 200);
  assert.deepEqual(requests, [
    { part: 'library', change: undefined }, { part: 'catalog', change: undefined },
    { part: 'library', change: favorite }, { part: 'history', change: { remove: 'viewed' } },
  ]);
  for (const route of ['/adult', '/watch?kind=adult', '/api/detail?kind=adult', '/api/hg/ranks']) {
    assert.equal((await fetch(f.url + route, { headers })).status, 200);
    assert.equal(f.seen.at(-1).cookie, 'ltv_session=internal-only');
  }
  await search({ 'x-yytv-lan-h-disabled': '1' });
  assert.equal(f.seen.at(-1).headers['x-yytv-lan-h-disabled'], undefined);
  for (const [route, method] of [['/api/javdb-accounts', 'GET'], ['/api/javdb-app', 'POST'],
    ['/api/javdb-app/captcha', 'POST'], ['/api/adult-metadata?section=movie', 'DELETE']]) {
    assert.equal((await fetch(f.url + route, { method, headers })).status, 403);
  }
});

test('shares ordinary VOD sources after LAN authentication even when H is off', async t => {
  const snapshot = { sources: [{ key: 'movies', vodKinds: ['movie'] }] };
  const requests = [];
  const f = await fixture(t, request => { requests.push(request); return snapshot; });
  await f.server.start(options(f.port, { password: 'lan-fixture', showAdultPage: false }));
  const url = f.url + '/api/lan/vod-sources';
  assert.equal((await fetch(url)).status, 401);
  assert.deepEqual(requests, []);
  const loggedIn = await login(f.url, 'lan-fixture');
  const headers = { cookie: loggedIn.headers.get('set-cookie').split(';')[0] };
  assert.equal((await fetch(url, { method: 'POST', headers })).status, 405);
  const response = await fetch(url, { headers });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), snapshot);
  assert.deepEqual(requests, [{ part: 'vod-sources' }]);
});

test('persists selected web categories and gates their pages and scoped source list', async t => {
  const snapshot = { sources: [{ key: 'mixed', vodKinds: ['movie', 'tv'] }, { key: 'anime', scope: 'anime' }] };
  const f = await fixture(t, () => snapshot);
  assert.throws(() => validateOptions(options(f.port, { categories: ['movie', 'movie'] })), /栏目/);
  assert.throws(() => validateOptions(options(f.port, { categories: ['nope'] })), /栏目/);
  await f.server.save(options(f.port, { categories: ['short', 'movie'] }));
  assert.deepEqual(JSON.parse(await fs.readFile(f.configPath, 'utf8')).categories, ['movie', 'short']);
  const restored = f.create();
  t.after(() => restored.stop());
  await restored.initialize();
  assert.deepEqual(restored.status().categories, ['movie', 'short']);
  await restored.start();
  const read = (path, init) => fetch(f.url + path, init);
  assert.deepEqual((await read('/api/status').then(response => response.json())).lanCategories, ['movie', 'short']);
  for (const path of ['/?kind=tv', '/anime/ranking', '/watch?kind=anime', '/api/detail?kind=tv',
    '/api/recommend/featured?kind=tv', '/api/recommend/monthly-anime', '/library/read', '/api/books', '/adult']) {
    assert.equal((await read(path)).status, 404, path);
  }
  for (const path of ['/', '/?kind=movie', '/movie/discover', '/watch?kind=movie']) assert.equal((await read(path)).status, 200, path);
  const list = await read('/api/lan/vod-sources').then(response => response.json());
  assert.deepEqual(list, { sources: [{ key: 'mixed', vodKinds: ['movie'] }] });
  const short = await read('/short-drama', { redirect: 'manual' });
  assert.equal(short.status, 302);
  assert.equal(short.headers.get('location'), 'https://hongguoduanju.com/');
  await read('/api/search', { method: 'POST', body: '{}', headers: { 'x-yytv-lan-vod-kinds': 'tv' } });
  assert.equal(f.seen.at(-1).headers['x-yytv-lan-vod-kinds'], 'movie');
});

test('migrates legacy H preference without changing existing ordinary web categories', async t => {
  const f = await fixture(t);
  await fs.mkdir(path.dirname(f.configPath), { recursive: true });
  await fs.writeFile(f.configPath, JSON.stringify({ port: f.port, autoStart: false, showAdultPage: true, secret: 'a'.repeat(64) }));
  await f.server.initialize();
  assert.deepEqual(f.server.status().categories, ['movie', 'tv', 'anime', 'library', 'adult']);
  assert.equal(f.server.status().showAdultPage, true);
});
