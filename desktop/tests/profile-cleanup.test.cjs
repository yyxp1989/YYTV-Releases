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
  assert.deepEqual((await cleanup.scan()).map(({ id, count }) => [id, count]), [['runtime', 1], ['browser', 1], ['duplicates', 2], ['legacyBackups', 1], ['legacyHghub', 0]]);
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

test('opt-in cleanup removes only retired embedded module data from the profile and macOS Library', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-retired-module-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'iCloud/YYTV'), library = path.join(root, 'Library');
  const appData = path.join(library, 'Application Support'), app = path.join(root, 'YYTV.app');
  const idFile = path.join(app, 'Contents/Resources/server-build-id');
  const embedded = 'com.hghubx.yytv-embedded';
  const write = async file => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'fixture');
  };
  await write(idFile);
  const oldData = ['HGhubHost', 'HGhubModules'].map(name => path.join(profile, name))
    .concat([path.join(appData, 'YYTV HGhub/Modules'), path.join(appData, embedded),
      path.join(library, 'Caches', embedded), path.join(library, 'WebKit', embedded)]);
  for (const dir of oldData) await write(path.join(dir, 'old-data'));
  const retained = [path.join(profile, 'Cookies'), path.join(profile, 'Hongguo/keep'),
    path.join(profile, 'Backups/keep.zip'), path.join(appData, 'YYTV HGhub/keep'),
    path.join(appData, 'com.hghubx/keep'), path.join(library, 'WebKit/hghubx/keep')];
  for (const file of retained) await write(file);
  await fs.symlink(retained.at(-1), path.join(oldData[0], 'nested-link'));
  const cleanup = new ProfileCleanup(profile, app, idFile, { appData, library });
  const group = (await cleanup.scan()).find(entry => entry.id === 'legacyHghub');
  assert.equal(group.count, 6);
  assert.ok(group.bytes > 0);
  const other = await cleanup.schedule(['runtime'], '/');
  assert.equal(cleanup.consume(other).count, 0);
  for (const dir of oldData) await fs.access(dir);
  const nonce = await cleanup.schedule(['legacyHghub'], '/');
  for (const dir of oldData) await fs.access(dir);
  assert.equal(cleanup.consume(nonce).count, 6);
  assert.equal((await cleanup.scan()).find(entry => entry.id === 'legacyHghub').count, 0);
  for (const dir of oldData) await assert.rejects(fs.access(dir), { code: 'ENOENT' });
  for (const file of retained) assert.equal(await fs.readFile(file, 'utf8'), 'fixture');
});

test('retired-module scan skips symlinked locations and a directory containing the active profile', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-retired-paths-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const library = path.join(root, 'Library'), appData = path.join(library, 'Application Support');
  const embedded = 'com.hghubx.yytv-embedded';
  const profile = path.join(appData, embedded, 'personal-profile'), app = path.join(root, 'YYTV.app');
  const idFile = path.join(app, 'Contents/Resources/server-build-id');
  const standalone = path.join(library, 'WebKit/hghubx'), cache = path.join(library, 'Caches');
  await Promise.all([profile, path.dirname(idFile), standalone, cache].map(dir => fs.mkdir(dir, { recursive: true })));
  await fs.writeFile(idFile, 'current');
  await fs.symlink(standalone, path.join(cache, embedded));
  await fs.symlink(standalone, path.join(profile, 'HGhubHost'));
  await fs.writeFile(path.join(standalone, 'keep'), 'fixture');
  const cleanup = new ProfileCleanup(profile, app, idFile, { appData, library });
  assert.equal((await cleanup.scan()).find(entry => entry.id === 'legacyHghub').count, 0);
  const nonce = await cleanup.schedule(['legacyHghub'], '/');
  assert.equal(cleanup.consume(nonce).count, 0);
  await fs.access(profile);
  assert.equal(await fs.readFile(path.join(standalone, 'keep'), 'utf8'), 'fixture');
  assert.ok((await fs.lstat(path.join(cache, embedded))).isSymbolicLink());
});

test('post-update profile cleanup removes inactive remnants in place', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-post-update-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile'), app = path.join(root, 'YYTV.app');
  const idFile = path.join(app, 'Contents/Resources/server-build-id');
  const write = async (file, value = 'fixture') => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, value);
  };
  await write(idFile, 'current');
  const removed = ['Runtime/old/.ready', 'Runtime/old/node_modules/next/package.json',
    'HGhubHost/remnant', 'Local Storage/leveldb/LOG 28'];
  const active = ['Runtime/current/.ready', 'Runtime/current/node_modules/next/package.json',
    'GPUCache/data', 'Cache/Cache_Data/current', 'VideoCache/keep', 'IndexedDB/keep',
    'Local Storage/leveldb/000022.log', 'Backups/manual/keep', 'Downloads/keep'];
  await Promise.all([...removed, ...active].map(name => write(path.join(profile, name))));
  const cleanup = new ProfileCleanup(profile, app, idFile);
  assert.deepEqual(await cleanup.removeUpdateResiduals(), { removed: 3, skipped: 0 });
  for (const name of removed) await assert.rejects(fs.access(path.join(profile, name)), { code: 'ENOENT' });
  for (const name of active) assert.equal(await fs.readFile(path.join(profile, name), 'utf8'), 'fixture');
  assert.equal(cleanup.status(), null);
  assert.deepEqual(await cleanup.removeUpdateResiduals(), { removed: 0, skipped: 0 });
});
