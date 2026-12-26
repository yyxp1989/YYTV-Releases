// Packaged UI checks use original fixtures in an isolated profile. Optional live metadata audit is separate.
const { _electron, expect } = require('@playwright/test');
const { openBookSourceSettings } = require('./open-book-source-settings.cjs');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict'), sharp = require('sharp');
const root = path.resolve(__dirname, '../..'), output = process.env.YYTV_COMICS_TEST_OUTPUT || path.join(root, '.desktop/comic-boards-20261027/native');
const executablePath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const boards = ['comic-japan', 'comic-china', 'comic-korea', 'comic-europe', 'comic-new', 'comic-completed'];
const names = ['日漫人气', '国漫热门', '韩漫热门', '欧美精选', '新作推荐', '完结佳作'];
const report = { checks: [], errors: [], requests: [], live: [] }, pass = message => { report.checks.push(message); console.log('PASS ' + message); };
let app, page, profile;
(async () => {
  await fs.mkdir(output, { recursive: true }); profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-comic-boards-'));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile }; for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[name];
  app = await _electron.launch({ executablePath, env, timeout: 60000 }); page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.hide(); win.webContents.setBackgroundThrottling(false); });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForURL('https://libretv.localhost/**', { timeout: 60000 });
  await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
  if (process.env.YYTV_COMIC_BOARDS_NETWORK === '1') {
    for (const board of process.env.YYTV_COMIC_MEDIA_ONLY === '1' ? ['comic-new'] : boards) {
      const result = await page.evaluate(async board => { const start = Date.now(); try { const r = await fetch(`/api/books/catalog?board=${board}`, { signal: AbortSignal.timeout(60000) }), data = await r.json(); return { board, status: r.status, count: data.items?.length || 0, sample: data.items?.slice(0, 2).map(b => ({ name: b.name, author: b.author, contentType: b.contentType, catalog: b.catalog })), hasMore: data.hasMore, error: data.error, ms: Date.now() - start }; } catch (e) { return { board, error: e.message, ms: Date.now() - start }; } }, board);
      report.live.push(result); console.log(JSON.stringify(result));
    }
    for (const board of boards) {
      const ref = report.live.find(row => row.board === board && row.status === 200)?.sample?.[0]?.catalog;
      if (!ref) continue;
      const check = await page.evaluate(async ({ ref, board }) => {
        const r = await fetch('/api/books/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ref) }), b = await r.json();
        let cover; if (b.cover) { const image = await fetch('/api/books/cover?url=' + encodeURIComponent(b.cover)); try { const bitmap = await createImageBitmap(await image.blob()); cover = { status: image.status, width: bitmap.width, height: bitmap.height }; bitmap.close(); } catch { cover = { status: image.status, decoded: false }; } }
        const next = await fetch(`/api/books/catalog?board=${board}&page=2`), d = await next.json();
        return { board, detailStatus: r.status, name: b.name, introLength: b.intro?.length, cover, page2: { status: next.status, count: d.items?.length, first: d.items?.[0]?.name, error: d.error }, error: b.error };
      }, { ref, board });
      report.live.push(check); console.log(JSON.stringify(check));
    }
    if (process.env.YYTV_COMIC_LIVE_READING === '1') {
      const imported = JSON.parse(await fs.readFile(path.join(root, 'local-sources/YYTV-Legado3-漫画-已测活-20261027.json'), 'utf8'));
      const source = imported.find(s => s.bookSourceName.includes('MangaDex'));
      const reading = await page.evaluate(async source => {
        const call = async (action, data = {}) => { const r = await fetch('/api/books', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, action, ...data }) }), value = await r.json(); if (!r.ok) throw new Error(value.error); return value.result; };
        const candidates = await call('search', { keyword: '今朝摇曳依旧', page: 1 }); if (!candidates.length) throw new Error('Live search returned no candidates');
        const candidate = candidates[0], id = new URL(candidate.bookUrl).pathname.split('/').filter(Boolean).at(-1), ref = { provider: 'mangadex', itemId: id, kind: 'comic', url: `https://mangadex.org/title/${id}` };
        const catalogResponse = await fetch('/api/books/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ref) }), metadata = await catalogResponse.json(); if (!catalogResponse.ok) throw new Error(metadata.error);
        const attached = { ...metadata, ...candidate, id: metadata.id, name: metadata.name, author: metadata.author, catalog: metadata.catalog, cover: metadata.cover || candidate.cover, intro: metadata.intro || candidate.intro };
        const detailed = await call('detail', { book: attached }), chapters = await call('chapters', { book: detailed });
        if (!chapters.length) throw new Error('Live reading TOC is empty');
        return { action: 'live-reading', name: detailed.name, author: detailed.author, catalogProvider: detailed.catalog?.provider, chapterCount: chapters.length, identityPreserved: detailed.id === metadata.id, coverPreserved: detailed.cover === metadata.cover };
      }, source); report.live.push(reading); console.log(JSON.stringify(reading));
    }
    if (process.env.YYTV_COMIC_MEDIA_ONLY === '1') return;
    await page.goto('https://libretv.localhost/library?section=comic');
    const hero = page.locator('.comic-feature-carousel'); await expect(hero).toBeVisible({ timeout: 30000 });
    await expect.poll(() => hero.locator('.hero-slide-layer.is-current').evaluate(n => Number(getComputedStyle(n).opacity))).toBe(1);
    await page.setViewportSize({ width: 1470, height: 956 }); await page.screenshot({ path: path.join(output, 'live-hero-1470.png') });
    await page.getByRole('region', { name: '国漫热门', exact: true }).scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, 'live-boards-1470.png') });
    return;
  }
  const cover = await sharp(Buffer.from('<svg width="600" height="900" xmlns="http://www.w3.org/2000/svg"><rect width="600" height="900" fill="#153f7b"/><circle cx="400" cy="260" r="160" fill="#168bff"/><path d="M0 750L220 320L600 900H0" fill="#80c3ff"/></svg>')).png().toBuffer();
  await page.route('**/api/books/cover?**', route => route.fulfill({ contentType: 'image/png', body: cover }));
  const install = ({ image, boards, names }) => {
    const original = window.fetch.bind(window); window.__boardCalls = [];
    const hash = text => { let a = 2166136261, b = 5381; for (const c of text) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = Math.imul(b, 33) ^ c.charCodeAt(0); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
    const book = id => ({ id: 'comic-' + hash(`山海漫画${id}\n林川`), name: `山海漫画${id}`, author: '林川', contentType: 'comic', sourceId: 'catalog:manhuagui', sourceName: '看漫画', bookUrl: `https://m.manhuagui.com/comic/${id}/`, cover: `https://cover-fixture.example/${id}.png`, intro: '跨越山海的原创漫画测试故事。', kind: '冒险 / 科幻', status: id % 2 ? 'ongoing' : 'completed', wordCount: '', latestChapter: '第二话', catalog: { provider: 'manhuagui', kind: 'comic', itemId: String(id), url: `https://m.manhuagui.com/comic/${id}/` } });
    const fixtureCovers = new MutationObserver(() => document.querySelectorAll('img').forEach(img => { if ((img.getAttribute('src') || '').startsWith('/api/books/cover')) img.src = 'data:image/png;base64,' + image; }));
    fixtureCovers.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    window.fetch = async (input, init) => {
      const value = String(input);
      if (value.startsWith('/api/books/cover')) return new Response(Uint8Array.from(atob(image), c => c.charCodeAt(0)), { headers: { 'Content-Type': 'image/png' } });
      if (value.startsWith('/api/books/catalog')) {
        if (init?.method === 'POST') { const ref = JSON.parse(init.body); return Response.json(book(Number(ref.itemId))); }
        const params = new URL(value, location.origin).searchParams, board = params.get('board'), page = Number(params.get('page') || 1), index = boards.indexOf(board);
        if (index < 0) return Response.json({ error: '漫画受控测试不查询文本推荐' }, { status: 502 });
        window.__boardCalls.push({ board, page });
        return Response.json({ items: Array.from({ length: page === 1 ? 12 : 3 }, (_, i) => book(index * 100 + (page - 1) * 20 + i + 1)), hasMore: page === 1, title: `${names[index]} · 平台原有顺序`, url: 'https://m.manhuagui.com/list/', fetchedAt: Date.now(), categories: [], category: '' });
      }
      if (value === '/api/books') {
        const data = JSON.parse(init.body); window.__boardCalls.push({ action: data.action, type: data.source.bookSourceType });
        if (data.action === 'categories') return original(input, init);
        if (data.action === 'explore') return Response.json({ result: [] });
        if (data.action === 'search') { const id = Number(data.keyword.match(/\d+/)?.[0] || 1); return Response.json({ result: [{ ...book(id), sourceId: data.source.id, sourceName: data.source.bookSourceName, catalog: undefined }] }); }
        if (data.action === 'detail') return Response.json({ result: data.book });
        if (data.action === 'chapters') return Response.json({ result: [0, 1].map(index => ({ title: `第${index + 1}话`, index, url: `https://comic-fixture.example/chapter/${index}` })) });
      }
      return original(input, init);
    };
  };
  await page.addInitScript(install, { image: cover.toString('base64'), boards, names }); await page.evaluate(install, { image: cover.toString('base64'), boards, names });
  await page.goto('https://libretv.localhost/library?section=comic');
  const hero = page.getByRole('region', { name: '漫画精选轮播，左右滑动或点击画面切换', exact: true });
  await expect(hero).toBeVisible(); await expect(hero.locator('.hero-choices button')).toHaveCount(5);
  for (const name of names) await expect(page.getByRole('region', { name, exact: true })).toBeAttached();
  assert(await page.locator('.book-library .book-publication-categories').count() === 0); pass('six comic columns and a five-item hero work without bundled reading sources');
  const active = () => hero.locator('.hero-choices button[aria-pressed=true]').getAttribute('aria-label');
  const first = await active(); await hero.focus(); await page.keyboard.press('ArrowRight'); await expect.poll(active).not.toBe(first);
  await expect(hero.locator('.hero-slide-layer.is-exiting')).toHaveCount(1); pass('manual switching uses the existing crossfade');
  const manual = await active(); await expect.poll(active, { timeout: 7000 }).not.toBe(manual); pass('automatic five-second rotation continues after a manual switch');
  const oldGroup = await hero.locator('.hero-choices button').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
  await hero.locator('.hero-choices button').last().click(); await hero.focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(() => hero.locator('.hero-choices button').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))).then(JSON.stringify)).not.toBe(JSON.stringify(oldGroup)); pass('finishing a hero group draws another group');
  const now = await active(); await hero.dispatchEvent('wheel', { deltaX: 100, deltaY: 0 }); await expect.poll(active).not.toBe(now); pass('trackpad horizontal scrolling switches recommendations');
  await page.setViewportSize({ width: 1470, height: 956 }); await expect.poll(() => hero.locator('.hero-slide-layer.is-current').evaluate(n => Number(getComputedStyle(n).opacity))).toBe(1); await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); }); await page.screenshot({ path: path.join(output, 'comic-hero-1470.png') });
  const rail = page.getByRole('region', { name: '日漫人气', exact: true }); await rail.getByRole('link', { name: '查看全部' }).click();
  await expect(page.getByRole('link', { name: '返回漫画', exact: true })).toBeVisible();
  // The next page can already be loaded when the first page fits the viewport.
  await page.locator('.book-full-board .book-card').nth(11).scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => window.__boardCalls.some(c => c.board === 'comic-japan' && c.page === 2))).toBe(true);
  await expect(page.locator('.book-full-board .book-card')).toHaveCount(15); pass('full comic board loads distinct next-page entries with continuous scrolling');
  await page.getByRole('link', { name: '返回漫画', exact: true }).click();
  const manager = await openBookSourceSettings(page, 'comic'); await manager.getByRole('tab', { name: '独立漫画源', exact: true }).click();
  const sources = [0, 2].map(type => ({ bookSourceType: type, bookSourceName: type ? '原创漫画源' : '隔离文本源', bookSourceUrl: 'https://comic-fixture.example/', searchUrl: '/?q={{key}}', ruleSearch: { bookList: 'article' }, ruleToc: { chapterList: 'a' }, ruleContent: { content: 'img@src' } }));
  await manager.locator('input[type=file]').first().setInputFiles({ name: 'fixtures.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sources)) });
  await manager.getByRole('button', { name: '确认导入', exact: true }).click(); await expect(manager.locator('.book-source-type')).toHaveText('漫画');
  await page.keyboard.press('Escape'); await expect(manager).not.toBeVisible();
  await page.getByRole('region', { name: '日漫人气', exact: true }).getByRole('button', { name: '查看 山海漫画1', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '漫画详情', exact: true }); await expect(detail.getByRole('button', { name: /章节目录/ })).toBeVisible(); await detail.getByRole('button', { name: /章节目录/ }).click(); await expect(detail.getByRole('button', { name: '第1话', exact: true })).toBeVisible();
  const calls = await page.evaluate(() => window.__boardCalls.filter(c => c.action === 'search' || c.action === 'chapters')); assert(calls.length > 0 && calls.every(c => c.type === 2)); pass('recommendation selection automatically resolves a real TOC using only imported comic sources');
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0); assert(await page.evaluate(() => getComputedStyle(document.body).overflow !== 'hidden')); pass('closing comic details releases body scrolling');
  await page.setViewportSize({ width: 390, height: 780 }); await hero.scrollIntoViewIfNeeded(); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)); await expect.poll(() => hero.locator('.hero-slide-layer.is-current').evaluate(n => Number(getComputedStyle(n).opacity))).toBe(1); await page.screenshot({ path: path.join(output, 'comic-hero-390.png') }); pass('comic hero and cards fit a narrow viewport without page overflow');
  assert.equal(report.errors.length, 0); report.requests = await page.evaluate(() => window.__boardCalls); pass('no unhandled renderer errors');
})().catch(error => { report.failure = error.stack; console.error(error); process.exitCode = 1; }).finally(async () => {
  if (page && report.failure) await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {});
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await app?.close().catch(() => {}); if (profile) await fs.rm(profile, { recursive: true, force: true });
});
