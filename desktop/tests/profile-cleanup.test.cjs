const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ProfileCleanup } = require('../profile-cleanup.cjs');

test('manual profile cleanup handles known debris only after the explicitly requested restart', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-profile-cleanup-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile'), app = path.join(root, 'Apps/YYTV.app');
  const idFile = path.join(app, 'Contents/Resources/server-build-id');
  const write = async (file, value = 'fixture') => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, value);
    return file;
  };
  await write(idFile, 'current');
  await write(path.join(root, 'Apps/.YYTV-previous-3.3.9-abcd1234.app/Contents/Resources/server-build-id'), 'rollback');
  for (const id of ['current', 'rollback', 'old']) {
    await write(path.join(profile, 'Runtime', id, '.ready'));
    await write(path.join(profile, 'Runtime', id, 'node_modules/next/package.json'));
  }
  const outside = await write(path.join(root, 'outside/protected'));
  await fs.symlink(path.dirname(outside), path.join(profile, 'Runtime/linked'));
  const diagnostic = await write(path.join(profile, 'Local Storage/leveldb/LOG 28'));
  const obsolete = path.join(profile, 'SingletonLock 10');
  await fs.symlink(outside, obsolete);
  const cached = await write(path.join(profile, 'GPUCache/data'));
  const legacy = await write(path.join(profile, 'Backups/before-update-3.3.9-to-3.3.10-a1b2c3d4/backup.json'));
  const preserved = await Promise.all([
    'Runtime/current/.ready', 'Runtime/rollback/.ready', 'Runtime/unknown/note.txt',
    'Local Storage/leveldb/000018.log', 'Local Storage/leveldb/LOG',
    'Session Storage/000019.ldb', 'Cookies', 'IndexedDB/books/data', 'Sync/state',
    'Backups/before-update-3.3.9-to-3.3.10-example/backup.json', 'Backups/before-update-3.3.9-to-3.3.10-a1b2c3d4.zip',
    'Backups/before-directory-migration-a1b2c3d4/backup.json', 'Updates/pending.json',
    'Cache/Cache_Data/entry', 'Service Worker/CacheStorage/video',
  ].map(name => write(path.join(profile, name))));
  const cleanup = new ProfileCleanup(profile, app, idFile);
  assert.deepEqual((await cleanup.scan()).map(({ id, count }) => [id, count]), [['runtime', 1], ['browser', 1], ['duplicates', 2], ['legacyBackups', 1]]);
  await assert.rejects(cleanup.schedule(['../Backups'], '/'));
  const nonce = await cleanup.schedule(['runtime', 'duplicates'], '/library');
  assert.equal(cleanup.consume(), null);
  assert.equal(cleanup.consume('a-different-launch'), null);
  await fs.access(diagnostic);
  const result = cleanup.consume(nonce);
  assert.equal(result.count, 3);
  assert.equal(result.returnPath, '/library');
  assert.equal(result.skipped, 0);
  assert.ok(result.bytes > 0);
  assert.deepEqual(cleanup.status(), result);
  assert.equal(cleanup.consume(nonce), null);
  await assert.rejects(fs.lstat(path.join(profile, 'Runtime/old')), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(diagnostic), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(obsolete), { code: 'ENOENT' });
  for (const name of [...preserved, outside, cached, legacy]) assert.equal(await fs.readFile(name, 'utf8'), 'fixture');

  const browserNonce = await cleanup.schedule(['browser'], '/');
  await write(idFile, 'new-build');
  const newBuild = new ProfileCleanup(profile, app, idFile);
  assert.match(newBuild.consume(browserNonce).error, /版本已变化/);
  await fs.access(cached);
  assert.equal((await fs.lstat(path.join(profile, 'Runtime/linked'))).isSymbolicLink(), true);
  const finalNonce = await newBuild.schedule(['browser'], '/');
  assert.equal(newBuild.consume(finalNonce).count, 1);
  await assert.rejects(fs.lstat(cached), { code: 'ENOENT' });
  const legacyNonce = await newBuild.schedule(['legacyBackups'], '/');
  assert.equal(newBuild.consume(legacyNonce).count, 1);
  await assert.rejects(fs.lstat(legacy), { code: 'ENOENT' });
  for (const name of preserved) assert.equal(await fs.readFile(name, 'utf8'), 'fixture');
});
