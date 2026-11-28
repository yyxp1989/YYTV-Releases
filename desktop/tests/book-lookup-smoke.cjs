// Isolated App and self-authored candidates: books come first, sources stay automatic.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..'), output = path.join(root, 'dist/verification/book-lookup');
const hash = text => { let a = 2166136261, b = 5381; for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
const sources = ['候选来源A', '空结果来源B', '失败来源C', '无目录来源D'].map((name, i) => ({ bookSourceName: name, bookSourceUrl: `https://lookup${i}.books.invalid/?key=private`, searchUrl: '/search', ruleSearch: { bookList: '.book' }, ruleBookInfo: {}, ruleToc: { chapterList: 'a' }, ruleContent: { content: 'p' } }));
const target = { id: 'book-edition-douban-120', name: '山海来信：写给远方的信', author: '林川', sourceId: 'catalog:douban', sourceName: '豆瓣读书', bookUrl: 'https://book.douban.com/subject/120/', cover: '', intro: '这是自行编写的版本核对测试书籍。', kind: '文学', latestChapter: '', wordCount: '', status: 'completed', catalog: { provider: 'douban', itemId: '120', kind: 'publication', url: 'https://book.douban.com/subject/120/', isbn: '9781234567897', publisher: '山海出版社' } };
let app, page, profile; const report = { checks: [], errors: [] }; const pass = s => { report.checks.push(s); console.log('PASS ' + s); };
(async () => {
  await fs.mkdir(output, { recursive: true }); profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-lookup-')); await fs.writeFile(path.join(output, 'sources.json'), JSON.stringify(sources));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile }; for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[key];
  app = await _electron.launch({ executablePath: process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV'), env, timeout: 60000 }); page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.webContents.setBackgroundThrottling(false); }); page.on('pageerror', e => report.errors.push(e.message)); await page.waitForURL('https://libretv.localhost/**', { timeout: 60000 }); await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
  const install = ({ target }) => {
    const original = window.fetch.bind(window); window.__lookupSearches = []; window.__holdB = false; window.__enableB = false; window.__lookupGate = false;
    const hash = text => { let a = 2166136261, b = 5381; for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
    window.fetch = async (input, init) => {
      init?.signal?.throwIfAborted();
      if (String(input).startsWith('/api/books/catalog')) return Response.json(init?.method === 'POST' ? target : { items: [target], hasMore: false, title: '自编测试书目', url: 'https://book.douban.com/chart', fetchedAt: Date.now(), categories: [], category: '' });
      if (String(input) !== '/api/books') return original(input, init);
      const b = JSON.parse(init.body), name = b.source.bookSourceName;
      const candidate = (author, title = target.name) => ({ ...target, id: 'book-' + hash(title + '\n' + author), name: title, author, sourceId: b.source.id, sourceName: name, bookUrl: new URL(b.source.bookSourceUrl).origin + (title === target.name ? '/book/1' : '/book/2'), catalog: undefined, isbn: undefined, publisher: undefined });
      if (b.action === 'search') {
        window.__lookupSearches.push({ name, keyword: b.keyword });
        if (name === '失败来源C') throw new Error('HTTP 403');
        if (b.keyword === '沿海日记') return Response.json({ result: [candidate('海青', '沿海日记')] });
        if (name === '空结果来源B') {
          while (window.__lookupGate && !init.signal.aborted) await new Promise(resolve => setTimeout(resolve, 25)); init.signal.throwIfAborted();
          if (window.__holdB) return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
          return Response.json({ result: window.__enableB ? [candidate(target.author)] : [] });
        }
        return Response.json({ result: [candidate(window.__enableB ? target.author : '另一作者')] });
      }
      if (b.action === 'detail') {
        return Response.json({ result: { ...b.book, ...((name === '空结果来源B' || window.__enableB) && b.book.name === target.name ? { isbn: target.catalog.isbn, publisher: '山海出版社' } : {}) } });
      }
      if (b.action === 'chapters') {
        if (name === '无目录来源D') throw new Error('TOC unavailable');
        return Response.json({ result: Array.from({ length: name === '空结果来源B' ? 4 : 2 }, (_, index) => ({ title: index === 0 ? '第一章 长街' : `章节 ${index + 1}`, url: new URL(b.source.bookSourceUrl).origin + '/chapter/' + (index + 1), index })) });
      }
      if (b.action === 'content') return Response.json({ result: '这是自行编写的正文样例。沿着长街走向远山，让文字记录每一次相遇。'.repeat(35) });
      return Response.json({ result: [] });
    };
  };
  await page.addInitScript(install, { target }); await page.evaluate(install, { target }); await page.goto('https://libretv.localhost/library');
  await page.getByRole('button', { name: '书源管理', exact: true }).click(); const manager = page.getByRole('dialog', { name: '书源管理', exact: true }); await manager.getByRole('tab', { name: '独立书源', exact: true }).click(); await manager.locator('input[type=file]').first().setInputFiles(path.join(output, 'sources.json')); await manager.getByRole('button', { name: '确认导入', exact: true }).click(); await manager.getByRole('button', { name: '关闭', exact: true }).click();
  const store = () => page.evaluate(() => new Promise((resolve, reject) => { const r = indexedDB.open('yytv-library'); r.onerror = () => reject(r.error); r.onsuccess = () => { const db = r.result, q = db.transaction('books').objectStore('books').getAll(); q.onsuccess = () => { db.close(); resolve(q.result); }; }; }));
  const openTarget = async () => { await page.getByRole('region', { name: '出版热门', exact: true }).scrollIntoViewIfNeeded(); await page.getByRole('region', { name: '出版热门', exact: true }).locator('.book-card').first().getByRole('button', { name: `查看 ${target.name}`, exact: true }).click(); await expect(page.getByRole('searchbox', { name: '搜索阅读书名', exact: true })).toBeVisible(); };
  await page.evaluate(() => { window.__lookupGate = true; });
  await page.getByRole('region', { name: '出版热门', exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole('region', { name: '出版热门', exact: true }).locator('.book-card').first().getByRole('button', { name: `查看 ${target.name}`, exact: true }).click();
  let detail = page.getByRole('dialog', { name: '书籍详情', exact: true });
  const progress = detail.getByRole('region', { name: '查找书源进度', exact: true }); await expect(progress).toContainText('已查询 2 / 4 个书源'); await progress.getByText('查看书源查询状态', { exact: true }).click(); await expect(progress.locator('li.is-done')).toHaveCount(2); await expect(progress).toContainText('空结果来源B · 正在搜索');
  for (const width of [390, 1365]) { await page.setViewportSize({ width, height: 844 }); assert.equal(await detail.evaluate(el => el.scrollWidth > el.clientWidth + 1), false); await progress.screenshot({ path: path.join(output, `progress-${width}.png`) }); }
  await page.evaluate(() => { window.__lookupGate = false; }); await expect(page.getByRole('searchbox', { name: '搜索阅读书名', exact: true })).toBeVisible(); pass('Automatic version search shows per-source stages, actual completed counts and checkmarks while slower sources remain active');
  const field = () => detail.getByRole('searchbox', { name: '搜索阅读书名', exact: true });
  const search = async term => { await field().fill(term); await detail.getByRole('button', { name: '搜索', exact: true }).click(); };
  await expect(detail.locator('input')).toHaveCount(1); await expect(detail.locator('.book-lookup-candidate')).toHaveCount(1); await expect(detail).toContainText('作者信息不一致'); await expect(detail).not.toContainText('空结果来源B'); await expect(detail).not.toContainText('失败来源C'); await expect(detail).not.toContainText('无目录来源D'); pass('Automatic lookup falls back to one title search; empty, failed and missing-TOC sources stay hidden');
  await detail.getByRole('button', { name: `加入书架 ${target.name}`, exact: true }).click(); await expect.poll(async () => (await store()).find(v => v.id === target.id)?.onShelf).toBe(true);
  await search('不存在的书'); await expect(detail).toContainText('暂未找到可阅读版本'); await expect(detail.locator('.book-lookup-candidate')).toHaveCount(0); await expect(field()).toBeEnabled(); pass('Unrelated fuzzy search responses do not fill the book result list');
  const before = await page.evaluate(() => window.__lookupSearches.length); await search('沿海日记'); await expect(detail.locator('.book-lookup-candidate')).toHaveCount(2); await expect(field()).toBeEnabled();
  await expect(detail.locator('.book-lookup-candidate').first()).toContainText('目录 4 章'); await expect(detail.locator('.book-lookup-candidate').first()).toContainText('空结果来源B'); await expect(detail.locator('.book-lookup-candidate').nth(1)).toContainText('目录 2 章'); await expect(detail).not.toContainText('无目录来源D');
  const calls = await page.evaluate(() => window.__lookupSearches.slice(-4)); assert.equal(await page.evaluate(() => window.__lookupSearches.length), before + 4); assert.equal(new Set(calls.map(v => v.name)).size, 4); assert.ok(calls.every(v => v.keyword === '沿海日记')); pass('One title searches all sources and keeps distinct reading versions ordered by actual chapter count');
  for (const width of [390, 1365]) { await page.setViewportSize({ width, height: 844 }); await field().scrollIntoViewIfNeeded(); assert.equal(await detail.evaluate(el => el.scrollWidth > el.clientWidth + 1), false); await page.screenshot({ path: path.join(output, `lookup-${width}.png`) }); } pass('One search field and book results fit narrow and desktop dialogs');
  await detail.getByRole('button', { name: '查看书籍', exact: true }).first().click(); await expect(detail).toContainText('海青'); await expect(detail).toContainText('当前阅读书源：空结果来源B'); await expect(detail.getByRole('button', { name: '开始阅读', exact: true })).toBeEnabled(); pass('The first book choice opens the version with more readable chapters');
  await detail.getByRole('button', { name: '开始阅读', exact: true }).click(); await expect(page.locator('.reader-document h1')).toHaveText('第一章 长街');
  await expect.poll(async () => (await store()).find(v => v.id !== target.id)?.progress?.chapterTitle).toBe('第一章 长街');
  const records = await store(), original = records.find(v => v.id === target.id), other = records.find(v => v.id !== target.id); assert.equal(original.onShelf, true); assert.equal(original.progress, undefined); assert.ok(other.progress); assert.equal(other.author, '海青'); assert.equal(other.catalog, undefined); pass('Reading another searched book preserves the original edition, shelf and progress');
  await page.getByRole('button', { name: '返回图书馆', exact: true }).click(); await openTarget(); detail = page.getByRole('dialog', { name: '书籍详情', exact: true });
  await page.evaluate(() => { window.__holdB = true; }); await search(target.name); await expect(detail.getByRole('button', { name: '停止', exact: true })).toBeVisible(); await detail.getByRole('button', { name: '停止', exact: true }).click(); await expect(field()).toBeEnabled(); await expect(detail).toContainText('已停止搜索'); await detail.getByRole('button', { name: '关闭', exact: true }).click(); await page.evaluate(() => { window.__holdB = false; }); await openTarget(); detail = page.getByRole('dialog', { name: '书籍详情', exact: true }); pass('Stopping and closing search cancel pending requests without stale results or renderer errors');
  await page.evaluate(() => { window.__enableB = true; }); await search('山海来信'); await expect(detail.getByRole('button', { name: '开始阅读', exact: true })).toBeEnabled(); await expect(detail.locator('input[type=search]')).toHaveCount(0); await expect(detail).toContainText('当前阅读书源：空结果来源B'); await expect(detail).toContainText('目录 4 章'); pass('Automatic matching chooses the confirmed edition with more chapters without asking for a source');
  await detail.getByRole('button', { name: '开始阅读', exact: true }).click(); await expect(page.locator('.reader-document h1')).toHaveText('第一章 长街');
  await expect.poll(async () => (await store()).find(v => v.id === target.id)?.progress?.chapterTitle).toBe('第一章 长街');
  const resolved = (await store()).find(v => v.id === target.id); assert.equal(resolved.onShelf, true); assert.equal(resolved.catalog.itemId, '120'); assert.equal(resolved.sourceName, '空结果来源B'); assert.ok(resolved.progress); pass('Automatically matching a confirmed edition retains the original shelf and reading identity');
  assert.deepEqual(report.errors, []); pass('No renderer exceptions'); report.passed = true;
})().catch(async error => { report.failure = error.stack; process.exitCode = 1; if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); }).finally(async () => { if (app) await app.close(); if (profile) await fs.rm(profile, { recursive: true, force: true }); await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); if (report.failure) console.error(report.failure); });
