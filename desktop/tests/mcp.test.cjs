// Set YYTV_TEST_MCP to verify a packaged binary. Otherwise build from the current source.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

const target = path.resolve(__dirname, '../../.desktop/mcp-target');
const command = process.env.YYTV_TEST_MCP || path.join(target, 'release/yytv-mcp');
test.before(() => {
  if (!process.env.YYTV_TEST_MCP) execFileSync('cargo', ['build', '--locked', '--release',
    '--target-dir', target, '--manifest-path', path.resolve(__dirname, '../mcp/Cargo.toml')], { stdio: 'inherit' });
});
async function setup(t, modern = false) {
  const calls = [];
  const api = http.createServer((req, res) => {
    calls.push([req.method, req.url]);
    const send = (data, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    const base = '/api/bookshelf';
    const books = [{ id: 'book-test', name: '山河记', author: '作者甲' }, { id: 'book-other', name: '灯影', author: '作者乙' }];
    const chapters = [3, 8, 10, 12].map(index => ({ index, title: '章节' + index }));
    if (req.url === base) return send({ books });
    if (req.url === base + '/book-test') return send({ ...books[0], progress: { chapterIndex: 3 } });
    if (req.url === base + '/book-unbound/chapters') return send({ reason: 'unbound' }, 409);
    if (req.url === base + '/book-test/chapters') return send({ chapters });
    if (req.url === base + '/redirect') return res.writeHead(302, { Location: '/private' }).end();
    for (const row of chapters) {
      if (req.url !== base + '/book-test/chapters/' + row.index) continue;
      if (row.index === 12) return send({ error: 'private source information' }, 502);
      const content = row.index === 8 ? '星'.repeat(25000) : '🌙山河，与山河';
      return send({ ...row, id: 'book-test', from: 'cache', content });
    }
    send({}, 404);
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  const child = spawn(command, [], { env: { YYTV_BOOKSHELF_PORT: String(api.address().port), HTTP_PROXY: 'http://127.0.0.1:1' } });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => { child.kill(); api.close(); api.closeAllConnections(); });
  let next = 0;
  async function rpc(method, params = {}, notify = false) {
    const id = notify ? undefined : ++next;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (notify) return;
    const line = await output.next();
    assert(!line.done, 'MCP stopped unexpectedly');
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    return response;
  }
  if (modern) return { rpc, calls };
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'yytv-mcp');
  await rpc('notifications/initialized', {}, true);
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  async function ok(name, args) {
    const { error, result } = await call(name, args);
    assert(!error && !result.isError, JSON.stringify(error || result));
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  }
  return { rpc, call, ok, calls, api };
}

const book = { book_id: 'book-test' };
test('stdio tools, filtering, paging and Unicode offsets', { timeout: 15000 }, async t => {
  const { rpc, ok, calls } = await setup(t);
  const { tools } = (await rpc('tools/list')).result;
  assert.equal(tools.length, 7);
  assert(tools.every(row => row.annotations.readOnlyHint));
  assert.equal((await ok('list_books', { keyword: '作者乙' })).books[0].id, 'book-other');
  assert.equal((await ok('get_book', book)).progress.chapterIndex, 3);
  const page = await ok('list_chapters', { ...book, limit: 1, offset: 1 });
  assert.equal(page.next_offset, 2);
  assert.equal(page.chapters[0].index, 8);
  assert.equal((await ok('search_chapters', { ...book, keyword: '章节1' })).total, 2);
  const text = await ok('read_chapter', { ...book, index: 3, offset: 1, limit: 2 });
  assert.equal(text.content, '山河');
  assert.equal(text.next_offset, 3);
  assert(calls.every(([method]) => method === 'GET'));
});

test('range and search follow sparse directory indices, truncate and report interrupted scans', { timeout: 15000 }, async t => {
  const { ok } = await setup(t);
  const block = await ok('read_chapter_range', { ...book, start_index: 3, count: 4 });
  assert.deepEqual(block.chapters.map(c => c.index), [3,8]);
  assert.equal(block.next_index, 10);
  const offset = block.chapters[1].next_offset;
  assert.equal(offset + block.chapters[0].total_chars, 24000);
  const tail = await ok('read_chapter', { ...book, index: 8, offset });
  assert.equal(tail.content.length + offset, 25000);
  const search = await ok('search_content', { ...book, keyword: '山河' });
  assert.equal(search.scanned, 3);
  assert.equal(search.next_index, 12);
  assert.match(search.error, /502/);
  assert(!search.error.includes('private'));
  assert.deepEqual(search.hits.map(h => [h.index,h.matches,h.offset]), [[3,2,1],[10,2,1]]);
});

test('rejects unsafe arguments, unbound sources and redirects, handles YYTV not running', { timeout: 15000 }, async t => {
  const { call, rpc, calls, api } = await setup(t);
  for (const [name, args] of [
    ['get_book', { book_id: '../api' }], ['read_chapter', { ...book, index: -1 }],
    ['read_chapter_range', { ...book, count: 11, start_index: 3 }],
    ['search_content', { ...book, keyword: '  ' }], ['read_chapter', { ...book, index: 3, url: 'https://example.org' }],
    ['save_progress', book],
  ]) {
    const reply = await call(name, args);
    assert(reply.error || reply.result.isError);
  }
  assert.equal(calls.length, 0);
  assert.match((await call('list_chapters', { book_id: 'book-unbound' })).result.structuredContent.error, /unbound/);
  assert((await call('get_book', { book_id: 'redirect' })).result.isError);
  assert(!calls.some(([,url]) => url === '/private'));
  api.closeAllConnections();
  await new Promise(resolve => api.close(resolve));
  assert.match((await call('list_books')).result.structuredContent.error, /YYTV/);
  assert.deepEqual((await rpc('ping')).result, {});
});

test('stateless discovery and listing never contact the book API', { timeout: 15000 }, async t => {
  const { rpc, calls } = await setup(t, true);
  const params = { _meta: {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  } };
  const discovery = await rpc('server/discover', params);
  assert(discovery.result.supportedVersions.includes('2026-07-28'));
  assert.equal((await rpc('tools/list', params)).result.tools.length, 7);
  assert.equal(calls.length, 0);
});
