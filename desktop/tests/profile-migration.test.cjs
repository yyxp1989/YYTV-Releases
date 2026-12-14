const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { migrateProfile } = require('../profile-migration.cjs');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'yytv-profile-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'LibreTV'), target = path.join(root, 'YYTV');
  const put = (name, value = name) => { const file = path.join(legacy, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  return { root, legacy, target, put, migrate: options => migrateProfile(root, { assertIdle() {}, ...options }) };
}
test('fresh users get their own YYTV directory without a legacy directory', t => {
  const f = fixture(t), result = f.migrate();
  assert.equal(result.directory, f.target); assert.equal(result.status, 'fresh'); assert.ok(!fs.existsSync(f.legacy));
});
test('all profile bytes are verified, original preserved, and old paths continue working', t => {
  const f = fixture(t);
  const names = ['Local Storage/leveldb/000001.ldb', 'IndexedDB/https_libretv.localhost_0.indexeddb.leveldb/000002.ldb', 'Sync/state.json', 'Server/lan.json', 'Metadata/metadata.json', 'Service Worker/CacheStorage/video/entry', 'Updates/pending.json', 'Backups/older/record'];
  names.forEach(name => f.put(name));
  fs.symlinkSync('relative-target', path.join(f.legacy, 'relative-link'));
  fs.symlinkSync('nonexistent-socket', path.join(f.legacy, 'SingletonSocket'));
  const result = f.migrate();
  assert.equal(result.status, 'migrated'); assert.equal(fs.realpathSync(f.legacy), f.target);
  assert.ok(fs.lstatSync(f.legacy).isSymbolicLink());
  for (const name of names) {
    assert.equal(fs.readFileSync(path.join(f.target, name), 'utf8'), name);
    assert.equal(fs.readFileSync(path.join(result.backup, name), 'utf8'), name);
    assert.equal(fs.readFileSync(path.join(f.legacy, name), 'utf8'), name);
  }
  assert.equal(fs.readlinkSync(path.join(f.target, 'relative-link')), 'relative-target');
  assert.ok(!fs.existsSync(path.join(f.target, 'SingletonSocket')));
  fs.writeFileSync(path.join(f.legacy, 'Sync/state.json'), 'new progress');
  assert.equal(fs.readFileSync(path.join(f.target, 'Sync/state.json'), 'utf8'), 'new progress');
  assert.equal(fs.readFileSync(path.join(result.backup, 'Sync/state.json'), 'utf8'), 'Sync/state.json');
  assert.equal(f.migrate().status, 'existing');
});
test('copy failure never touches the old profile or creates an empty YYTV profile', t => {
  const f = fixture(t); f.put('Sync/state.json', 'original');
  assert.throws(() => f.migrate({ copy() { throw new Error('disk full'); } }), /disk full/);
  assert.equal(fs.readFileSync(path.join(f.legacy, 'Sync/state.json'), 'utf8'), 'original');
  assert.ok(!fs.existsSync(f.target)); assert.ok(!fs.existsSync(path.join(f.root, '.yytv-profile-migration.json')));
});
test('copy corruption is detected before the original directory is moved', t => {
  const f = fixture(t); f.put('Sync/state.json', 'original');
  assert.throws(() => f.migrate({ copy(a, b, options) { fs.cpSync(a, b, options); fs.writeFileSync(path.join(b, 'Sync/state.json'), 'corrupt!'); } }), /校验失败/);
  assert.equal(fs.readFileSync(path.join(f.legacy, 'Sync/state.json'), 'utf8'), 'original'); assert.ok(!fs.existsSync(f.target));
});
test('conflicting populated directories and external links are never merged or overwritten', t => {
  const f = fixture(t); f.put('Sync/state.json', 'old'); fs.mkdirSync(f.target); fs.writeFileSync(path.join(f.target, 'new'), 'new');
  assert.throws(() => f.migrate(), /两个独立/); assert.equal(fs.readFileSync(path.join(f.target, 'new'), 'utf8'), 'new');
  fs.rmSync(f.target, { recursive: true }); fs.symlinkSync(f.legacy, f.target, 'dir'); assert.throws(() => f.migrate(), /不是普通目录/);
});
test('an active old App stops migration before any copy or rename', t => {
  const f = fixture(t); f.put('IndexedDB/data', 'data');
  assert.throws(() => f.migrate({ assertIdle() { throw new Error('old app active'); } }), /old app active/);
  assert.ok(fs.statSync(f.legacy).isDirectory()); assert.ok(!fs.existsSync(f.target));
});
test('restart recovers a crash after commit but before moving the old directory', t => {
  const f = fixture(t); f.put('Sync/state.json', 'old'); fs.cpSync(f.legacy, f.target, { recursive: true });
  const id = 'a'.repeat(24); fs.writeFileSync(path.join(f.root, '.yytv-profile-migration.json'), JSON.stringify({ schemaVersion: 1, id, phase: 'verified' }));
  const result = f.migrate(); assert.equal(result.status, 'migrated'); assert.equal(fs.realpathSync(f.legacy), f.target); assert.ok(fs.existsSync(path.join(result.backup, 'Sync/state.json')));
});
test('restart finishes the alias when interrupted after the original was backed up', t => {
  const f = fixture(t); f.put('Sync/state.json', 'old'); fs.cpSync(f.legacy, f.target, { recursive: true });
  const id = 'b'.repeat(24), backup = path.join(f.target, `Backups/before-directory-migration-${id}/LibreTV`);
  fs.mkdirSync(path.dirname(backup), { recursive: true }); fs.renameSync(f.legacy, backup);
  fs.writeFileSync(path.join(f.root, '.yytv-profile-migration.json'), JSON.stringify({ schemaVersion: 1, id, phase: 'committed' }));
  assert.equal(f.migrate().status, 'migrated'); assert.equal(fs.realpathSync(f.legacy), f.target);
});
test('old updater job paths, health acknowledgement and rollback writes resolve to the migrated profile', t => {
  const f = fixture(t), nonce = 'c'.repeat(48), job = path.join(f.legacy, 'Updates/jobs', nonce, 'job.json');
  f.put(`Updates/jobs/${nonce}/job.json`, JSON.stringify({ userData: f.legacy })); f.put('Updates/pending.json', JSON.stringify({ jobFile: job })); f.put('Sync/state.json', 'pre-upgrade');
  const result = f.migrate(), pending = JSON.parse(fs.readFileSync(path.join(f.target, 'Updates/pending.json')));
  assert.equal(fs.realpathSync(pending.jobFile), path.join(f.target, 'Updates/jobs', nonce, 'job.json'));
  fs.writeFileSync(path.join(path.dirname(job), 'healthy.json'), 'healthy');
  assert.equal(fs.readFileSync(path.join(f.target, 'Updates/jobs', nonce, 'healthy.json'), 'utf8'), 'healthy');
  fs.copyFileSync(path.join(result.backup, 'Sync/state.json'), path.join(f.legacy, 'Sync/state.json'));
  assert.equal(fs.readFileSync(path.join(f.target, 'Sync/state.json'), 'utf8'), 'pre-upgrade');
});
