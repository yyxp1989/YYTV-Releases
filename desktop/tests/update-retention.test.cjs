const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pruneUpdateHistory } = require('../update-retention.cjs');
const { Updater } = require('../updater.cjs');

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-retention-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const appPath = path.join(root, 'YYTV.app'), userData = path.join(root, 'profile'), jobs = path.join(userData, 'Updates/jobs');
  await fs.mkdir(appPath); await fs.mkdir(jobs, { recursive: true });
  const write = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, JSON.stringify(data)); };
  const upgrade = async (fromVersion, version, letter, patch = {}) => {
    const nonce = letter.repeat(48), job = { appPath, userData, fromVersion, version, nonce, parentPid: 123, ...patch };
    const work = path.join(jobs, nonce), backup = path.join(userData, `Backups/before-update-${fromVersion}-to-${version}-${nonce.slice(0, 8)}`), previous = path.join(root, `.YYTV-previous-${fromVersion}-${nonce.slice(0, 8)}.app`);
    await write(path.join(work, 'job.json'), job); await write(path.join(work, 'healthy.json'), { nonce, version });
    await write(path.join(backup, 'backup.json'), { fromVersion, version, items: ['IndexedDB'] });
    await write(path.join(backup, 'IndexedDB/fixture'), { position: 123 });
    await fs.mkdir(previous); await fs.writeFile(path.join(previous, 'version'), fromVersion);
    return { job, work, backup, previous };
  };
  const old = await upgrade('2.0.9', '2.0.10', 'a'), middle = await upgrade('2.0.10', '2.0.11', 'b'), latest = await upgrade('2.0.11', '2.0.12', 'c');
  const result = { status: 'updated', appPath, version: '2.0.12', fromVersion: '2.0.11', at: Date.now(), backup: latest.backup, previousApp: latest.previous };
  const pending = { nonce: latest.job.nonce, version: latest.job.version, fromVersion: latest.job.fromVersion, jobFile: path.join(latest.work, 'job.json') };
  await write(path.join(userData, 'Updates/result.json'), result); await write(path.join(userData, 'Updates/pending.json'), pending);
  const validateBundle = async (app, version) => assert.equal(await fs.readFile(path.join(app, 'version'), 'utf8'), version);
  const options = { appPath, userData, version: '2.0.12', result, validateBundle };
  return { root, appPath, userData, jobs, old, middle, latest, result, pending, upgrade, write, options, prune: patch => pruneUpdateHistory({ ...options, ...patch }) };
}
const exists = file => fs.access(file).then(() => true, () => false);

