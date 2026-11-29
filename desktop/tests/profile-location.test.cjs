const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProfileLocation, resolveProfileLocation, POINTER, PENDING } = require('../profile-location.cjs');
function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yytv-location-'))), root = path.join(base, 'appData');
  fs.mkdirSync(root); const source = path.join(root, 'YYTV'), target = path.join(base, 'chosen'); fs.mkdirSync(source); fs.mkdirSync(target);
  const files = ['IndexedDB/data', 'Local Storage/leveldb/data', 'Sync/state.json', 'Server/lan.json', 'Metadata/ratings', 'Service Worker/CacheStorage/video', 'Runtime/app/file', 'Notifications/follows.json', 'Backups/existing/file', 'Updates/preferences.json'];
  for (const name of files) { fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true }); fs.writeFileSync(path.join(source, name), name); }
  fs.symlinkSync('YYTV', path.join(root, 'LibreTV'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const manager = new ProfileLocation({ appData: root, directory: source });
  return { base, root, source, target, files, manager, queue() { const choice = manager.select(target); manager.schedule(choice.token, '/?catalog=anime'); }, resolve(options = {}) { return resolveProfileLocation(root, { assertIdle() {}, ...options }); } };
}
function check(f) {
  for (const name of f.files) assert.equal(fs.readFileSync(path.join(f.target, name), 'utf8'), name);
  assert.equal(fs.realpathSync(f.source), f.target); assert.equal(fs.realpathSync(path.join(f.root, 'LibreTV')), f.target);
  assert.ok(fs.lstatSync(f.source).isSymbolicLink());
  assert.equal(fs.readdirSync(path.join(f.target, 'Backups')).join(), 'existing');
  assert.ok(!fs.existsSync(path.join(f.root, PENDING))); assert.ok(!fs.readdirSync(f.base).some(n => n.startsWith('.YYTV-moving-')));
  assert.equal(f.resolve().directory, f.target);
}
test('directory choice schedules a full offline move; restart uses new location without a new backup', t => {
  const f = fixture(t); f.queue(); assert.ok(fs.statSync(f.source).isDirectory()); assert.deepEqual(fs.readdirSync(f.target), []);
  const result = f.resolve(); assert.equal(result.status, 'relocated'); assert.equal(result.returnPath, '/?catalog=anime'); check(f);
});
test('cross-volume move verifies every file, removes original and preserves existing data including cache', t => {
  const f = fixture(t); f.queue(); f.resolve({ rename() { throw Object.assign(new Error('cross volume'), { code: 'EXDEV' }); } }); check(f);
});
test('copy failure and corrupted data never delete the original or select an empty profile', t => {
  for (const corrupt of [false, true]) {
    const f = fixture(t); f.queue(); assert.throws(() => f.resolve({ rename() { throw Object.assign(new Error('cross'), { code: 'EXDEV' }); }, copy(a, b, opts) { if (!corrupt) throw new Error('disk full'); fs.cpSync(a, b, opts); fs.writeFileSync(path.join(b, f.files[0]), 'bad'); } }), /disk full|校验失败/);
    assert.ok(fs.lstatSync(f.source).isDirectory()); assert.ok(!fs.existsSync(path.join(f.root, POINTER))); assert.equal(fs.readFileSync(path.join(f.source, f.files[0]), 'utf8'), f.files[0]);
  }
});
test('overlapping, nonempty, forged or changed selections cannot overwrite files', t => {
  const f = fixture(t); assert.throws(() => f.manager.select(f.source), /互不包含/); assert.throws(() => f.manager.select(f.root), /互不包含/);
  const nested = path.join(f.source, 'nested'); fs.mkdirSync(nested); assert.throws(() => f.manager.select(nested), /互不包含/);
  assert.throws(() => f.manager.schedule('forged'), /重新选择/);
  const choice = f.manager.select(f.target); fs.writeFileSync(path.join(f.target, 'important'), 'preserved'); assert.throws(() => f.manager.schedule(choice.token), /空文件夹/); assert.equal(fs.readFileSync(path.join(f.target, 'important'), 'utf8'), 'preserved');
});
test('restart recovers an atomic rename interrupted before its journal was advanced', t => {
  const f = fixture(t); f.queue(); const j = path.join(f.root, PENDING), record = JSON.parse(fs.readFileSync(j)); record.phase = 'moving'; fs.writeFileSync(j, JSON.stringify(record)); fs.rmdirSync(f.target); fs.renameSync(f.source, f.target); f.resolve(); check(f);
});
test('restart finishes cross-volume cleanup after pointer cutover, and can move again', t => {
  const f = fixture(t); f.queue(); const j = path.join(f.root, PENDING), record = JSON.parse(fs.readFileSync(j)); record.phase = 'installed'; fs.writeFileSync(j, JSON.stringify(record)); fs.cpSync(f.source, f.target, { recursive: true }); fs.writeFileSync(path.join(f.root, POINTER), JSON.stringify({ schemaVersion: 1, directory: f.target })); f.resolve(); check(f);
  const second = path.join(f.base, 'second'); fs.mkdirSync(second); const manager = new ProfileLocation({ appData: f.root, directory: f.target }), choice = manager.select(second); manager.schedule(choice.token, '/'); f.resolve(); assert.ok(!fs.existsSync(f.target)); assert.equal(f.resolve().directory, second); assert.equal(fs.realpathSync(f.source), second); assert.equal(fs.readFileSync(path.join(second, f.files[0]), 'utf8'), f.files[0]);
});
test('crash after compatibility link replacement is safe to finish on next launch', t => {
  const f = fixture(t); f.queue(); const j = path.join(f.root, PENDING), record = JSON.parse(fs.readFileSync(j)); record.phase = 'installed'; fs.writeFileSync(j, JSON.stringify(record)); fs.rmdirSync(f.target); fs.renameSync(f.source, f.target); fs.symlinkSync(f.target, f.source); fs.writeFileSync(path.join(f.root, POINTER), JSON.stringify({ schemaVersion: 1, directory: f.target })); f.resolve(); check(f);
});
test('an unavailable custom disk stops startup rather than creating an empty directory', t => {
  const f = fixture(t); f.queue(); f.resolve(); fs.renameSync(f.target, f.target + '-offline'); assert.throws(() => f.resolve(), /不会创建空资料库/); assert.ok(!fs.existsSync(f.target));
});
test('another active App blocks all move operations', t => {
  const f = fixture(t); f.queue(); assert.throws(() => f.resolve({ assertIdle() { throw new Error('active app'); } }), /active app/); assert.ok(fs.lstatSync(f.source).isDirectory()); assert.deepEqual(fs.readdirSync(f.target), []);
});
test('failed uncommitted moves can be cancelled without touching target files or losing old data', t => {
  const { cancelPendingLocation } = require('../profile-location.cjs');
  const f = fixture(t); f.queue(); fs.writeFileSync(path.join(f.target, 'other-file'), 'keep'); assert.throws(() => f.resolve(), /空文件夹/);
  assert.equal(cancelPendingLocation(f.root), true); assert.equal(f.resolve().directory, f.source); assert.equal(fs.readFileSync(path.join(f.target, 'other-file'), 'utf8'), 'keep');
});
