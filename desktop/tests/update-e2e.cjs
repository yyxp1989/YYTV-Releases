// Runs the packaged updater against a temporary installation and profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const assert = require('node:assert/strict');
const { APP_ID, compareVersions, releaseUrl } = require('../update-manifest.cjs');
const { hashFile } = require('../updater.cjs');

const root = path.resolve(__dirname, '../..');
const { values: options } = parseArgs({ options: {
  base: { type: 'string' }, target: { type: 'string' }, failure: { type: 'boolean' },
  github: { type: 'boolean' }, output: { type: 'string' }, 'profile-parent': { type: 'string' },
} });
const mode = options.failure ? 'rollback' : options.github ? 'github' : 'local';
const out = path.resolve(options.output || path.join(root, '.desktop/verification/app-update'));
const targetZip = path.resolve(options.target || path.join(root, `dist/YYTV-${require('../package.json').version}-apple-silicon.zip`));
const readJSON = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const plist = app => path.join(app, 'Contents/Info.plist');
const plistValue = (key, file, input) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file], {
  input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
}).trim();
const revision = (file, input) => {
  try {
    const value = plistValue('YYTVProfileRevision', file, input);
    return /^[1-9][0-9]{0,8}$/.test(value) ? value : null;
  } catch { return null; }
};
const report = { mode, checks: [], errors: [] };
const pass = name => { report.checks.push(name); console.log('PASS', name); };
let app, page, installation, profile, temp;

function ownedProcesses() {
  const executable = path.join(installation, 'Contents/MacOS/YYTV');
  return execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').flatMap(line => {
    const parts = line.trim().match(/^(\d+)\s+(.*)$/);
    return parts && (parts[2] === executable || parts[2].startsWith(executable + ' ')) ? [Number(parts[1])] : [];
  });
}

