// Packaged App, isolated profile, self-authored reading fixtures; public catalog preflight is separate.
const { _electron, expect } = require('@playwright/test');
const { openBookSourceSettings } = require('./open-book-source-settings.cjs');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..'), output = path.join(root, 'dist/verification/book-catalog');
const hash = text => { let a = 2166136261, b = 5381; for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
const source = { bookSourceName: '受控阅读源', bookSourceUrl: 'https://fixture.books.invalid/', searchUrl: '/search', ruleSearch: { bookList: '.book' }, ruleBookInfo: {}, ruleToc: { chapterList: 'a' }, ruleContent: { content: 'p' } };
const publication = Array.from({ length: 24 }, (_, i) => ({ id: `book-edition-douban-${100 + i}`, name: `山海来信·${i + 1}`, author: '林川', sourceId: 'catalog:douban', sourceName: '豆瓣读书', bookUrl: `https://book.douban.com/subject/${100 + i}/`, cover: '', intro: '沿着长街散步，让文字带你走过四季。这是测试自行编写的书籍介绍。', kind: '文学', wordCount: '', latestChapter: '', status: 'completed', catalog: { provider: 'douban', kind: 'publication', itemId: String(100 + i), url: `https://book.douban.com/subject/${100 + i}/`, rating: 8.8, isbn: '9781234567897', publisher: '山海出版社', translator: '陈雨', publishedAt: '2026-10', rank: i + 1 } }));
const web = Array.from({ length: 24 }, (_, i) => ({ id: 'book-' + hash(`长街来信·${i + 1}\n林川`), name: `长街来信·${i + 1}`, author: '林川', sourceId: 'catalog:fanqie', sourceName: '番茄', bookUrl: `https://fanqienovel.com/page/${200 + i}`, cover: '', intro: '自行编写的网文测试介绍。', kind: i % 2 ? '悬疑' : '现实', wordCount: '20万字', latestChapter: '第二章', status: 'ongoing', catalog: { provider: 'fanqie', kind: 'web', itemId: String(200 + i), url: `https://fanqienovel.com/page/${200 + i}`, metric: '在读 10000', rank: i + 1 } }));
let app, page, profile; const report = { checks: [], errors: [], live: [] };
const pass = name => { report.checks.push(name); console.log('PASS ' + name); };
(async () => {
  await fs.mkdir(output, { recursive: true }); profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-book-catalog-'));
  await fs.writeFile(path.join(output, 'fixture-source.json'), JSON.stringify(source));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile }; for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[key];
  app = await _electron.launch({ executablePath: process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV'), env, timeout: 60000 }); page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.webContents.setBackgroundThrottling(false); });
  page.on('pageerror', e => report.errors.push(e.message)); await page.waitForURL('https://libretv.localhost/**', { timeout: 60000 });
  await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
  // Real renderer → authenticated native HTTPS → packaged Node provider → official public website.
  for (const query of ['board=douban-hot', 'board=fanqie-read', 'board=fanqie-new', 'board=jinjiang-month', 'board=qidian-month', 'board=qidian-sales', 'board=qidian-category&category=9-253', 'board=qidian-category&category=9-253&page=2', 'board=qidian-category&category=22-44', 'board=qidian-category&category=9-251']) {
    const data = await page.evaluate(async query => { const r = await fetch('/api/books/catalog?' + query); const j = await r.json(); return { query, status: r.status, count: j.items?.length || 0, covers: j.items?.filter(b => b.cover).length || 0, first: j.items?.[0]?.name, id: j.items?.[0]?.catalog?.itemId, category: j.category, url: j.url, error: j.error }; }, query);
    report.live.push(data); assert.ok(data.status === 200 && data.count > 0, JSON.stringify(data));
  }
  const apocalypse = report.live.filter(v => v.query.includes('category=9-253')); assert.notEqual(apocalypse[0].id, apocalypse[1].id);
  const liveDetail = await page.evaluate(async id => { const r = await fetch('/api/books/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'qidian', kind: 'web', itemId: id, url: `https://www.qidian.com/book/${id}/` }) }); const j = await r.json(); return { status: r.status, name: j.name, author: j.author, latestChapter: j.latestChapter, error: j.error }; }, report.live.find(v => v.query === 'board=qidian-month').id);
  report.live.push({ query: 'qidian-detail', ...liveDetail }); assert.ok(liveDetail.status === 200 && liveDetail.name && liveDetail.author && liveDetail.latestChapter, JSON.stringify(liveDetail));
  pass('Real packaged provider reads all four platforms, separate Fanqie charts, Qidian categories, distinct next pages and exact book details');
  const install = ({ publication, web }) => {
    const original = window.fetch.bind(window); window.__bookSearches = 0; window.__bookUpdated = false;
    const hash = text => { let a = 2166136261, b = 5381; for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
    window.fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/books/catalog')) {
        if (init?.method === 'POST') { const ref = JSON.parse(init.body), b = [...publication, ...web].find(b => b.catalog.itemId === ref.itemId); return Response.json({ ...b, latestChapter: b.catalog.kind === 'web' && window.__bookUpdated ? '第三章' : b.latestChapter }); }
        const p = new URL(url, location.origin).searchParams, board = p.get('board'), page = Number(p.get('page') || 1), channel = p.get('channel') || 'male';
        if (board === 'qidian-category') {
          const category = p.get('category'), name = category === '9-253' ? '末世危机' : '科幻';
          return Response.json({ items: web.slice((page - 1) * 12, page * 12).map((b, i) => ({ ...b, id: `qidian-${category}-${page}-${i}`, name: `${name}·${(page - 1) * 12 + i + 1}`, kind: name })), hasMore: page === 1, title: '起点 · ' + name, url: 'https://m.qidian.com/category/catid9/', fetchedAt: Date.now(), categories: [{ id: '9-253', title: '末世危机' }, { id: '9', title: '科幻' }], category });
        }
        if (board.startsWith('qidian')) return new Response(JSON.stringify({ error: '起点榜单当前需要网站验证，暂时无法读取' }), { status: 502 });
        const isPublication = board.startsWith('douban'), rows = (isPublication ? publication : web).slice((page - 1) * 12, page * 12);
        return Response.json({ items: rows, hasMore: page === 1, title: isPublication ? '测试出版热门图书榜' : '测试网文榜', url: isPublication ? 'https://book.douban.com/chart' : 'https://fanqienovel.com/rank/1', fetchedAt: Date.now(), categories: isPublication ? [{ id: '', title: '全部分类' }, { id: 'history', title: '历史文化' }] : [{ id: 'a', title: channel === 'female' ? '现代言情' : '现实' }, { id: 'b', title: '悬疑' }], category: p.get('category') || (isPublication ? '' : 'a') });
      }
      if (url !== '/api/books') return original(input, init);
      const b = JSON.parse(init.body);
      if (b.action === 'search') { window.__bookSearches++; return Response.json({ result: [...publication, ...web].filter(v => v.name === b.keyword).map(v => ({ ...v, id: 'book-' + hash(v.name + '\n' + v.author), sourceId: b.source.id, sourceName: b.source.bookSourceName, bookUrl: b.source.bookSourceUrl + 'book/' + v.catalog.itemId, catalog: undefined, isbn: undefined, translator: undefined, publisher: undefined })) }); }
      if (b.action === 'detail') return Response.json({ result: { ...b.book, tocUrl: b.source.bookSourceUrl + 'toc', latestChapter: window.__bookUpdated ? '第三章' : '第二章' } });
      if (b.action === 'chapters') return Response.json({ result: [{ title: '第一章 长街', url: b.source.bookSourceUrl + 'chapter/1', index: 0 }, { title: '第二章 山海', url: b.source.bookSourceUrl + 'chapter/2', index: 1 }] });
      if (b.action === 'content') return Response.json({ result: Array.from({ length: 30 }, (_, i) => `${i + 1}，沿着长街走向群山。晚风经过屋檐，灯火在远方亮起。这是自行编写的测试文字。`).join('\n\n') });
      return original(input, init);
    };
  };
  await page.addInitScript(install, { publication, web }); await page.evaluate(install, { publication, web }); await page.goto('https://libretv.localhost/library');
  const store = table => page.evaluate(table => new Promise((resolve, reject) => { const r = indexedDB.open('yytv-library'); r.onerror = () => reject(r.error); r.onsuccess = () => { const db = r.result, read = db.transaction(table).objectStore(table).getAll(); read.onsuccess = () => { db.close(); resolve(read.result); }; }; }), table);
  const nav = () => page.getByRole('navigation', { name: '图书馆分页' });
  await expect(nav().getByRole('link')).toHaveCount(4);
  assert.deepEqual(await page.locator('.book-recommend-rail h2').allTextContents(), ['起点月票榜', '起点畅销榜', '番茄阅读榜', '番茄新书榜', '出版热门', '豆瓣图书 Top 250', '晋江月榜']);
  const publicationRail = page.getByRole('region', { name: '出版热门', exact: true }); await publicationRail.scrollIntoViewIfNeeded(); await expect(publicationRail.locator('.book-card')).toHaveCount(10);
  assert.equal((await store('sources')).length, 0); assert.equal(await page.evaluate(() => window.__bookSearches), 0);
  pass('Library sections and shelf browse real-shaped recommendations without importing sources or eager reading searches');
  await page.setViewportSize({ width: 1365, height: 768 }); await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: path.join(output, 'featured-desktop.png') });
  await nav().getByRole('link', { name: '网络小说', exact: true }).click(); await expect(nav().getByRole('link', { name: '网络小说' })).toHaveAttribute('aria-current', 'page');
  const qidian = page.getByRole('region', { name: '起点月票榜', exact: true }); await qidian.scrollIntoViewIfNeeded(); await expect(qidian).toContainText('需要网站验证'); await expect(qidian.locator('.book-card')).toHaveCount(0);
  pass('Platform failures do not become fake charts or block other recommendation rails');
  const categories = () => page.getByRole('navigation', { name: '起点小说分类', exact: true });
  assert.ok(await categories().evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.book-recommend-rail')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await categories().getByRole('link', { name: '末世危机', exact: true }).click(); await expect(page).toHaveURL(/board=qidian-category&tag=9-253/);
  await expect(page.locator('.book-grid .book-card').first()).toContainText('末世危机·1');
  for (const width of [1365, 390]) { await page.setViewportSize({ width, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false); await page.screenshot({ path: path.join(output, `qidian-category-${width}.png`) }); }
  await page.setViewportSize({ width: 1365, height: 768 });
  await page.locator('.book-scroll-loader').scrollIntoViewIfNeeded(); await expect(page.locator('.book-grid .book-card')).toHaveCount(24);
  await categories().getByRole('link', { name: '科幻', exact: true }).click(); await expect(page.locator('.book-grid .book-card').first()).toContainText('科幻·1');
  await page.goBack(); await expect(categories().getByRole('link', { name: '末世危机', exact: true })).toHaveAttribute('aria-current', 'page'); await expect(page.locator('.book-grid .book-card').first()).toContainText('末世危机·1');
  await page.getByRole('button', { name: '重置榜单筛选', exact: true }).click(); await expect(page).toHaveURL(/board=qidian-month/); await expect(page).not.toHaveURL(/tag=/);
  pass('Qidian native genre links precede rankings, open distinct books, scroll, restore on Back and reset to the full-site chart');
  await nav().getByRole('link', { name: '网络小说', exact: true }).click();
  await page.getByRole('region', { name: '番茄阅读榜', exact: true }).getByRole('link', { name: '查看全部' }).click();
  await expect(page.locator('.book-grid .book-card')).toHaveCount(12); await page.locator('.book-scroll-loader').scrollIntoViewIfNeeded(); await expect(page.locator('.book-grid .book-card')).toHaveCount(24);
  pass('View-all boards load subsequent pages by scrolling');
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.getByRole('complementary', { name: '榜单筛选', exact: true }).evaluate(filters => {
    for (const [label, value] of [['频道', 'female'], ['连载状态', 'ongoing']]) {
      const select = filters.querySelector(`select[aria-label="${label}"]`);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  await expect(page.getByLabel('频道', { exact: true })).toHaveValue('female');
  await expect(page.getByLabel('连载状态', { exact: true })).toHaveValue('ongoing');
  await expect(page.getByLabel('分类', { exact: true }).getByRole('option', { name: '现代言情' })).toHaveCount(1);
  await page.getByRole('button', { name: '重置榜单筛选', exact: true }).click(); await expect(page.getByLabel('频道', { exact: true })).toHaveValue('male');
  await page.goBack(); await expect(page.getByLabel('频道', { exact: true })).toHaveValue('female'); await page.goForward(); await expect(page.getByLabel('频道', { exact: true })).toHaveValue('male');
  pass('Native categories, channel reset and browser history keep navigation state consistent');
  await nav().getByRole('link', { name: '出版图书', exact: true }).click(); await page.getByRole('region', { name: '出版热门', exact: true }).getByRole('link', { name: '查看全部' }).click();
  await page.locator('.book-grid .book-card').first().getByRole('button', { name: '查看 山海来信·1', exact: true }).click(); let detail = page.getByRole('dialog', { name: '书籍详情', exact: true });
  await expect(detail.getByText('ISBN：9781234567897', { exact: true })).toBeVisible(); await expect(detail.getByRole('button', { name: '添加阅读书源', exact: true })).toBeVisible(); await detail.getByRole('button', { name: '加入备选书单', exact: true }).click();
  await expect.poll(async () => (await store('books')).filter(b => b.followed).length).toBe(1);
  pass('Publication details show edition metadata and allow following before finding a reading source');
  await detail.getByRole('button', { name: '添加阅读书源', exact: true }).click(); const manager = page.getByRole('dialog', { name: '书源管理', exact: true });
  await manager.getByRole('tab', { name: '独立书源', exact: true }).click(); await manager.locator('input[type=file]').first().setInputFiles(path.join(output, 'fixture-source.json')); await manager.getByRole('button', { name: '确认导入', exact: true }).click(); await manager.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.book-grid .book-card').first().getByRole('button', { name: '查看 山海来信·1', exact: true }).click(); detail = page.getByRole('dialog', { name: '书籍详情', exact: true });
  const manual = detail.getByRole('button', { name: /使用此版本（未核验）/ }); await expect(manual).toBeVisible(); await expect(detail.getByRole('button', { name: '开始阅读', exact: true })).toHaveCount(0);
  pass('Adding a source invalidates an earlier no-source lookup; unverified editions never auto-open');
  await manual.click(); await expect(detail.getByRole('button', { name: '开始阅读', exact: true })).toBeEnabled(); await detail.getByRole('button', { name: '开始阅读', exact: true }).click();
  await expect(page.locator('.reader-document h1')).toHaveText('第一章 长街'); await expect.poll(async () => (await store('books'))[0].progress?.chapterTitle).toBe('第一章 长街');
  const before = (await store('books'))[0]; assert.ok(before.sourceId.startsWith('book-source-')); assert.equal(before.catalog.itemId, '100');
  await page.getByRole('button', { name: '返回图书馆', exact: true }).click(); await expect(page).toHaveURL(/section=publication/);
  await page.locator('.book-grid .book-card').first().hover(); await page.locator('.book-grid .book-card').first().getByRole('button', { name: '取消关注 山海来信·1', exact: true }).click();
  await expect.poll(async () => (await store('books'))[0].followed).toBe(false); const after = (await store('books'))[0]; assert.equal(after.sourceId, before.sourceId); assert.equal(after.bookUrl, before.bookUrl); assert.equal(after.progress.chapterTitle, before.progress.chapterTitle);
  pass('Reading from a recommendation preserves edition identity, return section and progress after card follow edits');
  await nav().getByRole('link', { name: '网络小说', exact: true }).click(); await page.getByRole('region', { name: '番茄阅读榜', exact: true }).getByRole('link', { name: '查看全部' }).click();
  await page.locator('.book-grid .book-card').first().getByRole('button', { name: '查看 长街来信·1', exact: true }).click(); detail = page.getByRole('dialog', { name: '书籍详情', exact: true });
  await expect(detail.getByRole('button', { name: '开始阅读', exact: true })).toBeEnabled(); await expect(detail).toContainText('当前阅读书源：受控阅读源'); await detail.getByRole('button', { name: '关闭', exact: true }).click();
  pass('Matching web-fiction title and author automatically selects a reading source');
  const settings = await openBookSourceSettings(page); await settings.getByRole('tab', { name: '独立书源', exact: true }).click(); await settings.getByLabel('启用 受控阅读源', { exact: true }).click(); await expect(settings.getByLabel('启用 受控阅读源', { exact: true })).not.toBeChecked(); await settings.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.book-grid .book-card').first().getByRole('button', { name: '查看 长街来信·1', exact: true }).click(); detail = page.getByRole('dialog', { name: '书籍详情', exact: true }); await expect(detail.getByRole('button', { name: '添加阅读书源' })).toBeVisible(); await detail.getByRole('button', { name: '加入备选书单', exact: true }).click(); await detail.getByRole('button', { name: '关闭', exact: true }).click();
  await page.evaluate(() => { window.__bookUpdated = true; }); await page.getByRole('banner').getByRole('button', { name: /^我的(?:，|$)/ }).click(); await page.getByRole('dialog', { name: '我的', exact: true }).getByRole('button', { name: '我的书单', exact: true }).click(); const follows = page.getByRole('dialog', { name: '我的书单', exact: true }); await expect(follows.getByRole('button', { name: '检查更新', exact: true })).toHaveCount(0); await expect(follows.locator('.book-card-tags')).toHaveCount(0); await follows.getByRole('button', { name: '移入书架 长街来信·1', exact: true }).click(); await expect(follows.getByRole('button', { name: '查看 长街来信·1', exact: true })).toHaveCount(0); await follows.getByRole('button', { name: '关闭', exact: true }).click();
  await nav().getByRole('link', { name: '我的书架', exact: true }).click(); await page.getByRole('button', { name: '检查更新', exact: true }).click(); await expect(page.getByRole('region', { name: '我的书架', exact: true })).toContainText('第三章');
  pass('Shortlisted books stay free of update controls and transfer to the shelf for actual chapter checks');
  await page.reload(); assert.equal((await store('books')).length, 2); assert.equal((await store('sources')).length, 1);
  for (const width of [1365, 390]) { await page.setViewportSize({ width, height: 844 }); await expect(nav()).toBeVisible(); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false); await page.screenshot({ path: path.join(output, `catalog-${width}.png`) }); }
  pass('Catalog follows and reading records persist; desktop and narrow layouts avoid horizontal overflow');
  assert.deepEqual(report.errors, []); report.passed = true; pass('No renderer exceptions');
})().catch(async error => { report.failure = error.stack; process.exitCode = 1; if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); }).finally(async () => { if (app) await app.close(); if (profile) await fs.rm(profile, { recursive: true, force: true }); await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2)); if (report.failure) console.error(report.failure); });
