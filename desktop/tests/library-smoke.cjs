// Controlled, self-authored fixtures only; does not probe or bundle third-party book sources.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'dist/verification/library-preview');
const appPath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const hash = text => { let a = 2166136261, b = 5381; for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
const rawSource = { bookSourceName: '受控样例书源', bookSourceUrl: 'https://fixture.books.invalid/', searchUrl: '/search?key={{key}}&page={{page}}', exploreUrl: '@js:JSON.stringify([{title:typeof process === "undefined" && typeof require === "undefined" ? "文学精选" : "隔离失败",url:"/discover?page={{page}}"},{title:"悬疑",url:"/mystery?page={{page}}"}])', ruleSearch: { bookList: '.book', name: 'h2@text', bookUrl: 'a@href' }, ruleExplore: { bookList: '.book' }, ruleBookInfo: { intro: '#intro@text' }, ruleToc: { chapterList: '.toc a', chapterName: '@text', chapterUrl: '@href' }, ruleContent: { content: '#content@text' } };
const sourceId = 'book-source-' + hash(rawSource.bookSourceUrl.replace(/\/+$/, ''));
const names = ['山海来信', '长街的灯', '晚风经过的地方', '雨季手记', '走向群山', '无声的回廊', '时间的另一面', '一纸微光', '远山与晴川', '秋日漫游', '旧城来客', '月光航线'];
const books = names.map((name, i) => ({ id: 'book-' + hash(name + '\n林川'), name, author: '林川', sourceId, sourceName: rawSource.bookSourceName, bookUrl: `https://fixture.books.invalid/book/${i}`, cover: '', intro: '山海之间的故事，写给每一个愿意慢下来的人。沿着长街散步，让文字带你走过四季。', kind: i % 2 ? '悬疑' : '文学 连载中', status: i % 3 ? 'ongoing' : 'completed', latestChapter: '第三章 春山可望', wordCount: '24 万字' }));
const chapters = [{ title: '第一章 山海之间', url: 'https://fixture.books.invalid/chapter/1', index: 0 }, { title: '第二章 长街夜色', url: 'https://fixture.books.invalid/chapter/2', index: 1 }, { title: '第三章 春山可望', url: 'https://fixture.books.invalid/chapter/3', index: 2 }];
const paragraph = '清晨，远处的群山被薄雾笼罩。林间的小路通向一座安静的村庄，窗边的书页随着微风轻轻翻动。这是为界面验证编写的原创样例文字，不来自任何第三方书籍。';
let app, page; const evidence = { checks: [], errors: [], fixtures: true };
const pass = name => { evidence.checks.push(name); console.log('PASS ' + name); };
async function overflow() { return page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); }
async function readingAnchor() {
  return page.evaluate(async () => {
    const rows = await new Promise((resolve, reject) => { const request = indexedDB.open('yytv-library'); request.onerror = () => reject(request.error); request.onsuccess = () => { const db = request.result, read = db.transaction('books').objectStore('books').getAll(); read.onsuccess = () => { db.close(); resolve(read.result); }; read.onerror = () => reject(read.error); }; });
    const book = rows.find(b => b.progress), journal = JSON.parse(localStorage.getItem('yytv-library-reading-resume') || 'null');
    return journal?.id === book?.id && journal.progress.updatedAt >= (book.progress?.updatedAt || 0) ? journal.progress.characterOffset : book?.progress?.characterOffset;
  });
}
(async () => {
  await fs.mkdir(output, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-library-ui-'));
  await fs.writeFile(path.join(output, 'fixture-source.json'), JSON.stringify(rawSource));
  try {
    const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
    app = await _electron.launch({ executablePath: appPath, args: [], env, timeout: 60000 }); page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.webContents.setBackgroundThrottling(false); window.hide(); });
    page.on('pageerror', e => evidence.errors.push(e.message));
    await page.waitForURL('https://libretv.localhost/**', { timeout: 60000 });
    await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
    // Electron's custom scheme bypasses CDP request interception. Install the same fixture
    // transport before navigation and reload; categories still reach the real packaged API.
    const installFixtures = ({ books, chapters, paragraph }) => {
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (String(input).startsWith('/api/books/catalog')) return new Response(JSON.stringify({ error: '推荐接口不参与此阅读回归样例' }), { status: 502 });
        if (String(input) !== '/api/books') return original(input, init);
        const b = JSON.parse(init.body); if (b.action === 'categories') return original(input, init);
        if (b.action === 'probe') {
          if (window.__slowBookProbe) return new Promise((resolve, reject) => { init.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }); });
          return original(input, init);
        }
        let result;
        if (b.action === 'search' || b.action === 'explore') result = Number(b.page || 1) > 1 ? [] : b.keyword && b.keyword !== '林川' ? books.filter(v => v.name.includes(b.keyword)) : books;
        if (b.action === 'detail') result = { ...b.book, tocUrl: 'https://fixture.books.invalid/toc' };
        if (b.action === 'chapters') result = chapters;
        if (b.action === 'content') result = Array.from({ length: 45 }, (_, i) => `${i + 1}，${paragraph}`).join('\n\n');
        return new Response(JSON.stringify({ result }), { headers: { 'Content-Type': 'application/json' } });
      };
    };
    await page.addInitScript(installFixtures, { books, chapters, paragraph });
    await page.evaluate(installFixtures, { books, chapters, paragraph });
    await page.getByRole('link', { name: '图书馆', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '图书馆分页' })).toBeVisible();
    await page.getByRole('button', { name: '导入书源 JSON', exact: true }).click();
    const sourceDialog = page.getByRole('dialog', { name: '书源管理', exact: true });
    await sourceDialog.getByRole('tab', { name: '单个添加', exact: true }).click();
    await sourceDialog.locator('input[type=file]').first().setInputFiles(path.join(output, 'fixture-source.json'));
    await expect(sourceDialog.getByText('确认导入', { exact: true }).first()).toBeVisible();
    await sourceDialog.getByRole('button', { name: '确认导入', exact: true }).click();
    await sourceDialog.getByText('检测与高级管理', { exact: true }).click();
    await sourceDialog.getByRole('button', { name: '测活已启用', exact: true }).click();
    await expect(sourceDialog.locator('.book-health-badge')).toHaveText('检测失败', { timeout: 60000 });
    await sourceDialog.getByRole('button', { name: '详情', exact: true }).click();
    await expect(sourceDialog.locator('.book-source-diagnostics')).toContainText('搜索');
    await sourceDialog.getByLabel('优先 受控样例书源', { exact: true }).click();
    await expect(sourceDialog.getByLabel('优先 受控样例书源', { exact: true })).toBeChecked();
    await sourceDialog.getByLabel('选择当前筛选书源', { exact: true }).check();
    await sourceDialog.getByRole('button', { name: '停用所选', exact: true }).click();
    await expect(sourceDialog.getByLabel('启用 受控样例书源', { exact: true })).not.toBeChecked();
    await sourceDialog.getByRole('button', { name: '启用所选', exact: true }).click();
    await app.evaluate(({ session }, file) => session.defaultSession.once('will-download', (_event, item) => item.setSavePath(file)), path.join(output, 'selected-source.json'));
    await sourceDialog.getByRole('button', { name: '导出所选 1 个', exact: true }).click();
    await expect.poll(async () => { try { return JSON.parse(await fs.readFile(path.join(output, 'selected-source.json'), 'utf8')).length; } catch { return 0; } }).toBe(1);
    await page.evaluate(() => { window.__slowBookProbe = true; });
    await sourceDialog.getByRole('button', { name: '测活所选', exact: true }).click();
    await sourceDialog.getByRole('button', { name: '停止检测', exact: true }).click();
    await expect(sourceDialog.locator('.book-probe-controls')).toContainText('已停止');
    await expect(sourceDialog.locator('.book-health-badge')).toHaveText('检测失败');
    await page.evaluate(() => { window.__slowBookProbe = false; });
    pass('Source health diagnostics, selection, bulk controls, priority and cancellation');
    await sourceDialog.getByRole('button', { name: '编辑 受控样例书源', exact: true }).click();
    const editor = sourceDialog.getByLabel('Legado 3 JSON', { exact: true });
    const edited = JSON.parse(await editor.inputValue()); edited.searchUrl = '/changed';
    await editor.fill(JSON.stringify(edited)); await sourceDialog.getByRole('button', { name: '保存书源', exact: true }).click();
    await expect(sourceDialog.locator('.book-health-badge')).toHaveText('未检测');
    await sourceDialog.locator('input[type=file]').first().setInputFiles(path.join(output, 'fixture-source.json'));
    await sourceDialog.getByRole('button', { name: '确认导入', exact: true }).click();
    await expect(sourceDialog.getByLabel('优先 受控样例书源', { exact: true })).toBeChecked();
    pass('Editing invalidates old checks and reimport preserves priority');
    await sourceDialog.getByRole('tab', { name: '订阅', exact: true }).click();
    await sourceDialog.getByRole('button', { name: '添加订阅', exact: true }).click();
    await sourceDialog.getByLabel('订阅名称（选填）', { exact: true }).fill('安全测试');
    await sourceDialog.getByLabel('订阅地址', { exact: true }).fill('http://127.0.0.1/private.json');
    await sourceDialog.getByRole('button', { name: '添加并检测', exact: true }).click();
    await expect(sourceDialog.locator('.book-error')).toContainText('拒绝');
    await sourceDialog.getByRole('button', { name: '取消', exact: true }).click();
    await sourceDialog.getByRole('tab', { name: '单个添加', exact: true }).click();
    await page.screenshot({ path: path.join(output, 'source-manager.png') });
    pass('Online source import rejects private network targets');
    await sourceDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(sourceDialog).toHaveCount(0);
    await page.getByRole('link', { name: '书源发现', exact: true }).click();
    await expect(page.getByRole('button', { name: '文学精选', exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.book-grid .book-card')).toHaveCount(12);
    pass('Legado JSON preview/import and actual packaged QuickJS categories');
    await expect(page.getByText('已导入 1 个书源', { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 1470, height: 956 }); await page.screenshot({ path: path.join(output, 'library-desktop.png') }); assert.equal(await overflow(), false);
    await page.setViewportSize({ width: 1365, height: 768 }); assert.equal(await overflow(), false); await page.screenshot({ path: path.join(output, 'library-air-size.png') });
    await page.getByRole('button', { name: '筛选', exact: true }).click();
    await page.locator('.book-filters select').nth(1).selectOption('文学');
    await expect(page.locator('.book-grid .book-card')).toHaveCount(6);
    await page.getByRole('button', { name: '重置书籍筛选' }).click();
    await expect(page.locator('.book-grid .book-card')).toHaveCount(12); pass('Category filter/reset and 1365×768 overflow');
    await page.locator('#global-search').fill('林川'); await page.locator('#global-search').press('Enter');
    await expect(page.getByRole('heading', { name: '“林川”的搜索结果' })).toBeVisible();
    await expect(page.locator('.book-grid .book-card')).toHaveCount(12); pass('Library-scoped author search');
    await page.locator('.book-grid .book-card').first().hover();
    await expect(page.getByRole('button', { name: '关注 山海来信', exact: true })).toBeVisible(); await page.getByRole('button', { name: '关注 山海来信', exact: true }).click();
    await page.getByRole('banner').getByRole('button', { name: /^我的(?:，|$)/ }).click(); await page.getByRole('dialog', { name: '我的', exact: true }).getByRole('button', { name: '我的书单', exact: true }).first().click();
    const follows = page.getByRole('dialog', { name: '我的书单', exact: true }); await expect(follows.locator('.book-card')).toHaveCount(1); await page.screenshot({ path: path.join(output, 'book-follows.png') }); await follows.getByRole('button', { name: '关闭', exact: true }).click(); await expect(follows).toHaveCount(0); pass('Independent book follow cards');
    await page.locator('.book-grid .book-card').first().getByRole('button', { name: '查看 山海来信', exact: true }).click();
    const detail = page.getByRole('dialog', { name: '书籍详情', exact: true }); await expect(detail.getByRole('button', { name: '开始阅读', exact: true })).toBeEnabled(); await detail.getByRole('button', { name: '开始阅读', exact: true }).click();
    await expect(page.locator('.reader-document h1')).toHaveText(chapters[0].title); pass('Details → TOC → chapter reading');
    const surface = page.locator('.reader-surface');
    await expect(page.locator('.book-reader')).toHaveAttribute('data-reading-mode', 'paged');
    await expect(surface).toHaveAttribute('data-page', '1');
    const box = await surface.boundingBox();
    await surface.click({ position: { x: box.width * .8, y: box.height * .5 } });
    await expect(surface).toHaveAttribute('data-page', '2');
    await surface.click({ position: { x: box.width * .1, y: box.height * .5 } });
    await expect(surface).toHaveAttribute('data-page', '1');
    await surface.focus(); await page.keyboard.press('ArrowRight'); await expect(surface).toHaveAttribute('data-page', '2');
    await page.keyboard.press('Space'); await expect(surface).toHaveAttribute('data-page', '3');
    await page.keyboard.press('Shift+Space'); await expect(surface).toHaveAttribute('data-page', '2');
    assert.equal(await page.locator('.reader-document h1').innerText(), chapters[0].title);
    pass('Mouse left clicks, arrow keys and space turn pages within a chapter');
    await page.mouse.move(box.x + box.width * .7, box.y + box.height * .5); await page.mouse.wheel(120, 0);
    await expect(surface).toHaveAttribute('data-page', '3');
    await page.mouse.wheel(100, 0); await page.mouse.wheel(70, 0); await expect(surface).toHaveAttribute('data-page', '3');
    pass('Trackpad horizontal gesture turns once despite momentum');
    await page.mouse.dblclick(box.x + box.width * .65, box.y + box.height * .5);
    await page.waitForTimeout(350); // Ensure the deferred single-click action was cancelled.
    await expect(surface).toHaveAttribute('data-page', '3');
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await surface.focus(); await page.keyboard.press('End');
    await page.keyboard.press('ArrowRight'); await expect(page.locator('.reader-document h1')).toHaveText(chapters[1].title);
    await expect(surface).toHaveAttribute('data-page', '1');
    await surface.focus(); await page.keyboard.press('ArrowLeft'); await expect(page.locator('.reader-document h1')).toHaveText(chapters[0].title);
    await surface.focus(); await page.keyboard.press('Home'); await expect(surface).toHaveAttribute('data-page', '1');
    pass('Page boundaries move between chapters and selection does not turn pages');
    // The chapter heading can render before ResizeObserver's next-frame layout completes.
    await surface.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await surface.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await expect(surface).toHaveAttribute('data-page', '3');
    await page.locator('.reader-document').evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
    const clippedLines = await page.locator('.reader-page-stage').evaluate(stage => {
      const box = stage.getBoundingClientRect(), clipped = [];
      for (const p of stage.querySelectorAll('.reader-text p')) {
        const range = document.createRange(); range.selectNodeContents(p);
        for (const r of range.getClientRects()) {
          if (r.right > box.left + 2 && r.left < box.right - 2 && r.bottom > box.top + 2 && r.top < box.bottom - 2 && (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1)) clipped.push({ x: r.x, y: r.y, width: r.width, height: r.height });
        }
      }
      return clipped;
    });
    assert.deepEqual(clippedLines, [], 'whole text lines fit inside the current page');
    await page.screenshot({ path: path.join(output, 'reader-paged-desktop.png') });
    await page.reload(); await expect(surface).toHaveAttribute('data-page', '3');
    pass('Page and reading mode persist across reload');
    const anchor = await readingAnchor();
    await page.getByRole('button', { name: '切换为滚动阅读', exact: true }).click();
    await expect(page.locator('.book-reader')).toHaveAttribute('data-reading-mode', 'scroll');
    await expect.poll(() => surface.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    assert.ok(Math.abs((await readingAnchor()) - anchor) <= 100, 'mode switch preserves the same text within a few lines');
    pass('Switching to scroll preserves the current text position');
    await page.locator('.reader-scroll').evaluate(el => el.scrollTop = (el.scrollHeight - el.clientHeight) * .43);
    await expect.poll(() => page.locator('.reader-bottom-bar small').innerText()).toContain('43%');
    await page.getByTitle('阅读设置', { exact: true }).click(); const settings = page.getByRole('dialog', { name: '阅读设置', exact: true });
    await settings.getByRole('button', { name: '护眼', exact: true }).click(); await settings.locator('input[type=range]').first().fill('26'); await settings.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(settings).toHaveCount(0);
    evidence.beforeReload = await page.evaluate(() => ({ scroll: document.querySelector('.reader-scroll').scrollTop, journal: localStorage.getItem('yytv-library-reading-resume'), percent: document.querySelector('.reader-bottom-bar small').textContent }));
    await page.screenshot({ path: path.join(output, 'reader-paper-desktop.png') });
    await page.reload(); await expect(page.locator('.reader-document h1')).toHaveText(chapters[0].title); await expect(page.locator('.book-reader')).toHaveClass(/reader-theme-paper/); await expect(page.locator('.book-reader')).toHaveCSS('--reader-font-size', '26px');
    await expect.poll(() => page.locator('.reader-bottom-bar small').innerText()).not.toContain('0%'); pass('Chapter position and typography persist across reload');
    await page.getByTitle('章节目录', { exact: true }).click(); const toc = page.getByRole('dialog', { name: '章节目录', exact: true }); await toc.getByRole('button', { name: chapters[1].title, exact: true }).click(); await expect(toc).toHaveCount(0); await expect(page.locator('.reader-document h1')).toHaveText(chapters[1].title);
    await page.locator('.reader-scroll').focus(); await page.keyboard.press('ArrowRight'); await expect(page.locator('.reader-document h1')).toHaveText(chapters[2].title); pass('Chapter menu and keyboard navigation');
    await page.getByRole('button', { name: '切换为翻页阅读', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await overflow(), false); await page.screenshot({ path: path.join(output, 'reader-mobile.png') });
    await page.getByRole('button', { name: '返回图书馆', exact: true }).click(); await expect(page).toHaveURL(/\/library\?q=/); await expect(page.getByRole('heading', { name: '继续阅读', exact: true })).toBeVisible(); assert.equal(await overflow(), false); await page.screenshot({ path: path.join(output, 'library-mobile.png') });
    pass('Narrow layout and return preserves library search');
    await page.getByRole('link', { name: '首页', exact: true }).click();
    for (const width of [1365, 1024, 800, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await overflow(), false, `video homepage overflow at ${width}`);
      const nav = await page.locator('.site-header-inner').evaluate(el => [...el.querySelectorAll('a,button,summary,input')].filter(n => n.getBoundingClientRect().width && !n.closest('.topbar-menu')).map(n => ({ text: n.getAttribute('aria-label') || n.textContent, left: n.getBoundingClientRect().left, right: n.getBoundingClientRect().right })));
      assert.ok(nav.every(n => n.left >= 0 && n.right <= width + 1), `clipped video navigation at ${width}: ${JSON.stringify(nav)}`);
    }
    pass('Existing video homepage navigation remains usable at four widths');
    assert.deepEqual(evidence.errors, []); pass('No renderer exceptions');
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(evidence, null, 2));
  } catch (e) {
    evidence.failure = e.stack; await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(evidence, null, 2)); if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw e;
  } finally { if (app) await app.close(); await fs.rm(profile, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
