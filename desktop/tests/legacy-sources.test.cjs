const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { recoverLegacySources, parseLegacySources } = require('../legacy-sources.cjs');
const fixture = [{ name: '影视', url: 'https://film.example/api', preferred: false }, { name: '动漫', url: 'https://anime.example/api', scope: 'anime', preferred: true }];

test('reads only a static data array, preserves indices and never executes old JavaScript', () => {
  const text = `// old data\nmodule.exports = ${JSON.stringify([fixture[0], { name: 'bad', url: 'file:///private/file' }, fixture[1]])};\n`;
  assert.deepEqual(parseLegacySources(text).map(s => s.key), ['env_0', 'env_2']);
  assert.equal(parseLegacySources(text)[1].scope, 'anime');
  assert.deepEqual(parseLegacySources('module.exports = (() => { throw Error("must not execute"); })();'), []);
  assert.throws(() => parseLegacySources('x'.repeat(512 * 1024 + 1)), /过大/);
});
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-legacy-sources-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const context = { appPath: path.join(root, 'YYTV.app'), userData: path.join(root, 'profile'), currentVersion: '2.0.11' };
  await fs.mkdir(context.appPath); await fs.mkdir(context.userData);
  const bundle = async (name, sources = fixture, id = 'org.librespark.libretv.desktop', version = '2.0.9') => {
    const app = path.join(root, name), contents = path.join(app, 'Contents');
    await fs.mkdir(path.join(contents, 'Resources/app.asar'), { recursive: true });
    await fs.writeFile(path.join(contents, 'Info.plist'), JSON.stringify({ CFBundleIdentifier: id, CFBundleShortVersionString: version }));
    await fs.writeFile(path.join(contents, 'Resources/app.asar/default-sources.cjs'), `module.exports = ${JSON.stringify(sources)};`);
    return app;
  };
  return { root, context, bundle };
}
test('fresh installs never discover or copy another installation’s presets', async () => {
  assert.deepEqual(await recoverLegacySources({ appPath: '/does-not-exist/YYTV.app' }, []), { sources: [] });
  await assert.rejects(recoverLegacySources({}, ['../private']), /请求无效/);
});
test('recovers a retained local app and can retry from the user-owned snapshot after the old bundle is gone', async t => {
  const { context, bundle } = await setup(t);
  const old = await bundle('.YYTV-previous-2.0.9-01234567.app');
  const first = await recoverLegacySources(context, ['env_0', 'env_1']);
  assert.equal(first.sources.length, 2); assert.equal(first.sources[1].preferred, true);
  await fs.rm(old, { recursive: true });
  assert.deepEqual(await recoverLegacySources(context, ['env_1']), { sources: [first.sources[1]] });
});
test('reads the actual in-progress upgrade’s previous app before other retained versions', async t => {
  const { context, bundle } = await setup(t), nonce = 'a'.repeat(48);
  await bundle('.YYTV-previous-2.0.8-01234567.app', [{ name: 'older', url: 'https://older.example/api' }], undefined, '2.0.8');
  await bundle(`.YYTV-update-${nonce}.app`);
  const result = await recoverLegacySources({ ...context, job: { nonce } }, ['env_0']);
  assert.equal(result.sources[0].url, fixture[0].url);
});
test('rejects other app identities and symlink escapes and safely reports missing data', async t => {
  const { root, context, bundle } = await setup(t);
  await bundle('.YYTV-previous-2.0.9-01234567.app', fixture, 'another.app');
  const outside = await bundle('unrelated.app');
  await fs.symlink(outside, path.join(root, '.YYTV-previous-2.0.8-01234567.app'));
  assert.deepEqual(await recoverLegacySources(context, ['env_0']), { sources: [] });
  await fs.mkdir(path.join(context.userData, 'Updates'));
  await fs.writeFile(path.join(context.userData, 'Updates/result.json'), JSON.stringify({ appPath: context.appPath, previousApp: path.join(os.tmpdir(), '.YYTV-previous-2.0.9-12345678.app') }));
  assert.deepEqual(await recoverLegacySources(context, ['env_0']), { sources: [] });
});