test('removes rollback Apps and snapshots through the successful update, leaving the current App and profile', async t => {
  const f = await fixture(t);
  await f.write(path.join(f.userData, 'IndexedDB/current'), { position: 555 });
  await f.write(path.join(f.userData, 'Sources/legacy-presets.json'), { saved: true });
  const manual = path.join(f.userData, 'Backups/manual-export'), migration = path.join(f.userData, 'Backups/before-directory-migration-example');
  await fs.mkdir(manual); await fs.mkdir(migration);
  const payload = path.join(f.latest.work, 'payload/YYTV.app');
  await f.write(path.join(payload, 'fixture'), {});
  const report = await f.prune();
  assert.equal(report.currentCleaned, true);
  assert.equal(report.removed.length, 9);
  for (const row of [f.old, f.middle, f.latest]) for (const p of [row.previous, row.backup]) assert.equal(await exists(p), false);
  for (const p of [f.old.work, f.middle.work, payload]) assert.equal(await exists(p), false);
  for (const p of [f.appPath, path.join(f.latest.work, 'healthy.json'), manual, migration]) assert.equal(await exists(p), true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.userData, 'IndexedDB/current'))), { position: 555 });
  assert.equal(await exists(path.join(f.userData, 'Sources/legacy-presets.json')), true);
  assert.equal((await f.prune()).removed.length, 0);
});
test('no cleanup after failed, rolled-back, wrong-version or unconfirmed updates', async t => {
  const f = await fixture(t);
  for (const patch of [{ status: 'rolled-back' }, { status: 'error' }, { version: '2.0.13' }, { pid: 321 }]) assert.equal((await f.prune({ result: { ...f.result, ...patch } })).removed.length, 0);
  await fs.rm(path.join(f.latest.work, 'healthy.json'));
  await assert.rejects(f.prune()); assert.equal(await exists(f.old.previous), true); assert.equal(await exists(f.old.backup), true);
});
test('removes the previous App even if the successful update needed no snapshot, plus old ZIPs', async t => {
  const f = await fixture(t);
  await fs.rm(f.latest.backup, { recursive: true });
  await fs.rm(f.middle.backup, { recursive: true });
  const middleZip = f.middle.backup + '.zip';
  await fs.writeFile(middleZip, 'signed snapshot fixture');
  await f.write(path.join(f.middle.work, 'snapshot.json'), { kind: 'zip', fromVersion: f.middle.job.fromVersion, version: f.middle.job.version, sha256: 'a'.repeat(64) });
  await f.write(path.join(f.latest.work, 'snapshot.json'), { kind: 'none', fromVersion: f.latest.job.fromVersion, version: f.latest.job.version });
  delete f.result.backup;
  await f.write(path.join(f.userData, 'Updates/result.json'), f.result);
  const report = await f.prune();
  assert.equal(report.currentCleaned, true);
  assert.equal(await exists(f.latest.previous), false);
  assert.equal(await exists(middleZip), false);
  assert.equal(await exists(f.middle.previous), false);
  assert.equal(await exists(f.old.backup), false);
});
test('cleans a successful rollback ZIP and the fallback swap path only if the receipt matches', async t => {
  const f = await fixture(t);
  await fs.rm(f.latest.backup, { recursive: true });
  const zip = f.latest.backup + '.zip', swapped = path.join(f.root, `.YYTV-update-${f.latest.job.nonce}.app`);
  const sha256 = 'a'.repeat(64);
  await fs.writeFile(zip, 'verified snapshot fixture');
  await fs.rename(f.latest.previous, swapped);
  await f.write(path.join(f.latest.work, 'snapshot.json'), { kind: 'zip', fromVersion: f.latest.job.fromVersion, version: f.latest.job.version, sha256 });
  Object.assign(f.result, { backup: zip, backupSHA256: 'b'.repeat(64), previousApp: swapped });
  await f.write(path.join(f.userData, 'Updates/result.json'), f.result);
  assert.equal((await f.prune()).currentCleaned, false);
  assert.equal(await exists(swapped), true);
  assert.equal(await exists(zip), true);
  f.result.backupSHA256 = sha256;
  await f.write(path.join(f.userData, 'Updates/result.json'), f.result);
  assert.equal((await f.prune()).currentCleaned, true);
  assert.equal(await exists(swapped), false);
  assert.equal(await exists(zip), false);
});
test('skips another profile, another installation and unfinished or newer jobs', async t => {
  const f = await fixture(t);
  const another = await f.upgrade('2.0.8', '2.0.9', 'd', { userData: path.join(f.root, 'other-profile') });
  const foreign = await f.upgrade('2.0.7', '2.0.8', 'e', { appPath: path.join(f.root, 'Other.app') });
  const active = await f.upgrade('2.0.12', '2.0.13', 'f');
  const unfinished = await f.upgrade('2.0.6', '2.0.7', '0'); await fs.rm(path.join(unfinished.work, 'healthy.json'));
  await f.prune();
  for (const row of [another, foreign, active, unfinished]) for (const p of [row.previous, row.backup, row.work]) assert.equal(await exists(p), true);
});
test('refuses symlink roots and candidate paths instead of following them to user files', async t => {
  const f = await fixture(t), outside = path.join(f.root, 'unrelated'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'keep'), 'keep');
  await fs.rm(f.old.backup, { recursive: true }); await fs.symlink(outside, f.old.backup);
  await fs.rm(f.middle.previous, { recursive: true }); await fs.symlink(outside, f.middle.previous);
  const report = await f.prune(); assert.equal(report.skipped.length, 2); assert.equal(await fs.readFile(path.join(outside, 'keep'), 'utf8'), 'keep');
  assert.equal(await exists(f.old.previous), true); assert.equal(await exists(f.middle.backup), true);
});
test('permission failures retain the matching backup/job and a later successful launch retries safely', async t => {
  const f = await fixture(t);
  await f.prune({ remove: async target => { if (target === f.old.previous) throw Error('permission denied'); await fs.rm(target, { recursive: true }); } });
  for (const p of [f.old.previous, f.old.backup, f.old.work]) assert.equal(await exists(p), true);
  assert.equal(await exists(f.middle.backup), false);
  assert.equal((await f.prune()).removed.length, 3); assert.equal(await exists(f.latest.backup), false);
});
test('stops if a different update begins while an old cleanup is in progress', async t => {
  const f = await fixture(t); let first = true;
  await f.prune({ remove: async target => { await fs.rm(target, { recursive: true }); if (first) { first = false; await f.write(path.join(f.userData, 'Updates/pending.json'), { ...f.pending, nonce: 'f'.repeat(48) }); } } });
  assert.equal(await exists(f.old.backup), true); assert.equal(await exists(f.middle.previous), true); assert.equal(await exists(f.latest.backup), true);
});
test('retries an App whose deletion stopped halfway, but never trusts a replacement directory at the same name', async t => {
  const f = await fixture(t);
  await f.prune({ remove: async target => {
    if (target === f.old.previous) { await fs.rm(path.join(target, 'version')); throw Error('partial deletion'); }
    await fs.rm(target, { recursive: true });
  } });
  assert.equal(await exists(f.old.backup), true); assert.equal(await exists(path.join(f.old.previous, 'version')), false);
  assert.equal((await f.prune()).removed.length, 3); assert.equal(await exists(f.old.work), false);
  // A different directory at the approved path must still pass normal bundle validation.
  const extra = await f.upgrade('2.0.8', '2.0.9', 'e');
  await f.prune({ remove: async target => { if (target === extra.previous) throw Error('locked'); await fs.rm(target, { recursive: true }); } });
  await fs.rename(extra.previous, extra.previous + '.moved'); await fs.mkdir(extra.previous); await fs.writeFile(path.join(extra.previous, 'version'), 'unrelated');
  await f.prune(); assert.equal(await exists(extra.backup), true); assert.equal(await exists(extra.previous), true);
});
test('updater waits for renderer/source readiness, coalesces cleanup and serializes a new installation behind it', async t => {
  const f = await fixture(t);
  let profileCleanups = 0;
  const options = { ...f.options, helperPath: '', validate: f.options.validateBundle, cleanupProfile: async () => {
    assert.equal(await exists(f.latest.previous), false);
    profileCleanups++;
  } };
  const updater = new Updater(options);
  await updater.initialize(); assert.equal(await exists(f.old.previous), true);
  updater.cleanupReady = false; await updater.readResult(); assert.equal(await exists(f.old.backup), true);
  updater.cleanupReady = true; await Promise.all([updater.readResult(), updater.readResult()]);
  assert.equal(await exists(f.old.previous), false);
  assert.equal(profileCleanups, 1);
  const record = JSON.parse(await fs.readFile(path.join(f.userData, 'Updates/retention.json')));
  assert.equal(record.completed, true);
  const nextLaunch = new Updater(options);
  await nextLaunch.initialize();
  nextLaunch.cleanupReady = true;
  await nextLaunch.readResult();
  assert.equal(profileCleanups, 1);
  let release, started = false; updater.retentionTask = new Promise(resolve => { release = resolve; });
  updater.available = {}; updater.performInstall = async () => { started = true; return {}; };
  const installing = updater.install(); await new Promise(resolve => setImmediate(resolve)); assert.equal(started, false); release(); await installing; assert.equal(started, true);
});

test('a partial deletion of the current snapshot retries on the next launch', async t => {
  const f = await fixture(t);
  const first = await f.prune({ remove: async file => {
    if (file === f.latest.backup) {
      await fs.unlink(path.join(file, 'backup.json'));
      throw Error('interrupted cleanup');
    }
    await fs.rm(file, { recursive: true });
  } });
  assert.equal(first.currentCleaned, false);
  assert.equal(await exists(f.latest.previous), false);
  assert.equal(await exists(f.latest.backup), true);
  assert.equal((await f.prune()).currentCleaned, true);
  assert.equal(await exists(f.latest.backup), false);
});
