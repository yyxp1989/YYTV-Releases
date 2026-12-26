const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { coldClear, HttpCache, consumeHttpCleanup } = require('../http-cache.cjs');
const DAY = 86400000;
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-http-'))), data = path.join(root, 'Cache/Cache_Data'); await fs.mkdir(data, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (name, age) => { const file = path.join(data, name); await fs.writeFile(file, 'fixture'); await fs.utimes(file, new Date(Date.now() - age * DAY), new Date(Date.now() - age * DAY)); return file; };
  return { root, data, write, exists: file => fs.access(file).then(() => true, () => false) };
}
for (const days of [7, 30]) test(`cold cleanup removes entire entries older than ${days} days and preserves newer/unknown/user data`, async t => {
  const f = await fixture(t), old = await f.write('a'.repeat(16) + '_0', days + 1), young = await f.write('b'.repeat(16) + '_0', days - 1);
  const mixed = await f.write('c'.repeat(16) + '_0', days + 10); await f.write('c'.repeat(16) + '_1', 1);
  const unknown = await f.write('unknown-user-file', 100), index = await f.write('index', 1);
  const cookie = path.join(f.root, 'Cookies'); await fs.writeFile(cookie, 'durable');
  const report = coldClear(f.root, Date.now() - days * DAY); assert.equal(report.count, 1);
  assert.equal(await f.exists(old), false); assert.equal(await f.exists(index), false);
  for (const file of [young, mixed, unknown, cookie]) assert.equal(await f.exists(file), true);
});
test('a symlink cache directory cannot touch outside files', async t => {
  const f = await fixture(t), outside = path.join(f.root, 'outside'); await fs.mkdir(outside); const file = path.join(outside, 'a'.repeat(16) + '_0'); await fs.writeFile(file, 'safe');
  await fs.rm(f.data, { recursive: true }); await fs.symlink(outside, f.data); assert.equal(coldClear(f.root, Date.now()).count, 0); assert.equal(await fs.readFile(file, 'utf8'), 'safe');
});
test('manual clear uses HTTP API only and pending age cleanup runs once', async t => {
  const f = await fixture(t), calls = [], session = { getCacheSize: async () => 123, clearCache: async () => calls.push('http') };
  const service = new HttpCache(f.root, session); await service.clearAll(); assert.deepEqual(calls, ['http']); assert.equal((await service.status()).last.days, 'all');
  await f.write('a'.repeat(16) + '_0', 40); await service.schedule(30, '/library?section=comic');
  const report = consumeHttpCleanup(f.root); assert.equal(report.count, 1); assert.equal(report.returnPath, '/library?section=comic'); assert.equal(consumeHttpCleanup(f.root), null);
  await assert.rejects(service.schedule(0, '/'));
});
