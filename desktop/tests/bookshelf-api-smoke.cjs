// Run against a packaged YYTV with a temporary profile, local download and synthetic online source.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');

async function run() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const url = 'http://127.0.0.1:' + port + '/api/bookshelf';
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-shelf-'));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile, YYTV_BOOKSHELF_PORT: String(port) };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'LIBRETV_DESKTOP_APP_DATA_DIR', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[key];
  let app;
  try {
    app = await _electron.launch({ executablePath: path.resolve(__dirname, '../../dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV'), env, timeout: 60000 });
    const page = await app.firstWindow();
    await page.waitForURL('https://libretv.localhost/**');
    await page.waitForSelector('[aria-label="首页推荐"]');
    assert.equal((await page.evaluate(() => window.libreTVDesktop.mcpSettings(true))).port, port);
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, path.join(profile, 'fixture.txt'));
    await expect.poll(async () => (await fetch(url)).status, { timeout: 15000 }).toBe(200);
    const initial = await page.evaluate(async () => {
      const desktop = window.libreTVDesktop;
      const receipt = await desktop.librarySaveOpen('fixture.txt');
      const bytes = new TextEncoder().encode('\uFEFF测试书\r\n作者\r\n\r\n第三章\r\n\r\n下载正文\r\n\r\n');
      await desktop.librarySaveWrite(receipt, bytes);
      await desktop.librarySaveClose(receipt);
      const chapter = { title: '第三章', index: 2, url: 'https://books.example/3' };
      const book = { id: 'book-one', name: '测试书', author: '作者', sourceId: 'removed', bookUrl: 'https://books.example/1',
        status: 'completed', onShelf: true, followed: false, unread: true, addedAt: 1, updatedAt: 2,
        progress: { chapterIndex: 2, chapterTitle: chapter.title, chapterUrl: chapter.url, offset: 0.25, updatedAt: 1 } };
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (input !== '/api/books') return original(input, init);
        const body = JSON.parse(init.body);
        return Response.json({ result: body.action === 'chapters' ? [chapter] : '书源正文' });
      };
      return new Promise((resolve, reject) => {
        const request = indexedDB.open('yytv-library');
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['sources', 'books', 'downloads'], 'readwrite');
          tx.objectStore('books').put(book);
          tx.objectStore('books').put({ ...book, id: 'book-two', sourceId: 'online' });
          tx.objectStore('books').put({ ...book, id: 'book-list', onShelf: false, followed: true });
          tx.objectStore('sources').put({ id: 'online', bookSourceName: '测试源', enabled: true, bookSourceUrl: 'https://books.example' });
          tx.objectStore('downloads').put({ id: 'd', status: 'completed', receipt, book, chapters: [chapter], bytes: bytes.length, updatedAt: 1 });
          tx.oncomplete = () => { db.close(); resolve(book); };
          tx.onerror = () => reject(tx.error);
        };
      });
    });
    const get = suffix => fetch(url + suffix, { signal: AbortSignal.timeout(10000) });
    assert.equal((await (await get('')).json()).books.length, 2);
    assert.equal((await get('/book-list')).status, 404);
    const detail = await (await get('/book-one')).json();
    assert.equal(detail.progress.offset, 0.25);
    assert.equal(detail.sourceStatus, 'missing');
    const unavailable = await get('/book-one/chapters/99');
    assert.equal(unavailable.status, 404);
    assert.deepEqual((await (await get('/book-one/chapters')).json()).chapters, [{ index: 2, title: '第三章' }]);
    const [a,b] = await Promise.all(['one','two'].map(async name => (await get('/book-' + name + '/chapters/2')).json()));
    assert.equal(a.content, '下载正文'); assert.equal(a.from, 'download');
    assert.equal(b.content, '书源正文'); assert.equal(b.from, 'online');
    assert.equal(await (await get('/book-one/chapters/2?format=text')).text(), '下载正文');
    assert.equal((await fetch(url, { headers: { Origin: 'https://example.org' } })).status, 403);
    const final = await page.evaluate(() => new Promise(resolve => {
      const request = indexedDB.open('yytv-library');
      request.onsuccess = () => {
        const db = request.result;
        const row = db.transaction('books').objectStore('books').get('book-one');
        row.onsuccess = () => { db.close(); resolve(row.result); };
      };
    }));
    assert.deepEqual(final, initial);
    console.log('PASS packaged shelf API, partial download, parallel online fixture, text, origin guard, unchanged book');
  } finally {
    if (app) await app.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
