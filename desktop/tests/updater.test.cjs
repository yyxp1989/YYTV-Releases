const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { verifyManifest, compareVersions, visibleUpdateNotes, releaseUrl, APP_ID, inspectZip } = require('../update-manifest.cjs');
const { Updater, githubFetch } = require('../updater.cjs');
const pair = crypto.generateKeyPairSync('ed25519'), trust = { keyId: 'qa', publicKey: pair.publicKey };
const payload = patch => ({ version: '2.0.2', appId: APP_ID, platform: 'darwin', arch: 'arm64', protocol: 1, minOS: '13.0', filename: 'YYTV-2.0.2-apple-silicon.zip', url: releaseUrl('2.0.2', 'YYTV-2.0.2-apple-silicon.zip'), sha256: 'a'.repeat(64), size: 4096, notes: 'Update notes', publishedAt: '2026-10-23T00:00:00Z', ...patch });
const sign = data => { const bytes = Buffer.from(JSON.stringify(data)); return { schemaVersion: 1, keyId: 'qa', payload: bytes.toString('base64'), signature: crypto.sign(null, bytes, pair.privateKey).toString('base64') }; };
test('stable version ordering does not compare lexically and rejects pre-releases or malformed input', () => {
  assert.equal(compareVersions('2.0.10', '2.0.2'), 1); assert.equal(compareVersions('2.0.2', '2.0.2'), 0);
  for (const version of ['02.0.2', '2.0.3-beta', '2.0', '9007199254740999.0.0', null]) assert.throws(() => compareVersions(version, '2.0.0'));
});
test('release payload must be signed by the pinned public key before any metadata is trusted', () => {
  const envelope = sign(payload()); assert.equal(verifyManifest(envelope, trust, '2.0.2', '2.0.1').version, '2.0.2');
  assert.throws(() => verifyManifest({ ...envelope, payload: Buffer.from(JSON.stringify(payload({ notes: 'tampered' }))).toString('base64') }, trust, '2.0.2', '2.0.1'), /签名/);
  assert.throws(() => verifyManifest(envelope, { ...trust, publicKey: crypto.generateKeyPairSync('ed25519').publicKey }, '2.0.2', '2.0.1'), /签名/);
  assert.throws(() => verifyManifest({ ...envelope, keyId: 'other' }, trust, '2.0.2', '2.0.1'));
});
test('even signed payloads cannot downgrade, change app identity, architecture or download origin', () => {
  for (const patch of [{ arch: 'x64' }, { appId: 'another.app' }, { platform: 'win32' }, { minOS: '15.0' }, { protocol: 2 }, { url: 'https://evil.test/a.zip' }, { filename: '../x.zip' }, { size: 0 }, { sha256: 'invalid' }, { notes: 123 }]) assert.throws(() => verifyManifest(sign(payload(patch)), trust, '2.0.2', '2.0.1'));
  assert.throws(() => verifyManifest(sign(payload()), trust, '2.0.2', '2.0.2'));
  assert.throws(() => verifyManifest(sign(payload()), trust, '2.0.3', '2.0.1'));
});
test('network redirects never leave GitHub HTTPS or carry embedded credentials', async () => {
  for (const target of ['http://github.com/test', 'https://evil.test/x', 'https://user:secret@github.com/x', 'https://github.com:444/x']) {
    let calls = 0;
    await assert.rejects(githubFetch('https://github.com/a', {}, async () => { calls++; return new Response('', { status: 302, headers: { location: target } }); }), /不可信/);
    assert.equal(calls, 1);
  }
});
async function setup(t, fetchImpl) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-updater-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const updater = new Updater({ version: '2.0.1', appPath: path.join(root, 'YYTV.app'), userData: path.join(root, 'profile'), fetchImpl, trustConfig: trust, prepare: async () => '/', quit: () => assert.fail('failed updates must not quit') });
  await updater.initialize(); return { root, updater };
}
test('only uninstalled releases appear, even for old unbounded or plain text manifests', () => {
  const log = ['v3.7.9 · 九', 'v3.7.10 · 十', 'v3.7.10 · 十', 'v3.7.10 · 另一项',
    'v3.7.8 · 八', 'v3.7.7 · 七', 'v3.7.6 · 六', 'v3.7.5 · 五', 'v3.7.11 · 未来'].join('\r\n');
  const latest = {version:'3.7.10', lines:['十', '另一项']};
  assert.deepEqual(visibleUpdateNotes(log, '3.7.10', '3.7.9'), [latest]);
  assert.deepEqual(visibleUpdateNotes(log, '3.7.10', '3.7.8'), [latest,{version:'3.7.9',lines:['九']}]);
  assert.deepEqual(visibleUpdateNotes(log, '3.7.10', '3.4.0').map(g=>g.version),
    ['3.7.10','3.7.9','3.7.8','3.7.7','3.7.6','3.7.5']);
  assert.deepEqual(visibleUpdateNotes('v3.8.2 · 优化 播放。\nv3.8.3 · 优化播放\nv3.8.2 · 修复收藏',
    '3.8.3', '3.8.1', { '3.8.3': '2026-12-18' }), [
    { version: '3.8.3', date: '2026-12-18', lines: ['优化播放'] },
    { version: '3.8.2', lines: ['修复收藏'] },
  ]);
  assert.deepEqual(visibleUpdateNotes('v3.7.10', '3.7.10', '3.7.9'), []);
  assert.deepEqual(visibleUpdateNotes('更新说明', '3.7.10', '3.7.9'), [{version:'3.7.10',lines:['更新说明']}]);
});