async function stopOwned() {
  for (const pid of ownedProcesses()) {
    try { process.kill(pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  await expect.poll(() => ownedProcesses().length, { timeout: 25000 }).toBe(0);
}

async function launch() {
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[key];
  app = await _electron.launch({ executablePath: path.join(installation, 'Contents/MacOS/YYTV'), env, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.waitForURL('https://libretv.localhost/**');
  await page.waitForFunction(async () => (await fetch('/api/status').then(response => response.json())).verified);
}

async function viewingFixture(entries, seed = false) {
  return page.evaluate(({ entries, seed }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('libretv');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(Object.keys(entries), seed ? 'readwrite' : 'readonly');
      const stored = {};
      for (const [name, entry] of Object.entries(entries)) {
        const store = tx.objectStore(name);
        if (seed) store.put(entry);
        const read = store.get(entry.key || entry.id);
        read.onsuccess = () => { stored[name] = read.result; };
      }
      tx.oncomplete = () => { db.close(); resolve(stored); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), { entries, seed });
}

async function buildFailureZip(baseRevision) {
  const work = path.join(temp, 'failed-startup');
  await fs.mkdir(work);
  execFileSync('/usr/bin/ditto', ['-x', '-k', targetZip, work]);
  const appPath = path.join(work, 'YYTV.app');
  const differentRevision = baseRevision === '1' ? '2' : '1';
  execFileSync('/usr/bin/plutil', ['-replace', 'YYTVProfileRevision', '-string', differentRevision, plist(appPath)]);
  const swift = path.join(work, 'broken.swift');
  await fs.writeFile(swift, `
import Foundation
if let root = ProcessInfo.processInfo.environment["LIBRETV_DESKTOP_DATA_DIR"] {
    let profile = URL(fileURLWithPath: root)
    try Data("changed".utf8).write(to: profile.appendingPathComponent("Server/lan.json"))
    try Data().write(to: profile.appendingPathComponent("Updates/failure-fixture-ran"))
}
exit(73)
`);
  execFileSync('/usr/bin/swiftc', ['-target', 'arm64-apple-macos13.0', swift, '-o', path.join(appPath, 'Contents/MacOS/YYTV')]);
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', appPath], { stdio: 'ignore' });
  const zip = path.join(temp, 'failed-startup.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', appPath, zip]);
  return zip;
}

async function useLocalRelease(zip, version) {
  const size = (await fs.stat(zip)).size;
  const trust = require('../update-trust.json');
  const filename = `YYTV-${version}-apple-silicon.zip`;
  const payload = Buffer.from(JSON.stringify({
    version, appId: APP_ID, platform: 'darwin', arch: 'arm64', protocol: 1, minOS: '13.0',
    filename, url: releaseUrl(version, filename), sha256: await hashFile(zip), size,
    notes: '本机更新验收', publishedAt: new Date().toISOString(),
  }));
  const signature = crypto.sign(null, payload, await fs.readFile(path.join(root, '.secrets/update-signing-private.pem')));
  const envelope = { schemaVersion: 1, keyId: trust.keyId, payload: payload.toString('base64'), signature: signature.toString('base64') };
  await app.evaluate(async ({ app }, { envelope, zip, version, size }) => {
    const require = process.mainModule.require.bind(process.mainModule);
    const updater = require(app.getAppPath() + '/main.cjs').getUpdater();
    await updater.stop();
    await updater.checking;
    updater.fetchImpl = async url => {
      if (url.startsWith('https://api.github.com/')) return Response.json({
        tag_name: 'v' + version, draft: false, prerelease: false, assets: [{ name: 'yytv-update.json', state: 'uploaded' }],
      });
      if (url.endsWith('/yytv-update.json')) return Response.json(envelope);
      const { Readable } = require('node:stream');
      return new Response(Readable.toWeb(require('node:fs').createReadStream(zip)), { headers: { 'content-length': String(size) } });
    };
  }, { envelope, zip, version, size });
}

(async () => {
  assert.ok(options.base, 'Use --base <old YYTV.app or ZIP> [--target <new ZIP>] [--failure | --github]');
  assert.ok(!(options.github && options.failure), 'A failure fixture can only be tested with a local release');
  const base = path.resolve(options.base);
  await fs.access(base);
  await fs.access(targetZip);
  const targetPlist = execFileSync('/usr/bin/unzip', ['-p', targetZip, 'YYTV.app/Contents/Info.plist']);
  const version = plistValue('CFBundleShortVersionString', '-', targetPlist);
  const targetRevision = revision('-', targetPlist);
  await fs.mkdir(out, { recursive: true });
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-upgrade-e2e-')));
  try {
    profile = options['profile-parent']
      ? await fs.realpath(await fs.mkdtemp(path.join(path.resolve(options['profile-parent']), '.yytv-upgrade-profile-')))
      : path.join(temp, 'profile');
    installation = path.join(temp, 'Install/YYTV.app');
    await fs.mkdir(path.dirname(installation), { recursive: true });
    if (base.endsWith('.zip')) execFileSync('/usr/bin/ditto', ['-x', '-k', base, path.dirname(installation)]);
    else execFileSync('/usr/bin/ditto', [base, installation]);
    const baseVersion = plistValue('CFBundleShortVersionString', plist(installation));
    assert.ok(compareVersions(version, baseVersion) > 0, `Target ${version} must be newer than base ${baseVersion}`);
    const baseRevision = revision(plist(installation));
    const expectsSnapshot = options.failure || !baseRevision || baseRevision !== targetRevision;
    Object.assign(report, { baseVersion, version, baseRevision, targetRevision, expectsSnapshot });

    const zip = options.failure ? await buildFailureZip(baseRevision) : targetZip;
    await launch();
    if (!options.github) await useLocalRelease(zip, version);
    const updatedAt = Date.now();
    const records = {
      progress: { key: 'upgrade-fixture_1_0', position: 12, duration: 42, updatedAt },
      history: { id: 'upgrade-fixture_1', sourceKey: 'upgrade-fixture', vodId: '1', title: 'Upgrade fixture',
        kind: 'tv', episodeIndex: 0, totalEpisodes: 1, playbackPosition: 12, duration: 42, timestamp: updatedAt },
      follows: { id: 'upgrade-fixture', title: 'Upgrade fixture', kind: 'tv', titleKey: 'upgradefixture',
        addedAt: updatedAt, checkedAt: updatedAt, availability: { state: 'episodes', episodeCount: 1, previewLabels: [] }, newUpdate: false },
    };
    assert.deepEqual(await viewingFixture(records, true), records);
    await page.evaluate(() => localStorage.setItem('upgrade-test-config', 'kept'));
    await page.evaluate(() => window.libreTVDesktop.serverSave({ port: 18181, autoStart: false, password: 'upgrade-test-password' }));
    const lanFile = path.join(profile, 'Server/lan.json');
    const lan = await fs.readFile(lanFile);
    const oldLog = path.join(profile, 'Local Storage/leveldb/LOG 28');
    await fs.writeFile(oldLog, 'obsolete fixture');
    pass('Seeded configuration and IndexedDB in an isolated installation');

    const state = await page.evaluate(() => window.libreTVDesktop.updateCheck());
    assert.equal(state.phase, 'available', state.message);
    assert.equal(state.version, version);
    await page.getByRole('button', { name: '查看更新', exact: true }).click();
    await page.getByRole('dialog', { name: 'YYTV 应用更新', exact: true })
      .getByRole('button', { name: '开始更新并自动安装', exact: true }).click();
    const updates = path.join(profile, 'Updates');
    const resultFile = path.join(updates, 'result.json');
    await expect.poll(() => readJSON(resultFile).catch(() => null), { timeout: 240000, intervals: [500, 1000] }).not.toBeNull();
    const result = await readJSON(resultFile);
    assert.equal(result.status, options.failure ? 'rolled-back' : 'updated', result.message);
    assert.equal(result.version, version);
    assert.equal(result.fromVersion, baseVersion);
    await expect.poll(() => ownedProcesses().length, { timeout: 25000 }).toBe(1);
    assert.equal(plistValue('CFBundleShortVersionString', plist(installation)), options.failure ? baseVersion : version);
    assert.deepEqual(await fs.readFile(lanFile), lan);

    const pending = await readJSON(path.join(updates, 'pending.json'));
    const job = path.dirname(pending.jobFile);
    const snapshot = await readJSON(path.join(job, 'snapshot.json'));
    assert.equal(snapshot.kind, expectsSnapshot ? 'zip' : 'none');
    if (expectsSnapshot) {
      assert.equal(path.dirname(result.backup), path.join(profile, 'Backups'));
      assert.equal(path.extname(result.backup), '.zip');
      assert.equal(snapshot.sha256, result.backupSHA256);
    } else {
      assert.equal(result.backup, undefined);
    }
    if (options.failure) {
      assert.equal(await hashFile(result.backup), result.backupSHA256);
      const backup = JSON.parse(execFileSync('/usr/bin/unzip', ['-p', result.backup, 'profile/backup.json'], { encoding: 'utf8' }));
      assert.ok(backup.items.includes('IndexedDB'));
      await fs.access(path.join(updates, 'failure-fixture-ran'));
      pass('Failed startup rolls back the App and restores the changed data from a verified ZIP');
    } else {
      const health = await readJSON(path.join(job, 'healthy.json'));
      assert.equal(health.version, version);
      assert.equal(health.pid, result.pid);
      await expect.poll(async () => (await readJSON(path.join(updates, 'retention.json')).catch(() => null))?.completed, { timeout: 45000 }).toBe(true);
      await assert.rejects(fs.lstat(result.previousApp), { code: 'ENOENT' });
      if (result.backup) await assert.rejects(fs.lstat(result.backup), { code: 'ENOENT' });
      await assert.rejects(fs.lstat(oldLog), { code: 'ENOENT' });
      assert.deepEqual(ownedProcesses(), [result.pid]);
      pass('Successful update removes the rollback files while the updated App stays open');
    }

    await stopOwned();
    await launch();
    assert.equal(await page.evaluate(() => localStorage.getItem('upgrade-test-config')), 'kept');
    assert.deepEqual(await viewingFixture(records), records);
    assert.deepEqual(report.errors, []);
    pass('After a fresh launch, configuration, follows, history and progress remain readable');
    report.success = true;
  } catch (error) {
    report.failure = error.stack;
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(out, mode + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app?.close().catch(() => {});
    if (installation) await stopOwned();
    await fs.writeFile(path.join(out, mode + '-report.json'), JSON.stringify(report, null, 2));
    if (profile && options['profile-parent']) await fs.rm(profile, { recursive: true, force: true });
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
