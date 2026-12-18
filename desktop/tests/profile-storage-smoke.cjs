// Packaged App acceptance with an isolated profile and original metadata fixtures.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..'), output = process.env.YYTV_PROFILE_STORAGE_OUTPUT || path.join(root, '.desktop/profile-preservation-20261028/native');
const executablePath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const report = { checks: [], errors: [], normalProfileModified: false }, pass = name => { report.checks.push(name); console.log('PASS', name); };
const origin = 'https://libretv.localhost'; let app, page, profile, server;
const write = async (name, value) => { const file = path.join(profile, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, value); };
async function launch() {
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile }; for (const n of ['GH_TOKEN', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[n];
  app = await _electron.launch({ executablePath, env, timeout: 60000 }); page = await app.firstWindow(); page.on('pageerror', e => report.errors.push(e.message));
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.webContents.setBackgroundThrottling(false); });
  await page.waitForURL(origin + '/**', { timeout: 60000 });
  await page.goto(origin + '/library?section=shelf');
  await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
  await page.waitForFunction(() => new Promise(resolve => { const q = indexedDB.open('yytv-library'); q.onsuccess = () => { const db = q.result; const ok = db.objectStoreNames.contains('books'); db.close(); resolve(ok); }; q.onerror = () => resolve(false); }));
}
const dbOp = (database, table, rows) => page.evaluate(({ database, table, rows }) => new Promise((resolve, reject) => {
  const q = indexedDB.open(database); q.onerror = () => reject(q.error); q.onsuccess = () => {
    const db = q.result, tx = db.transaction(table, rows ? 'readwrite' : 'readonly'), store = tx.objectStore(table);
    if (rows) { for (const row of rows) store.put(row); tx.oncomplete = () => { db.close(); resolve(); }; }
    else { const r = store.getAll(); r.onsuccess = () => { db.close(); resolve(r.result); }; }
    tx.onerror = () => { db.close(); reject(tx.error); };
  };
}), { database, table, rows });
async function shutdown() { const child = app.process(); await app.close(); app = null; await expect.poll(() => child.exitCode !== null || child.signalCode !== null, { timeout: 20000 }).toBe(true); }
(async () => {
  await fs.mkdir(output, { recursive: true }); profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-maintenance-native-')));
  report.profile = profile;
  const id = 'a'.repeat(24), backup = `Backups/before-directory-migration-${id}/LibreTV`;
  await write('profile-migration.json', JSON.stringify({ schemaVersion: 1, completedAt: new Date().toISOString(), from: 'LibreTV', to: 'YYTV', backup }));
  await write(backup + '/Cache/old', 'disposable cache'); await write(backup + '/Runtime/old', 'disposable runtime');
  await write(backup + '/IndexedDB/data', 'retained historical progress');
  await write('Metadata/books/verification/session.key', Buffer.alloc(32, 7));
  await write('Metadata/books/verification/fixture.json', 'encrypted-session-fixture');
  const retained = ['Runtime/old-runtime-fixture/keep', 'Updates/jobs/' + 'b'.repeat(48) + '/payload/keep', 'Metadata/books/catalog-v1.json.part', 'Maintenance/state.json'];
  for (const name of retained) { await write(name, 'original-retained-fixture'); await fs.utimes(path.join(profile, name), new Date(0), new Date(0)); }
  const verifyRetained = async () => {
    for (const name of retained) assert.equal(await fs.readFile(path.join(profile, name), 'utf8'), 'original-retained-fixture');
    assert.equal(await fs.readFile(path.join(profile, backup, 'Cache/old'), 'utf8'), 'disposable cache');
    assert.equal(await fs.readFile(path.join(profile, backup, 'Runtime/old'), 'utf8'), 'disposable runtime');
  };
  try {
    await launch();
    await verifyRetained();
    assert.equal(await app.evaluate(({ app }) => app.commandLine.getSwitchValue('disk-cache-size')), '');
    assert.equal(await fs.readFile(path.join(profile, backup, 'IndexedDB/data'), 'utf8'), 'retained historical progress');
    pass('Packaged startup leaves HTTP cache without an App quota and preserves migration backups, old runtime, abandoned update payload and stale metadata parts');
    const now = Date.now(), history = { id: 'maintenance-video', sourceKey: 'maintenance-source', vodId: 'show', title: '原创维护验收', episodeIndex: 2, playbackPosition: 42, duration: 600, timestamp: now, kind: 'tv' };
    const progress = { key: 'maintenance-source_show_2', position: 42, duration: 600, timestamp: now };
    const followed = { id: 'maintenance-follow', title: '原创维护验收', kind: 'tv', addedAt: now, updatedAt: now };
    const book = { id: 'maintenance-book', sourceId: 'book-source-maintenance', sourceName: '维护验收', bookUrl: 'https://maintenance.example/book', name: '原创书架验收', author: 'YY', kind: 'web', status: 'completed', onShelf: true, followed: true, addedAt: now, updatedAt: now, progress: { chapterUrl: 'https://maintenance.example/chapter/2', chapterTitle: '第二章', chapterIndex: 1, offset: 0.3, updatedAt: now } };
    const bookSource = { id: 'book-source-maintenance', bookSourceName: '原创维护书源', bookSourceUrl: 'https://maintenance.example', bookSourceType: 0, enabled: false, searchUrl: '/search?q={{key}}', ruleSearch: { bookList: '.book', name: 'h2@text' }, ruleToc: { chapterList: 'a' }, ruleContent: { content: '#text@text' } };
    await dbOp('libretv', 'history', [history]); await dbOp('libretv', 'progress', [progress]); await dbOp('libretv', 'follows', [followed]); await dbOp('yytv-library', 'books', [book]);
    await dbOp('yytv-library', 'sources', [bookSource]);
    await page.evaluate(() => { window.dispatchEvent(new Event('beforeunload')); const old = JSON.parse(localStorage.getItem('libretv-settings') || '{}'); old.state = { ...old.state, autoplayNext: false, customAPIs: [{ key: 'maintenance-video-source', name: '原创维护片源', url: 'https://maintenance.example/api.php/provide/vod' }], selectedKeys: [] }; localStorage.setItem('libretv-settings', JSON.stringify(old)); });
    await page.reload();
    await app.evaluate(async ({ session }) => { await session.defaultSession.cookies.set({ url: 'https://libretv.localhost', name: 'maintenance_persistent', value: 'fixture', secure: true, expirationDate: Date.now() / 1000 + 86400 }); });
    server = http.createServer((_req, res) => { res.writeHead(200, { 'Cache-Control': 'public, max-age=86400', 'Content-Type': 'text/plain' }); res.end('original cache fixture\n'.repeat(4000)); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/fixture`;
    await app.evaluate(async ({ session }, url) => { await (await session.defaultSession.fetch(url)).arrayBuffer(); }, url);
    await expect.poll(() => app.evaluate(({ session }) => session.defaultSession.getCacheSize()), { timeout: 10000 }).toBeGreaterThan(0);
    const cleared = await app.evaluate(async ({ app, session }) => {
      const require = process.mainModule.require.bind(process.mainModule), { HttpCache } = require(app.getAppPath() + '/http-cache.cjs');
      const before = await session.defaultSession.getCacheSize();
      await new HttpCache(app.getPath('userData'), session.defaultSession).clearAll(); return { before };
    });
    assert(cleared.before > 0);
    assert.equal((await dbOp('libretv', 'progress')).find(v => v.key === progress.key).position, 42);
    assert.equal((await dbOp('yytv-library', 'books')).find(v => v.id === book.id).progress.chapterIndex, 1);
    assert.equal(await app.evaluate(async ({ session }) => (await session.defaultSession.cookies.get({ name: 'maintenance_persistent' }))[0]?.value), 'fixture');
    pass('Real Electron HTTP cache clear preserves cookies, video progress and book progress');
    await shutdown(); await launch();
    assert.equal((await dbOp('libretv', 'history')).find(v => v.id === history.id).playbackPosition, 42);
    assert.equal((await dbOp('libretv', 'follows')).some(v => v.id === followed.id), true);
    const saved = (await dbOp('yytv-library', 'books')).find(v => v.id === book.id); assert.equal(saved.onShelf, true); assert.equal(saved.progress.offset, 0.3);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state.autoplayNext), false);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state.customAPIs[0].key), 'maintenance-video-source');
    assert.deepEqual((await dbOp('yytv-library', 'sources')).find(v => v.id === bookSource.id), bookSource);
    assert.equal(await app.evaluate(async ({ session }) => (await session.defaultSession.cookies.get({ name: 'maintenance_persistent' }))[0]?.value), 'fixture');
    assert.deepEqual(await fs.readFile(path.join(profile, 'Metadata/books/verification/session.key')), Buffer.alloc(32, 7));
    assert.equal(await fs.readFile(path.join(profile, 'Metadata/books/verification/fixture.json'), 'utf8'), 'encrypted-session-fixture');
    pass('A complete quit and restart retains configuration, follow, shelf membership, reading and playback positions, login cookie and encryption key');
    await verifyRetained();
    const runtimes = (await fs.readdir(path.join(profile, 'Runtime'))).filter(name => name !== 'old-runtime-fixture'); assert.equal(runtimes.length, 1);
    const runtime = path.join(profile, 'Runtime', runtimes[0]);
    await fs.access(path.join(runtime, 'book-ocr/common.onnx')); await fs.access(path.join(runtime, 'book-ocr/common_old.onnx')); await assert.rejects(fs.access(path.join(runtime, '.desktop')), { code: 'ENOENT' });
    pass('Runtime retains one complete OCR model set without the traced development duplicate');
    await page.screenshot({ path: path.join(output, 'after.png') }); await shutdown(); await verifyRetained(); assert.deepEqual(report.errors, []); report.success = true;
  } catch (error) { report.success = false; report.failure = error.stack; await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw error; }
  finally {
    await app?.close().catch(() => {}); await new Promise(resolve => server ? server.close(resolve) : resolve());
    await fs.cp(path.join(profile, 'Logs'), path.join(output, 'logs'), { recursive: true }).catch(() => {});
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    if (report.success) await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