test('checks coalesce, verify signatures and show the offer despite a legacy ignored version', async t => {
  let requests = 0;
  const { updater } = await setup(t, async url => { requests++; await new Promise(r => setTimeout(r, 5)); return Response.json(url.includes('api.github.com') ? { tag_name: 'v2.0.2', draft: false, prerelease: false, assets: [{ name: 'yytv-update.json', state: 'uploaded' }] } : sign(payload())); });
  updater.preferences.dismissedVersion = '2.0.2';
  await Promise.all([updater.check(), updater.check()]);
  assert.equal(requests, 2);
  assert.equal(updater.snapshot().phase, 'available');
  assert.deepEqual(updater.snapshot().noteGroups, [{version:'2.0.2',lines:['Update notes']}]);
  assert.equal(updater.snapshot().prompt, true);
  updater.stop();
});
test('update checks explain network failures in Chinese and preserve the separate rate-limit message', async t => {
  let fault;
  const { updater } = await setup(t, async () => {
    if (fault instanceof Error) throw fault;
    return fault;
  });
  for (const [failure, message] of [
    [new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }), '暂时无法连接更新服务器。请运行 Clash 国际代理后再次尝试。'],
    [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), '连接更新服务器超时。请运行 Clash 国际代理后再次尝试。'],
    [new Response(null, { status: 504 }), '连接更新服务器超时。请运行 Clash 国际代理后再次尝试。'],
    [new Response(null, { status: 403 }), '暂时无法连接更新服务器。请运行 Clash 国际代理后再次尝试。'],
    [new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 'GitHub 暂时限制请求，请稍后重试。'],
    [new Response('<html>not JSON</html>'), '更新服务器返回的版本信息无效，请稍后重试。'],
  ]) {
    fault = failure;
    const state = await updater.check();
    assert.equal(state.phase, 'error');
    assert.equal(state.message, message);
    assert.equal(state.checkConnectionError, message.includes('Clash') ? message : undefined);
  }
});

test('an interrupted download shows the connection hint without leaving a partial update', async t => {
  const { updater } = await setup(t, async () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('terminated')); },
  })));
  updater.available = { data: payload(), envelope: sign(payload()) };
  updater.preflight = async () => {};
  const state = await updater.install();
  assert.equal(state.phase, 'error');
  assert.equal(state.message, '暂时无法连接更新服务器。请运行 Clash 国际代理后再次尝试。');
  assert.deepEqual(await fs.readdir(path.join(updater.root, 'jobs')), []);
});

test('an existing installation failure uses Chinese UI copy without showing the raw helper output', async t => {
  const { updater } = await setup(t, async () => Response.json({}));
  await fs.mkdir(updater.appPath);
  const result = { appPath: updater.appPath, at: Date.now(), version: '2.0.2', fromVersion: '2.0.1', status: 'rolled-back' };
  const file = path.join(updater.root, 'result.json');
  await fs.writeFile(file, JSON.stringify({ ...result, message: 'Command failed: /usr/bin/codesign /private/fixture/YYTV.app' }));
  await updater.readResult();
  assert.equal(updater.snapshot().message, '新版未能完成安装，已恢复旧版。请重新检查更新后再试。');
  await fs.writeFile(file, JSON.stringify({ ...result, status: 'error', message: 'Command failed；恢复未完成：Cannot move file' }));
  await updater.readResult();
  assert.match(updater.snapshot().message, /旧版也未能恢复。请重新安装/);
  await fs.writeFile(file, JSON.stringify({ ...result, status: 'error', errorCode: 'icloud-profile-unavailable' }));
  await updater.readResult();
  assert.equal(updater.snapshot().message, 'iCloud 资料未能下载。请在 Finder 下载 YYTV 资料目录后重试。');
});

