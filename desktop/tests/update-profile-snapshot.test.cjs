const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('native update snapshots preserve database files and prepare restores before touching live data', {
  skip: process.platform !== 'darwin' || process.arch !== 'arm64',
}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-update-snapshot-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runner = path.join(root, 'snapshot');
  const main = path.join(root, 'main.swift');
  await fs.writeFile(main, `
import Foundation
let args = CommandLine.arguments
let profile = URL(fileURLWithPath: args[2]), backup = URL(fileURLWithPath: args[3])
do {
    if args[1] == "create" {
        print(try UpdateProfileSnapshot.create(from: profile, at: backup).joined(separator: "|"))
    } else {
        try UpdateProfileSnapshot.restore(from: backup, to: profile, present: Array(args.dropFirst(5)), work: URL(fileURLWithPath: args[4]))
    }
} catch {
    fputs("\\(error)\\n", stderr)
    exit(1)
}
`);
  execFileSync('/usr/bin/swiftc', [main, path.resolve(__dirname, '../update-profile-snapshot.swift'), '-o', runner]);
  const profile = path.join(root, 'profile');
  const localDB = 'Local Storage/leveldb';
  const indexedDB = 'IndexedDB/https_libretv.localhost_0.indexeddb.leveldb';
  const entries = {
    [`${localDB}/CURRENT`]: 'MANIFEST-000001\n',
    [`${localDB}/MANIFEST-000001`]: 'manifest',
    [`${localDB}/000007.log`]: 'database write-ahead log',
    [`${indexedDB}/000004.ldb`]: 'indexeddb data',
    'Metadata/LOG 28': 'an unrelated file with the same name',
  };
  for (const [name, content] of Object.entries(entries)) {
    const file = path.join(profile, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  const diagnostics = [`${localDB}/LOG 28`, `${localDB}/LOG 2.old`, `${indexedDB}/LOG.old`];
  // A FIFO makes an accidental attempt to back up any diagnostic log observable.
  for (const name of diagnostics) execFileSync('/usr/bin/mkfifo', [path.join(profile, name)]);
  const backup = path.join(root, 'backup');
  const run = (...args) => execFileSync(runner, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
  const present = run('create', profile, backup).trim().split('|');
  assert.deepEqual(present, ['Local Storage', 'IndexedDB', 'Metadata']);
  for (const name of diagnostics) {
    await assert.rejects(fs.lstat(path.join(backup, name)), { code: 'ENOENT' });
    assert.equal((await fs.lstat(path.join(profile, name))).isFIFO(), true);
  }
  for (const [name, content] of Object.entries(entries)) assert.equal(await fs.readFile(path.join(backup, name), 'utf8'), content);

  const unreadable = path.join(profile, indexedDB, '000010.log');
  execFileSync('/usr/bin/mkfifo', [unreadable]);
  assert.throws(() => run('create', profile, path.join(root, 'incomplete-backup')), { status: 1 });
  await fs.unlink(unreadable);

  const activeWAL = path.join(profile, localDB, '000007.log');
  await fs.writeFile(activeWAL, 'new application changed the file');
  await fs.mkdir(path.join(profile, 'Sync'));
  await fs.writeFile(path.join(profile, 'Sync/state.json'), 'created by the new application');
  await fs.rename(path.join(backup, 'IndexedDB'), path.join(root, 'offline-indexeddb'));
  assert.throws(() => run('restore', profile, backup, path.join(root, 'failed-restore'), ...present), { status: 1 });
  assert.equal(await fs.readFile(activeWAL, 'utf8'), 'new application changed the file');
  assert.equal(await fs.readFile(path.join(profile, 'Sync/state.json'), 'utf8'), 'created by the new application');

  await fs.rename(path.join(root, 'offline-indexeddb'), path.join(backup, 'IndexedDB'));
  run('restore', profile, backup, path.join(root, 'restore'), ...present);
  for (const [name, content] of Object.entries(entries)) assert.equal(await fs.readFile(path.join(profile, name), 'utf8'), content);
  await assert.rejects(fs.stat(path.join(profile, 'Sync')), { code: 'ENOENT' });

  const sync = path.join(profile, 'Sync');
  await fs.mkdir(sync);
  await fs.writeFile(path.join(sync, 'state.json'), 'legacy sync state');
  const syncBackup = path.join(root, 'sync-backup');
  const presentBeforeMigration = run('create', profile, syncBackup).trim().split('|');
  assert.ok(presentBeforeMigration.includes('Sync'));
  await fs.writeFile(path.join(sync, 'state.sqlite'), 'new native database');
  await fs.writeFile(path.join(sync, 'state.sqlite.ready'), '');
  run('restore', profile, syncBackup, path.join(root, 'sync-restore'), ...presentBeforeMigration);
  assert.deepEqual(await fs.readdir(sync), ['state.json']);
  assert.equal(await fs.readFile(path.join(sync, 'state.json'), 'utf8'), 'legacy sync state');
});
