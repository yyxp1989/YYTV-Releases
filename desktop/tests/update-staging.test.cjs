const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { prepareUpdateBundle, validateBundle } = require('../updater.cjs');
const { APP_ID, inspectZip } = require('../update-manifest.cjs');
const run = promisify(execFile);

test('local update staging preserves strict verification and macOS trust metadata', { skip: process.platform !== 'darwin' || process.arch !== 'arm64' }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-update-staging-test-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const incoming = path.join(root, 'source/YYTV.app'), installed = path.join(root, 'Install/YYTV.app');
  await fs.mkdir(path.join(incoming, 'Contents/MacOS'), { recursive: true });
  await fs.mkdir(installed, { recursive: true });
  await fs.writeFile(path.join(installed, 'keep'), 'old application');
  await fs.writeFile(path.join(root, 'main.c'), 'int main(void) { return 0; }\n');
  await run('/usr/bin/clang', ['-arch', 'arm64', '-mmacosx-version-min=13.0', path.join(root, 'main.c'), '-o', path.join(incoming, 'Contents/MacOS/YYTV')]);
  await fs.writeFile(path.join(incoming, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${APP_ID}</string><key>CFBundleExecutable</key><string>YYTV</string><key>CFBundleVersion</key><string>2.0.25</string><key>CFBundleShortVersionString</key><string>2.0.25</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
  const asar = await import('@electron/asar');
  const seed = path.join(root, 'asar-seed');
  await fs.mkdir(seed); await fs.writeFile(path.join(seed, 'index.js'), 'module.exports = "update-staging-fixture";\n');
  await fs.mkdir(path.join(incoming, 'Contents/Resources'));
  await asar.createPackage(seed, path.join(incoming, 'Contents/Resources/app.asar'));
  await run('/usr/bin/codesign', ['--force', '--sign', '-', incoming]);
  const cloudJob = path.join(root, 'Mobile Documents/com~apple~CloudDocs/YYTV/Updates/jobs/test');
  await fs.mkdir(cloudJob, { recursive: true });
  const zip = path.join(cloudJob, 'update.zip');
  await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', incoming, zip]);
  await inspectZip(zip);

  await t.test('extracts outside the job/profile, verifies both copies, retains quarantine, then removes the temporary payload', async () => {
    const quarantine = '0081;66000000;YYTV-Test;';
    await run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantine, installed]);
    const prepared = path.join(root, 'Install/.YYTV-update-good.app'), checked = [];
    await prepareUpdateBundle({ zip, prepared, appPath: installed, version: '2.0.25', validate: async (app, version) => {
      checked.push(app); await validateBundle(app, version);
      if (checked.length === 1) {
        assert.equal(path.dirname(path.dirname(app)), await fs.realpath(os.tmpdir()));
        assert.equal((await fs.stat(path.dirname(app))).mode & 0o777, 0o700);
        assert.equal(app.startsWith(root + path.sep), false);
      }
    } });
    assert.equal(checked.length, 2); assert.equal(checked[1], prepared);
    assert.equal((await run('/usr/bin/xattr', ['-p', 'com.apple.quarantine', prepared])).stdout.trim(), quarantine);
    await assert.rejects(fs.access(path.dirname(checked[0])), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(cloudJob, 'payload')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(installed, 'keep'), 'utf8'), 'old application');
  });

  await t.test('cancellation after the first verification cleans local staging without changing the installed app', async () => {
    const prepared = path.join(root, 'Install/.YYTV-update-cancelled.app'), controller = new AbortController();
    let staged;
    await assert.rejects(prepareUpdateBundle({ zip, prepared, appPath: installed, version: '2.0.25', signal: controller.signal, validate: async (app, version) => {
      staged = app; await validateBundle(app, version); controller.abort();
    } }), { name: 'AbortError' });
    await assert.rejects(fs.access(path.dirname(staged)), { code: 'ENOENT' });
    await assert.rejects(fs.access(prepared), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(installed, 'keep'), 'utf8'), 'old application');
  });

  await t.test('FinderInfo is still rejected instead of stripping attributes or bypassing signature checks', async () => {
    const prepared = path.join(root, 'Install/.YYTV-update-invalid.app'); let staged;
    await assert.rejects(prepareUpdateBundle({ zip, prepared, appPath: installed, version: '2.0.25', validate: async (app, version) => {
      staged = app;
      await run('/usr/bin/xattr', ['-wx', 'com.apple.FinderInfo', '0000000000000000000004000000000000000000000000000000000000000000', app]);
      await validateBundle(app, version);
    } }), /codesign/);
    await assert.rejects(fs.access(path.dirname(staged)), { code: 'ENOENT' });
    await assert.rejects(fs.access(prepared), { code: 'ENOENT' });
  });
});