test('malformed or unsigned releases cannot become installable', async t => {
  const { updater } = await setup(t, async url => Response.json(url.includes('api.github.com') ? { tag_name: 'v2.0.2', assets: [{ name: 'yytv-update.json', state: 'uploaded' }] } : { schemaVersion: 1, payload: 'broken' }));
  await updater.check(); assert.equal(updater.snapshot().phase, 'error'); await assert.rejects(updater.install(), /检查/);
});
test('installation results survive equivalent filesystem aliases and acknowledgement persists', async t => {
  const { root, updater } = await setup(t, async () => Response.json({}));
  await fs.mkdir(updater.appPath); const alias = path.join(root, 'app-alias'); await fs.symlink(updater.appPath, alias);
  await fs.writeFile(path.join(updater.root, 'result.json'), JSON.stringify({ appPath: alias, at: Date.now(), status: 'updated', version: '2.0.1', fromVersion: '2.0.0', backup: '/backup' }));
  await updater.readResult(); assert.equal(updater.snapshot().phase, 'updated'); assert.equal(updater.snapshot().prompt, true);
  await updater.dismiss(); await updater.readResult(); assert.equal(updater.snapshot().prompt, false);
});
test('successful installation removes the exact verified archive and leaves newer cached versions alone', async t => {
  const { updater } = await setup(t, async () => Response.json({}));
  await fs.mkdir(updater.appPath);
  const cache = updater.localUpdateCache(), hash = 'a'.repeat(64);
  await fs.mkdir(cache, { recursive: true });
  const installed = path.join(cache, `update-2.0.1-${hash}.zip`);
  const newer = path.join(cache, `update-2.0.2-${hash}.zip`);
  await fs.writeFile(installed, 'installed');
  await fs.writeFile(newer, 'newer');
  await fs.writeFile(path.join(updater.root, 'result.json'), JSON.stringify({
    appPath: updater.appPath, at: Date.now(), status: 'updated', version: '2.0.1', fromVersion: '2.0.0', archiveSHA256: hash,
  }));
  await updater.readResult();
  await assert.rejects(fs.access(installed), { code: 'ENOENT' });
  assert.equal(await fs.readFile(newer, 'utf8'), 'newer');
});
test('an old installation result cannot overwrite a connection failure from a new check', async t => {
  const { updater } = await setup(t, async () => { throw new TypeError('fetch failed'); });
  await fs.mkdir(updater.appPath);
  await fs.writeFile(path.join(updater.root, 'result.json'), JSON.stringify({
    appPath: updater.appPath, at: Date.now(), version: '2.0.1', fromVersion: '2.0.0', status: 'updated',
  }));
  assert.equal(await updater.readResult(), true);
  await updater.check();
  assert.equal(await updater.readResult(), true);
  assert.equal(updater.snapshot().phase, 'error');
  assert.match(updater.snapshot().checkConnectionError, /Clash/);
});

