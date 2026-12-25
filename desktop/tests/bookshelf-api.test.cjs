const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { startBookshelfApi, downloadedChapter } = require('../bookshelf-api.cjs');
const { LibraryFiles } = require('../library-files.cjs');

async function fixture(t, handler) {
  const server = startBookshelfApi(handler, () => {}, 0);
  await once(server, 'listening');
  assert.equal(server.address().address, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return (url, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: url, headers, method }, res => {
      let body = '';
      res.setEncoding('utf8').on('data', data => { body += data; }).on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject).end();
  });
}
test('loopback API only accepts explicit GET paths and no browser or proxy requests', async t => {
  let count = 0;
  const get = await fixture(t, async () => { count++; return { status: 200, data: { books: [] } }; });
  for (const headers of [{ Origin: 'null' }, { Origin: 'https://example.org' }, { Referer: 'http://example.org' },
    { Host: 'books.example' }, { 'Sec-Fetch-Site': 'none' }, { 'X-Forwarded-For': '127.0.0.1' }]) {
    assert.equal((await get('/api/bookshelf', headers)).status, 403);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD']) assert.equal((await get('/api/bookshelf', {}, method)).status, 405);
  for (const path of ['/api/books', '/api/bookshelf/..', '/api/bookshelf/b/chapters/-1', '/api/bookshelf/b/chapters/1%2F2']) {
    assert.equal((await get(path)).status, 404);
  }
  assert.equal((await get('/api/bookshelf?url=file:///')).status, 400);
  assert.equal(count, 0);
  const res = await get('/api/bookshelf');
  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
});
test('returns JSON and plain text without exposing internal failures', async t => {
  const get = await fixture(t, async ({ action, id, index }) => {
    if (id === 'unbound') return { status: 409, reason: 'unbound' };
    if (id === 'bad') throw Error('private');
    return { status: 200, data: { action, id, index, content: '原创正文' } };
  });
  const url = '/api/bookshelf/book-123/chapters/0';
  assert.deepEqual(JSON.parse((await get(url)).body), { action: 'content', id: 'book-123', index: 0, content: '原创正文' });
  assert.equal((await get(url + '?format=text')).body, '原创正文');
  assert.equal(JSON.parse((await get('/api/bookshelf/book-123/chapters')).body).action, 'chapters');
  assert.equal(JSON.parse((await get('/api/bookshelf/book-123')).body).action, 'detail');
  assert.equal(JSON.parse((await get('/api/bookshelf/unbound/chapters')).body).reason, 'unbound');
  const failure = await get('/api/bookshelf/bad');
  assert.equal(failure.status, 503);
  assert(!failure.body.includes('private'));
});
test('reads only a registered, completed YYTV text export, including boundaries spanning chunks', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yy-shelf-test-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = new LibraryFiles(root);
  await files.initialize();
  const file = path.join(root, 'book.txt'), receipt = await files.open(file);
  const titles = ['甲', '乙', '丙'], bodies = ['a'.repeat(65510), '正文\r\n下一行', '尾声'];
  const data = Buffer.from('\uFEFF书\r\n人\r\n\r\n' + titles.map((title, i) => title + '\r\n\r\n' + bodies[i] + '\r\n\r\n').join(''));
  await files.write(receipt, data);
  await files.close(receipt);
  const args = { receipt, name: '书', author: '人', titles, bytes: data.length, position: 0 };
  for (const [position, body] of bodies.entries()) assert.equal(await downloadedChapter(files, { ...args, position }), body.replaceAll('\r\n', '\n'));
  assert.equal(await downloadedChapter(files, { ...args, name: '其他' }), undefined);
  await fs.rename(file, file + '.old');
  await fs.symlink(file + '.old', file);
  await assert.rejects(downloadedChapter(files, args));
});
