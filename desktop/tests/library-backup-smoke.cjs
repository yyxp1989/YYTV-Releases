// Exercises real packaged-App controls with original fixtures and mocked source responses.
// Uses an isolated profile; never reads or changes the installed App or normal user data.
const { _electron, expect } = require('@playwright/test');
const { openBookSourceSettings } = require('./open-book-source-settings.cjs');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const output = process.env.YYTV_BACKUP_TEST_OUTPUT || path.join(root, '.desktop/library-backup-20261027/native');
const executablePath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const report = { checks: [], errors: [] }, pass = label => { report.checks.push(label); console.log('PASS ' + label); };
const hash = value => { let a = 2166136261, b = 5381; for (const c of value) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`; };
const source = (type, n, group = 'independent') => ({ bookSourceName: `验收-${group}-${type === 2 ? '漫画' : '文本'}-${n}`, bookSourceType: type, bookSourceUrl: `https://backup-fixture-${n}.example/${group}/`, bookSourceGroup: '原始规则分类', enabled: n !== 2, preferred: n === 1, searchUrl: '/search?q={{key}}', ruleSearch: { bookList: '.book', name: 'h2@text' }, ruleToc: { chapterList: 'a' }, ruleContent: { content: type === 2 ? 'img@src' : '#text@text' } });
const fixtures = [0, 2].flatMap(type => [1, 2].map(n => source(type, n)));
const clean = value => JSON.parse(JSON.stringify(value));
let app, page, manager, profile;
(async () => {
  await fs.mkdir(output, { recursive: true }); profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-library-backup-'));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[name];
  app = await _electron.launch({ executablePath, env, timeout: 60000 }); page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.webContents.setBackgroundThrottling(false); });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForURL('https://libretv.localhost/**', { timeout: 60000 });
  await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
  await page.addInitScript(() => {
    window.__backupDownloads = []; window.__backupProbes = [];
    const blobs = new Map(), originalURL = URL.createObjectURL.bind(URL), originalClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = blob => { const url = originalURL(blob); blobs.set(url, blob); return url; };
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && blobs.has(this.href)) { const filename = this.download; void blobs.get(this.href).text().then(text => window.__backupDownloads.push({ filename, text })); return; }
      return originalClick.call(this);
    };
    const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, x]) => [k, canonical(x)])) : v;
    const hash = value => { let a = 2166136261, b = 5381; for (const c of value) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`; };
    const fields = ['bookSourceType', 'bookSourceUrl', 'searchUrl', 'exploreUrl', 'header', 'jsLib', 'ruleSearch', 'ruleExplore', 'ruleBookInfo', 'ruleToc', 'ruleContent', 'enabledExplore', 'imageVerification'];
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const pathname = new URL(typeof input === 'string' ? input : input.url || input.href, location.href).pathname;
      if (pathname === '/api/books/catalog') return Response.json({ error: '备份测试不读取外部榜单' }, { status: 502 });
      if (pathname !== '/api/books') return originalFetch(input, init);
      const { source, action } = JSON.parse(init.body);
      if (action !== 'probe') return Response.json({ result: [] });
      window.__backupProbes.push(source.id);
      return Response.json({ result: { sourceId: source.id, fingerprint: hash(JSON.stringify(canonical(Object.fromEntries(fields.map(k => [k, source[k]]))))), status: 'ready', checkedAt: Date.now(), ms: 1, steps: [{ stage: 'content', status: 'ok', ms: 1, message: '原创受控阅读样本' }] } });
    };
  });
  const store = (table, database = 'yytv-library') => page.evaluate(({ table, database }) => new Promise((resolve, reject) => {
    const request = indexedDB.open(database); request.onerror = () => reject(request.error);
    request.onsuccess = () => { const db = request.result, query = db.transaction(table).objectStore(table).getAll(); query.onsuccess = () => { db.close(); resolve(query.result); }; query.onerror = () => { db.close(); reject(query.error); }; };
  }), { table, database });
  const put = (table, rows, database = 'yytv-library') => page.evaluate(({ table, rows, database }) => new Promise((resolve, reject) => {
    const request = indexedDB.open(database); request.onerror = () => reject(request.error);
    request.onsuccess = () => { const db = request.result, tx = db.transaction(table, 'readwrite'); for (const row of rows) tx.objectStore(table).put(row); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => { db.close(); reject(tx.error); }; };
  }), { table, rows, database });
  const open = async () => {
    await page.goto('https://libretv.localhost/library');
    await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
    manager = await openBookSourceSettings(page);
    await expect(manager).toBeVisible();
  };
  const typeTab = type => manager.getByRole('tablist', { name: '来源类型' }).getByRole('tab', { name: type === 2 ? '漫画源' : '书源', exact: true }).click();
  const independent = type => manager.getByRole('tab', { name: type === 2 ? '独立漫画源' : '独立书源', exact: true }).click();
  const importJSON = (data, name = 'sources.json', restore = false) => manager.locator('input[type=file]').nth(restore ? 1 : 0).setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)) });
  const exportJSON = async label => {
    const count = await page.evaluate(() => window.__backupDownloads.length);
    await manager.getByRole('button', { name: label, exact: true }).click();
    await page.waitForFunction(count => window.__backupDownloads.length > count, count);
    const result = await page.evaluate(() => window.__backupDownloads.at(-1)); return { ...result, data: JSON.parse(result.text) };
  };
  await open(); await independent(0); await importJSON(fixtures); await manager.getByRole('button', { name: '确认导入', exact: true }).click();
  await expect(manager.locator('[data-source-id]')).toHaveCount(2); assert.equal((await store('sources')).length, 4);
  pass('a mixed JSON file creates separate text and comic independent lists without origin collisions');
  for (const type of [0, 2]) {
    await typeTab(type); await independent(type);
    const rows = fixtures.filter(s => s.bookSourceType === type), first = rows[0];
    await manager.getByRole('checkbox', { name: `选择 ${first.bookSourceName}`, exact: true }).check();
    const single = await exportJSON('导出所选'); assert.equal(single.data.length, 1); assert.deepEqual(single.data[0], first); assert(!('id' in single.data[0]));
    await manager.getByRole('checkbox', { name: '选择当前筛选书源', exact: true }).check();
    const multiple = await exportJSON('导出所选'); assert.equal(multiple.data.length, 2); assert(multiple.data.every(s => s.bookSourceType === type));
    await manager.getByRole('button', { name: '移除所选', exact: true }).click(); await expect(manager.locator('[data-source-id]')).toHaveCount(0);
    await importJSON(multiple.data); await manager.getByRole('button', { name: '确认导入', exact: true }).click(); await expect(manager.locator('[data-source-id]')).toHaveCount(2);
    const persisted = (await store('sources')).filter(s => s.bookSourceType === type);
    for (const s of rows) assert.deepEqual(clean(persisted.find(p => p.bookSourceName === s.bookSourceName)), { ...s, id: `${type === 2 ? 'comic' : 'book'}-source-${hash(s.bookSourceUrl.replace(/\/+$/, ''))}` });
    await importJSON(single.data); const collisions = page.getByRole('alertdialog', { name: '重复书源处理', exact: true });
    await expect(collisions).toBeVisible(); await collisions.getByRole('button', { name: '继续导入', exact: true }).click(); await expect(collisions).not.toBeVisible();
    await expect(manager.locator('[data-source-id]')).toHaveCount(2);
    await manager.getByRole('button', { name: type === 2 ? '新增漫画源' : '新增书源', exact: true }).click();
    await manager.getByRole('textbox', { name: 'Legado 3 JSON', exact: true }).fill(JSON.stringify(source(type, 3)));
    await manager.getByRole('button', { name: '保存书源', exact: true }).click(); await expect(manager.locator('[data-source-id]')).toHaveCount(3);
    pass(`${type === 2 ? 'comic' : 'text'} single/multi export, reimport, duplicate review, user flags and single-object entry work`);
  }
  assert.equal(await page.evaluate(() => window.__backupProbes.length), 0); pass('independent imports do not unexpectedly trigger probing');
  const subscription = [source(0, 4, 'subscription'), source(2, 4, 'subscription')], subscriptionName = '备份验收混合订阅';
  await manager.getByRole('tab', { name: '订阅', exact: true }).click(); await importJSON(subscription, subscriptionName + '.json');
  await expect(manager.getByRole('button', { name: `收起订阅 ${subscriptionName}`, exact: true })).toBeVisible({ timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__backupProbes.length), 2);
  for (const type of [0, 2]) {
    await typeTab(type); await manager.getByRole('tab', { name: '订阅', exact: true }).click();
    const collapsed = manager.getByRole('button', { name: `展开订阅 ${subscriptionName}`, exact: true }); if (await collapsed.count()) await collapsed.click();
    await expect(manager.locator('[data-source-id]')).toHaveCount(1); await manager.getByRole('checkbox', { name: '选择当前筛选书源', exact: true }).check();
    const exported = await exportJSON('导出所选'); assert.equal(exported.data.length, 1); assert.equal(exported.data[0].bookSourceType, type);
  }
  pass('mixed subscription JSON runs the automatic probe workflow and exports only the chosen content type');
  const allSources = await store('sources'), allGroups = await store('sourceGroups'), from = type => allSources.find(s => s.bookSourceType === type);
  const saved = type => { const s = from(type), name = '备份验收作品', author = 'YY'; return { id: `${type === 2 ? 'comic' : 'book'}-${hash(`${name}\n${author.toLowerCase()}`)}`, contentType: type === 2 ? 'comic' : 'text', name, author, sourceId: s.id, sourceName: s.bookSourceName, bookUrl: s.bookSourceUrl + 'book/1', cover: '', intro: '原创备份测试', kind: type === 2 ? '漫画' : '小说', wordCount: '', latestChapter: '完结章', status: 'completed', followed: true, onShelf: true, addedAt: 1, updatedAt: 30, shelvedAt: 5, progress: { chapterUrl: s.bookSourceUrl + 'chapter/2', chapterTitle: '第二章', chapterIndex: 1, offset: .6, updatedAt: 25, ...(type === 2 ? { pageIndex: 7, pageOffset: .25 } : { characterOffset: 320 }) } }; };
  const books = [saved(0), saved(2)], preferences = { id: 'reader', value: { theme: 'paper', font: 'serif', fontSize: 24, lineHeight: 2, width: 900, mode: 'paged', comicMode: 'double', comicDirection: 'rtl', comicZoom: 125 } };
  await put('books', books); await put('preferences', [preferences]);
  const history = { id: 'backup-fixture_1', sourceKey: 'backup-fixture', vodId: '1', title: '影视资料隔离验收', kind: 'movie', episodeIndex: 0, totalEpisodes: 1, playbackPosition: 90, duration: 7200, timestamp: Date.now() };
  await put('history', [history], 'libretv');
  const videoBefore = await store('history', 'libretv'), settingsBefore = await page.evaluate(() => localStorage.getItem('libretv-settings'));
  await manager.locator('.book-backup-section summary').click();
  const full = await exportJSON('导出图书馆'); assert.equal(full.filename, 'YYTV-library-backup.json');
  assert.deepEqual(full.data.sources, clean(allSources)); assert.deepEqual(full.data.sourceGroups, clean(allGroups));
  assert.deepEqual(full.data.books, clean(await store('books'))); assert.deepEqual(full.data.preferences, preferences.value);
  assert.deepEqual(Object.keys(full.data).sort(), ['books', 'preferences', 'sourceGroups', 'sources']);
  pass('full backup includes both source types, subscription/independent membership, bookshelf, text/comic progress and preferences');
  await page.evaluate(() => new Promise((resolve, reject) => { const r = indexedDB.open('yytv-library'); r.onsuccess = () => { const db = r.result, tx = db.transaction(Array.from(db.objectStoreNames), 'readwrite'); for (const table of db.objectStoreNames) tx.objectStore(table).clear(); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => { db.close(); reject(tx.error); }; }; }));
  await open(); await manager.locator('.book-backup-section summary').click();
  await importJSON('{"sources":[],"books":[{}]}', 'invalid-backup.json', true); await expect(manager.getByRole('alert')).toBeVisible();
  assert.equal((await store('sources')).length, 0); assert.equal((await store('books')).length, 0);
  await importJSON(full.text, full.filename, true);
  await expect.poll(async () => (await store('sources')).length).toBe(8); await expect(manager.getByRole('alert')).toHaveCount(0);
  assert.deepEqual(clean(await store('sourceGroups')), full.data.sourceGroups); assert.deepEqual(clean(await store('books')), full.data.books); assert.deepEqual(clean(await store('preferences')), [preferences]);
  await typeTab(0); await expect(manager.getByRole('button', { name: `展开订阅 ${subscriptionName}`, exact: true })).toBeVisible();
  await typeTab(2); await expect(manager.getByRole('button', { name: `展开订阅 ${subscriptionName}`, exact: true })).toBeVisible();
  pass('restoring into an empty library recovers original groups and both reading positions; invalid input writes nothing and stale errors clear');
  const newer = { ...books[1], progress: { ...books[1].progress, pageIndex: 9, updatedAt: 99 }, updatedAt: 99 };
  await put('books', [newer]); await importJSON(full.text, full.filename, true);
  await expect.poll(async () => clean((await store('books')).find(b => b.id === newer.id))).toEqual(newer);
  assert.equal((await store('sources')).length, 8); assert.equal((await store('sourceGroups')).length, 2);
  assert.deepEqual(await store('history', 'libretv'), videoBefore); assert.equal(await page.evaluate(() => localStorage.getItem('libretv-settings')), settingsBefore);
  pass('repeated restore deduplicates, keeps newer comic progress and leaves film/series history and settings unchanged');
  // Repeat with independently created subscription IDs: member decisions must survive the merge.
  const target = full.data.sourceGroups.find(g => g.kind === 'subscription');
  const mergeBackup = clean(full.data), incomingGroup = mergeBackup.sourceGroups.find(g => g.id === target.id), extra = from(0);
  incomingGroup.id = 'backup-from-another-device'; incomingGroup.updatedAt += 100; incomingGroup.sourceIds.push(extra.id); incomingGroup.excludedSourceIds = [extra.id]; incomingGroup.acceptedSourceIds = [target.sourceIds[0]];
  await importJSON(mergeBackup, 'merge-backup.json', true);
  await expect.poll(async () => (await store('sourceGroups')).find(g => g.id === target.id)?.excludedSourceIds).toEqual([extra.id]);
  const merged = (await store('sourceGroups')).find(g => g.id === target.id); assert.deepEqual(merged.acceptedSourceIds, [target.sourceIds[0]]);
  pass('equivalent subscriptions with different IDs retain imported excluded and accepted member decisions');
  await page.setViewportSize({ width: 1470, height: 956 }); await manager.locator('.book-backup-section').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, 'backup-1470.png') });
  await page.setViewportSize({ width: 390, height: 780 }); await manager.locator('.book-backup-section').scrollIntoViewIfNeeded(); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)); await page.screenshot({ path: path.join(output, 'backup-390.png') });
  assert.equal(report.errors.length, 0); pass('backup controls fit desktop/narrow layouts with no unhandled renderer errors');
})().catch(error => { report.failure = error.stack; console.error(error); process.exitCode = 1; }).finally(async () => {
  if (page && report.failure) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); await app?.close().catch(() => {});
  if (profile) await fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
});