test('corrupt downloads leave the installed app untouched and remove partial files', async t => {
  const { root, updater } = await setup(t, async () => new Response(Buffer.alloc(4096)));
  await fs.mkdir(path.join(root, 'YYTV.app')); await fs.writeFile(path.join(root, 'YYTV.app/keep'), 'old-app');
  updater.available = { data: payload(), envelope: sign(payload()) }; updater.preflight = async () => {};
  const result = await updater.install(); assert.equal(result.phase, 'error'); assert.match(result.message, /完整性/);
  assert.equal(await fs.readFile(path.join(root, 'YYTV.app/keep'), 'utf8'), 'old-app'); assert.deepEqual(await fs.readdir(path.join(updater.root, 'jobs')), []);
  assert.deepEqual(await fs.readdir(updater.localUpdateCache()), []);
});
test('user cancellation aborts an in-flight body without quitting or retaining a partial download', async t => {
  const { updater } = await setup(t, async (_url, options) => new Response(new ReadableStream({ start(controller) { options.signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError'))); } })));
  updater.available = { data: payload(), envelope: sign(payload()) }; updater.preflight = async () => {};
  const operation = updater.install(); while (updater.snapshot().phase !== 'downloading') await new Promise(r => setTimeout(r, 1));
  await new Promise(r => setTimeout(r, 5)); updater.cancel(); const result = await operation;
  assert.equal(result.phase, 'available'); assert.equal(result.message, '已取消下载'); assert.deepEqual(await fs.readdir(path.join(updater.root, 'jobs')), []);
  assert.deepEqual(await fs.readdir(updater.localUpdateCache()), []);
});

function zip(entries) {
  const locals = [], directory = []; let offset = 0;
  for (const [name, content = '', symlink = false] of entries) {
    const n = Buffer.from(name), bytes = Buffer.from(content), local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(n.length, 26);
    locals.push(local, n, bytes); const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(symlink ? (0xa1ff0000 >>> 0) : 0, 38); central.writeUInt32LE(offset, 42); directory.push(central, n); offset += local.length + n.length + bytes.length;
  }
  const d = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...locals, d, end]);
}
test('retry after verification failure reuses an intact local ZIP across restarts and redownloads changed bytes', async t => {
  const bytes = zip([['YYTV.app/Contents/Contents-Test', 'a'.repeat(4096)]]);
  let downloads = 0;
  const fetchImpl = async () => { downloads++; return new Response(bytes); };
  const { root, updater } = await setup(t, fetchImpl);
  await fs.mkdir(updater.appPath);
  const data = payload({ size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  const configure = instance => { instance.available = { data, envelope: sign(data) }; instance.preflight = async () => {}; };
  configure(updater);
  const initial = await updater.install();
  assert.equal(initial.phase, 'error');
  assert.equal(downloads, 1);
  const afterRestart = new Updater({ version: updater.version, appPath: updater.appPath, userData: updater.userData, fetchImpl });
  await afterRestart.initialize();
  configure(afterRestart);
  const retry = await afterRestart.install();
  assert.equal(retry.phase, 'error');
  assert.equal(downloads, 1);
  const [name] = await fs.readdir(afterRestart.localUpdateCache());
  await fs.writeFile(path.join(afterRestart.localUpdateCache(), name), Buffer.alloc(bytes.length));
  await afterRestart.install();
  assert.equal(downloads, 2);
  assert.deepEqual(await fs.readFile(path.join(afterRestart.localUpdateCache(), name)), bytes);
  assert.deepEqual(await fs.readdir(path.join(root, 'profile/Updates/jobs')), []);
});
test('archive inspection rejects path traversal and symlink escapes before extraction', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-zip-unit-')); t.after(() => fs.rm(root, { recursive: true, force: true })); const file = path.join(root, 'app.zip');
  for (const entries of [[['../outside', 'x']], [['YYTV.app/../outside', 'x']], [['YYTV.app/link', '../../outside', true]], [['YYTV.app/link', 'Contents', true], ['YYTV.app/link/evil', 'x']], [['YYTV.app/a', 'x'], ['YYTV.app/a', 'y']]]) { await fs.writeFile(file, zip(entries)); await assert.rejects(inspectZip(file)); }
  await fs.writeFile(file, zip([['YYTV.app/'], ['YYTV.app/Contents/'], ['YYTV.app/Contents/link', 'safe', true]])); assert.equal((await inspectZip(file)).count, 3);
});

test('software checks start after 1.5 seconds, poll every two hours, and check on wake only when due', async t => {
  const { UPDATE_CHECK_INTERVAL_MS } = require('../updater.cjs');
  assert.equal(UPDATE_CHECK_INTERVAL_MS, 2 * 60 * 60 * 1000);
  const { updater } = await setup(t, async () => Response.json({}));
  let calls = 0; updater.check = async () => { calls++; updater.state.checkedAt = Date.now(); return updater.snapshot(); };
  updater.start(); t.after(() => updater.stop());
  assert.ok(updater.startTimer._idleTimeout >= 1_490 && updater.startTimer._idleTimeout <= 1_500);
  await updater.checkIfDue(); assert.equal(calls, 0);
  assert.equal(updater.timer._idleTimeout, UPDATE_CHECK_INTERVAL_MS);
  updater.state.checkedAt = Date.now(); await updater.checkIfDue(); assert.equal(calls, 0);
  updater.state.checkedAt = Date.now() - UPDATE_CHECK_INTERVAL_MS; await updater.checkIfDue(); assert.equal(calls, 1);
  await updater.check(); assert.equal(calls, 2);
});
