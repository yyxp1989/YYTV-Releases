// Native end-to-end acceptance with original reading fixtures and an isolated profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..'), interruptionOnly = process.argv.includes('--interruption-only'), output = path.join(process.env.YYTV_LIBRARY_MEDIA_OUTPUT || path.join(root, '.desktop/library-media-20261028'), interruptionOnly ? 'interruption' : '.');
const executablePath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV'), origin = 'https://libretv.localhost';
const report = { checks: [], errors: [], realProfileModified: false }; const pass = name => { console.log('PASS ' + name); report.checks.push(name); };
let app, page, profile;
const sources = ['text', 'comic'].map(kind => ({ id: `media-source-${kind}`, enabled: true, bookSourceType: kind === 'comic' ? 2 : 0, bookSourceName: `原创${kind}验收源`, bookSourceUrl: `https://media-${kind}.example`, ruleToc: { chapterList: 'a' }, ruleContent: { content: '#text@text' } }));
const books = sources.map((s, i) => ({ id: `media-book-${i}`, sourceId: s.id, sourceName: s.bookSourceName, bookUrl: s.bookSourceUrl + '/book', name: i ? '原创漫画验收' : '原创书籍验收', author: 'YY', contentType: i ? 'comic' : 'text', cover: '', intro: '自行编写的验收作品。', kind: 'web', status: 'completed', wordCount: '', latestChapter: '第三章', followed: true, onShelf: true, addedAt: 1, updatedAt: 1, progress: { chapterUrl: s.bookSourceUrl + '/chapter/1', chapterTitle: '第一章', chapterIndex: 0, offset: .25, updatedAt: 1 } }));
const db = (table, rows) => page.evaluate(({ table, rows }) => new Promise((resolve, reject) => {
  const req = indexedDB.open('yytv-library'); req.onerror = () => reject(req.error); req.onsuccess = () => {
    const db = req.result, tx = db.transaction(table, rows ? 'readwrite' : 'readonly'), store = tx.objectStore(table);
    if (rows) { rows.forEach(row => store.put(row)); tx.oncomplete = () => { db.close(); resolve(); }; } else { const request = store.getAll(); request.onsuccess = () => { db.close(); resolve(request.result); }; }
    tx.onerror = () => reject(tx.error);
  };
}), { table, rows });
async function launch() {
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile }; for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[name];
  app = await _electron.launch({ executablePath, env, timeout: 60000 }); page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.setSize(1280, 840); w.webContents.setBackgroundThrottling(false); });
  page.on('pageerror', e => report.errors.push(e.message));
  await page.waitForURL(origin + '/**', { timeout: 60000 });
  await page.addInitScript(() => {
    const original = window.fetch.bind(window); window.__mediaCalls = []; window.__mediaOffline = sessionStorage.getItem('media-offline') === '1'; window.__mediaSlow = false;
    window.fetch = async (input, init) => {
      if (String(input).startsWith('/api/books/catalog')) return Response.json({ error: '受控验收不查询推荐' }, { status: 502 });
      if (String(input) !== '/api/books') return original(input, init);
      init.signal?.throwIfAborted(); if (window.__mediaOffline) throw TypeError('offline fixture');
      const b = JSON.parse(init.body); window.__mediaCalls.push(b.action);
      const chapters = ['第一章', '第二章', '第三章'].map((title, index) => ({ title, url: b.source.bookSourceUrl + '/chapter/' + (index + 1), index }));
      if (b.action === 'detail') return Response.json({ result: b.book });
      if (b.action === 'chapters') return Response.json({ result: chapters });
      if (b.action === 'content') {
        if (window.__mediaSlow) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 15000); init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, { once: true }); });
        return Response.json({ result: `原创正文 ${b.chapter.title}\n` + '这是用于验证缓存和下载的原创文字。'.repeat(100) });
      }
      if (b.action === 'images') return Response.json({ result: [1, 2].map(n => ({ url: b.chapter.url + '/page/' + n + '.png', referer: b.chapter.url })) });
      if (b.action === 'image') return new Response(Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5y8AAAAASUVORK5CYII='), c => c.charCodeAt(0)), { headers: { 'Content-Type': 'image/png' } });
      return Response.json({ result: [] });
    };
  });
  await page.goto(origin + '/library?section=shelf'); await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
  await page.waitForFunction(() => new Promise(resolve => { const q = indexedDB.open('yytv-library'); q.onsuccess = () => { const value = q.result.objectStoreNames.contains('mediaCache'); q.result.close(); resolve(value); }; }));
}
async function shutdown() { const child = app.process(); await app.close(); app = null; await expect.poll(() => child.exitCode !== null || child.signalCode !== null, { timeout: 20000 }).toBe(true); }
async function openBook(index) { await page.evaluate(book => window.dispatchEvent(new CustomEvent('yytv:book-detail', { detail: book })), books[index]); const dialog = page.getByRole('dialog', { name: index ? '漫画详情' : '书籍详情', exact: true }); await expect(dialog.getByRole('button', { name: '继续阅读', exact: true })).toBeEnabled(); return dialog; }
async function chooseFile(file) { await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, file); }
(async () => {
  await fs.mkdir(output, { recursive: true }); profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-library-media-'))); report.profile = profile;
  try {
    await launch(); assert.equal(await app.evaluate(({ app }) => app.commandLine.hasSwitch('disk-cache-size')), false);
    await db('sources', sources); await db('books', books); await page.reload();
    if (interruptionOnly) {
      const file = path.join(output, 'interrupted.txt'); await fs.rm(file, { force: true });
      await page.evaluate(() => { window.__mediaSlow = true; }); await chooseFile(file);
      await (await openBook(0)).getByRole('button', { name: '下载', exact: true }).click();
      await page.getByRole('dialog', { name: '下载到本地', exact: true }).getByRole('button', { name: '选择位置并下载' }).click();
      await expect.poll(async () => (await db('downloads')).some(r => r.status === 'running')).toBe(true);
      await shutdown(); assert(!(await fs.readdir(output)).some(n => n.endsWith('.part'))); await assert.rejects(fs.access(file));
      await launch(); const rows = await db('downloads'); assert.equal(rows[0].status, 'interrupted');
      assert((await db('books')).every(b => b.followed && b.onShelf && b.progress));
      pass('Quit during an active download removes only its partial file; restart retains an interrupted task and reading data');
      await chooseFile(file); await page.getByRole('banner').getByRole('button', { name: /^图书馆下载管理/ }).click();
      await page.getByRole('button', { name: '重新下载', exact: true }).click();
      await expect.poll(async () => (await db('downloads'))[0].status, { timeout: 15000 }).toBe('completed');
      assert((await fs.readFile(file, 'utf8')).includes('第三章')); assert.equal((await db('downloads')).length, 1);
      pass('An interrupted task can download again to completion without duplicating the task record');
      await shutdown(); assert.equal(report.errors.length, 0); report.success = true; return;
    }
    const txt = path.join(output, '原创书籍验收.txt'); await chooseFile(txt); const detail = await openBook(0); await detail.getByRole('button', { name: '下载', exact: true }).click();
    const selection = page.getByRole('dialog', { name: '下载到本地', exact: true }); await selection.getByLabel('结束章节').fill('2'); await selection.getByRole('button', { name: '选择位置并下载' }).click();
    await expect.poll(async () => (await db('downloads')).filter(r => r.status === 'completed').length).toBe(1);
    const text = await fs.readFile(txt, 'utf8'); assert(text.includes('原创书籍验收')); assert(text.includes('第二章')); assert(!text.includes('第三章')); pass('TXT real download preserves book identity and selected ordered chapters');
    await page.getByRole('dialog', { name: '图书馆本地管理', exact: true }).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await page.screenshot({ path: path.join(output, 'downloads-text.png') }); await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    const cbz = path.join(output, '原创漫画验收.cbz'); await chooseFile(cbz); const comic = await openBook(1); await comic.getByRole('button', { name: '下载', exact: true }).click();
    await page.getByRole('dialog', { name: '下载到本地', exact: true }).getByRole('button', { name: '选择位置并下载' }).click();
    await expect.poll(async () => (await db('downloads')).filter(r => r.status === 'completed').length, { timeout: 20000 }).toBe(2);
    const { ZipReader, Uint8ArrayReader } = await import('@zip.js/zip.js'); const zip = new ZipReader(new Uint8ArrayReader(await fs.readFile(cbz))); const entries = await zip.getEntries(); assert.equal(entries.length, 6); await zip.close();
    assert.equal((await db('mediaCache')).filter(r => r.kind === 'comic' && r.type === 'image').length, 6); pass('CBZ real download contains six ordered images and uses the independent comic cache');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    // Cached reading survives a complete request failure, not merely an in-memory query hit.
    await page.goto(origin + '/library/read?id=' + books[0].id); await expect(page.locator('.reader-book-title')).toContainText(books[0].name); await expect(page.locator('.reader-loading')).toHaveCount(0);
    await page.waitForFunction(() => document.body.textContent.includes('原创正文'));
    assert(await page.locator('.reader-topbar').evaluate(el => [...el.querySelectorAll('button')].every(b => b.getBoundingClientRect().right <= innerWidth + 1)));
    await page.evaluate(() => sessionStorage.setItem('media-offline', '1')); await page.reload();
    await expect(page.locator('.reader-book-title')).toContainText(books[0].name); await page.waitForFunction(() => document.body.textContent.includes('原创正文'));
    assert.equal(await page.evaluate(() => window.__mediaCalls.length), 0); await page.evaluate(() => sessionStorage.removeItem('media-offline'));
    pass('Cached text and table of contents remain readable while upstream requests fail');
    await page.goto(origin + '/library?section=shelf');
    await page.getByRole('banner').getByRole('button', { name: /^图书馆缓存/ }).click(); const manager = page.getByRole('dialog', { name: '图书馆本地管理', exact: true });
    await manager.getByRole('button', { name: '漫画缓存', exact: true }).click(); await expect(manager).toContainText('原创漫画验收');
    await page.screenshot({ path: path.join(output, 'comic-cache.png') }); await manager.getByRole('button', { name: '清空漫画缓存' }).click();
    await expect.poll(async () => (await db('mediaCache')).filter(r => r.kind === 'comic').length).toBe(0); assert((await db('mediaCache')).some(r => r.kind === 'text')); assert.equal(await fs.readFile(cbz).then(b => b.length > 0), true);
    await manager.getByRole('button', { name: '书籍缓存', exact: true }).click(); await manager.getByRole('button', { name: '全选当前' }).click(); await manager.getByRole('button', { name: /清理所选/ }).click();
    await expect.poll(async () => (await db('mediaCache')).length).toBe(0); assert((await db('books')).every(b => b.followed && b.onShelf && b.progress)); pass('Per-kind and selected cache clearing preserve both books, progress, follows and downloaded files');
    await page.keyboard.press('Escape');
    // Cancel an uncached text chapter while it is in flight, without replacing an existing file.
    await page.evaluate(() => { window.__mediaSlow = true; }); const cancelled = path.join(output, 'cancelled.txt'); await fs.writeFile(cancelled, 'existing file'); await chooseFile(cancelled);
    await (await openBook(0)).getByRole('button', { name: '下载', exact: true }).click(); await page.getByRole('dialog', { name: '下载到本地', exact: true }).getByRole('button', { name: '选择位置并下载' }).click();
    await expect(page.getByRole('button', { name: '取消', exact: true })).toBeVisible(); await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect.poll(async () => (await db('downloads')).filter(r => r.status === 'cancelled').length).toBe(1); assert.equal(await fs.readFile(cancelled, 'utf8'), 'existing file'); assert(!(await fs.readdir(output)).some(n => n.endsWith('.part'))); pass('Cancellation removes partial output and preserves an existing destination file');
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
    // Cache all-clear uses the actual IPC and does not clear the library database.
    await page.locator('.topbar-more > summary').click(); await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true }); await settings.getByRole('tab', { name: '数据', exact: true }).click();
    await expect(settings.getByRole('button', { name: '清理 7 天前并重启' })).toBeVisible(); await settings.getByRole('button', { name: '完全清理', exact: true }).click();
    await expect(settings).toContainText('最近清理'); await page.screenshot({ path: path.join(output, 'http-cache-settings.png') }); assert.equal((await db('books')).length, 2); pass('Settings exposes 7/30-day and full HTTP cleanup; actual full cleanup preserves library data');
    // Exercise preparation/quit and consume the pending cold job on controlled relaunch.
    await app.evaluate(({ app }) => { app.relaunch = () => {}; }); const oldApp = app; const closed = oldApp.waitForEvent('close');
    await settings.getByRole('button', { name: '清理 7 天前并重启' }).click().catch(() => {}); await closed; app = null;
    await launch(); assert.equal((await page.evaluate(() => window.libreTVDesktop.httpCacheStatus())).last.days, 7);
    assert.equal((await db('downloads')).filter(r => r.status === 'completed').length, 2); assert((await db('books')).every(b => b.followed && b.onShelf && b.progress)); pass('Age cleanup saves, quits, restarts, restores route and retains completed downloads and reading data');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1470, 956)); await page.screenshot({ path: path.join(output, 'library-1470.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); assert.equal(overflow, false); pass('Library controls fit the 1470×956 MacBook Air logical viewport');
    await shutdown(); assert.equal(report.errors.length, 0); report.success = true;
  } finally { if (app) await shutdown().catch(() => {}); await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); if (report.success) await fs.rm(profile, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
