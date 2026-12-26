const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const tar = require('tar');
const { parseReleaseOptions, readUpdateHistory, readReleaseVersion, hashFile, verifySourceArchive, prepareUpdateManifest } = require('../scripts/release-assets.cjs');
const { verifyManifest, MAX_UPDATE_NOTES_LENGTH } = require('../update-manifest.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-release-assets-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const dir of ['src', 'desktop', 'dist']) await fs.mkdir(path.join(root, dir));
  return root;
}

async function writeArchive(root, entries) {
  const blocks = [];
  for (const entry of entries) {
    const bytes = Buffer.from(entry.content ?? '');
    const header = new tar.Header({ path: entry.path, mode: 0o644, size: bytes.length, type: entry.type === 'Unsupported' ? 'File' : entry.type ?? 'File', linkpath: entry.linkpath });
    header.encode();
    if (entry.type === 'Unsupported') {
      header.block[156] = 'Z'.charCodeAt(0);
      header.block.fill(32, 148, 156);
      const checksum = header.block.reduce((sum, byte) => sum + byte, 0);
      header.block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    }
    blocks.push(header.block, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const archive = path.join(root, 'source.tar.gz');
  await fs.writeFile(archive, zlib.gzipSync(Buffer.concat(blocks)));
  return archive;
}

test('release accepts existing commands without an implicit build mode and rejects malformed options', () => {
  assert.deepEqual(parseReleaseOptions(['--notes', 'notes.md']), { notes: 'notes.md' });
  assert.equal(parseReleaseOptions(['--notes', 'notes.md', '--source-url', 'https://example.com/source/v2.0.21'])['source-url'], 'https://example.com/source/v2.0.21');
  for (const url of ['http://example.com/source', 'https://user:token@example.com/source', '/source']) {
    assert.throws(() => parseReleaseOptions(['--notes', 'notes.md', '--source-url', url]), /HTTPS 源码地址/);
  }
  assert.equal(parseReleaseOptions(['--notes', 'notes.md', '--dmg']).dmg, true);
  assert.throws(() => parseReleaseOptions(['--notes', 'notes.md', '--dmg', '--zip-only']));
  assert.deepEqual(parseReleaseOptions(['--notes', 'notes.md', '--version', '2.0.21', '--prepared', '--prepare-only']), { notes: 'notes.md', version: '2.0.21', prepared: true, 'prepare-only': true });
  for (const args of [[], ['--notes'], ['--notes', '--draft'], ['--notes', 'a', '--version'], ['--notes', 'a', '--build'], ['--notes', 'a', '--update-note']]) assert.throws(() => parseReleaseOptions(args));
  const notes = ['观看历史新增分类', '短剧详情可手动标记已看完'];
  assert.deepEqual(parseReleaseOptions(['--notes', 'a', ...notes.flatMap(note => ['--update-note', note]), '--update-note', ` ${notes[0]} `]),
    { notes: 'a', updateNotes: notes });
  for (const note of ['HGhub 更新', '红果短剧', '查看 https://example.com', 'UI优化', '更新提醒\n观看历史', ' 看'.repeat(81)]) {
    assert.throws(() => parseReleaseOptions(['--notes', 'a', '--update-note', note]), /更新日志|具体变化/);
  }
});

test('release history keeps all distinct versions and preserves the full log', async t => {
  const root = await fixture(t);
  const dir = path.join(root, 'docs/internal');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'UPDATE-CHANGELOG.md');
  const entries = ['v3.5.0 · 旧记录', 'v3.6.7 · 更早的版本', 'v3.6.8 · 旧版', 'v3.6.9 · 调整下载',
    'v3.6.10 · 优化播放', 'v3.7.0', 'v3.7.1 · 改进分享', 'v3.7.1 · 改进分享', 'v3.7.1 · 新增头像'];
  const complete = '# YYTV 应用更新日志\n\n' + entries.join('\n') + '\n';
  await fs.writeFile(file, complete);
  await assert.rejects(readUpdateHistory(root, '3.7.2'), /末尾追加 v3.7.2/);
  assert.deepEqual(await readUpdateHistory(root, '3.7.1'), [
    entries[6], entries[8], entries[5], entries[4], entries[3], entries[2], entries[1], entries[0],
  ]);
  assert.equal(await fs.readFile(file, 'utf8'), complete);
});

test('oversized history drops a whole prior version and never truncates the current release', async t => {
  const root = await fixture(t);
  const dir = path.join(root, 'docs/internal');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'UPDATE-CHANGELOG.md');
  const earlier = Array.from({ length: 300 }, (_, index) => `v3.4.2 · 历史变更 ${index} ${'观看'.repeat(28)}`);
  const latest = 'v3.4.3 · 加快短剧预缓存切集';
  assert(earlier.join('\n').length > MAX_UPDATE_NOTES_LENGTH);
  await fs.writeFile(file, [...earlier, latest].join('\n'));
  assert.deepEqual(await readUpdateHistory(root, '3.4.3'), [latest]);
  await fs.writeFile(file, earlier.join('\n'));
  await assert.rejects(readUpdateHistory(root, '3.4.2'), /本次更新日志超过/);
});

test('publication requires all four version fields to match and never rewrites source versions', async t => {
  const root = await fixture(t);
  const versions = { 'package.json': { version: '2.0.21' }, 'package-lock.json': { version: '2.0.21', packages: { '': { version: '2.0.21' } } }, 'desktop/package.json': { version: '2.0.21' } };
  for (const [file, data] of Object.entries(versions)) await fs.writeFile(path.join(root, file), JSON.stringify(data));
  assert.equal(await readReleaseVersion(root), '2.0.21');
  await assert.rejects(readReleaseVersion(root, '2.0.22'), /构建验收前统一/);
  for (const [file, data] of Object.entries(versions)) assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, file))), data);
  for (const [file, property] of [['desktop/package.json', 'version'], ['package-lock.json', 'version'], ['package-lock.json', 'root']]) {
    const data = structuredClone(versions[file]);
    if (property === 'root') data.packages[''].version = '2.0.20'; else data.version = '2.0.20';
    await fs.writeFile(path.join(root, file), JSON.stringify(data));
    await assert.rejects(readReleaseVersion(root), /发行版本不一致/);
    await fs.writeFile(path.join(root, file), JSON.stringify(versions[file]));
  }
});

test('one traversal validates a real source tarball, including empty files, UTF-8 and literal wildcard names', async t => {
  const root = await fixture(t);
  const files = ['src/空文件.ts', 'src/literal[1]*.ts', 'LICENSE'];
  for (const file of files) await fs.writeFile(path.join(root, file), file === files[0] ? '' : `source ${file}`);
  const archive = path.join(root, 'source.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', archive, '--', ...files], { cwd: root, env: { ...process.env, COPYFILE_DISABLE: '1' } });
  assert.equal(await verifySourceArchive(root, archive, files), 3);
  await fs.writeFile(path.join(root, 'LICENSE'), 'SOURCE LICENSE');
  await assert.rejects(verifySourceArchive(root, archive, files), /不是当前版本/);
});

test('archive verification rejects extra, missing, duplicate, traversal and private entries without extraction', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'src/a.ts'), 'abc');
  const valid = { path: 'src/a.ts', content: 'abc' };
  for (const entries of [[], [valid, valid], [valid, { path: '../outside', content: 'x' }], [valid, { path: '.secrets/key.token', content: 'x' }], [valid, { path: 'src/extra.ts', content: 'x' }]]) {
    const archive = await writeArchive(root, entries);
    await assert.rejects(verifySourceArchive(root, archive, ['src/a.ts']));
  }
  assert.deepEqual((await fs.readdir(root)).sort(), ['desktop', 'dist', 'source.tar.gz', 'src']);
});

test('archive verification rejects links, directories, devices and unknown entry types', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'src/a.ts'), 'abc');
  for (const type of ['SymbolicLink', 'Link', 'Directory', 'CharacterDevice', 'FIFO', 'Unsupported']) {
    const entry = { path: 'src/a.ts', type };
    if (['SymbolicLink', 'Link'].includes(type)) entry.linkpath = '../../outside';
    const archive = await writeArchive(root, [entry]);
    await assert.rejects(verifySourceArchive(root, archive, ['src/a.ts']));
  }
  const archive = await writeArchive(root, [{ path: 'src/a.ts', content: 'abc' }, { path: 'src/extra.ts', type: 'Unsupported' }]);
  await assert.rejects(verifySourceArchive(root, archive, ['src/a.ts']), /不支持/);
});

test('corrupt and truncated compressed source archives fail closed', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'src/a.ts'), 'abc');
  const archive = await writeArchive(root, [{ path: 'src/a.ts', content: 'abc' }]);
  const valid = await fs.readFile(archive);
  for (const bytes of [Buffer.from('invalid gzip'), valid.subarray(0, valid.length - 12)]) {
    await fs.writeFile(archive, bytes);
    await assert.rejects(verifySourceArchive(root, archive, ['src/a.ts']));
  }
});

test('streamed hashes report exact sizes and reject symbolic artifact files', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'dist/app.zip'), bytes = crypto.randomBytes(1024 * 1024);
  await fs.writeFile(file, bytes);
  assert.deepEqual(await hashFile(file), { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  await fs.symlink(file, path.join(root, 'dist/link.zip'));
  await assert.rejects(hashFile(path.join(root, 'dist/link.zip')), /普通文件/);
});

test('prepare then publish reuses identical signed bytes; changed ZIPs invalidate the manifest', async t => {
  const root = await fixture(t);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const trust = { keyId: 'test-only', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
  const zip = { size: 4096, sha256: 'a'.repeat(64) }, version = '2.0.21';
  const file = path.join(root, 'dist/yytv-update.json');
  assert.deepEqual(await prepareUpdateManifest(root, version, zip, privateKey, trust), { reused: false });
  const original = await fs.readFile(file);
  assert.deepEqual(await prepareUpdateManifest(root, version, zip, privateKey, trust), { reused: true });
  assert.deepEqual(await fs.readFile(file), original);
  const changed = { ...zip, sha256: 'b'.repeat(64) };
  assert.deepEqual(await prepareUpdateManifest(root, version, changed, privateKey, trust), { reused: false });
  let envelope = JSON.parse(await fs.readFile(file));
  assert.equal(verifyManifest(envelope, trust, version, '2.0.20').sha256, changed.sha256);
  envelope.signature = 'A'.repeat(86) + '=='; await fs.writeFile(file, JSON.stringify(envelope));
  assert.deepEqual(await prepareUpdateManifest(root, version, changed, privateKey, trust), { reused: false });
  envelope = JSON.parse(await fs.readFile(file));
  const previousData = verifyManifest(envelope, trust, version, '2.0.20');
  assert.equal(previousData.notes, 'v2.0.21');
  const notes = ['短剧详情可标记已看完', '观看历史新增分类', '短剧详情可标记已看完'];
  assert.deepEqual(await prepareUpdateManifest(root, version, changed, privateKey, trust, notes), { reused: false });
  const withNotes = await fs.readFile(file);
  assert.deepEqual(verifyManifest(JSON.parse(withNotes), trust, version, '2.0.20'), {
    ...previousData, notes: '短剧详情可标记已看完\n观看历史新增分类',
  });
  assert.deepEqual(await prepareUpdateManifest(root, version, changed, privateKey, trust, notes), { reused: true });
  assert.deepEqual(await fs.readFile(file), withNotes);
  await assert.rejects(prepareUpdateManifest(root, version, changed, privateKey, trust, ['HGhub 更新']), /省略内部模块名称/);
  assert.deepEqual(await fs.readFile(file), withNotes);
});

test('actual CLI prepares then publishes existing assets with a simulated GitHub, without tests or builds', async t => {
  const root = await fixture(t), version = '2.0.21';
  await fs.mkdir(path.join(root, 'desktop/scripts'));
  await fs.mkdir(path.join(root, '.secrets'));
  await fs.mkdir(path.join(root, 'bin'));
  await fs.symlink(path.resolve(__dirname, '../../node_modules'), path.join(root, 'node_modules'));
  for (const file of ['scripts/release.mjs', 'scripts/release-assets.cjs', 'scripts/source-files.cjs', 'update-manifest.cjs']) {
    await fs.copyFile(path.join(__dirname, '..', file), path.join(root, 'desktop', file));
  }
  await fs.writeFile(path.join(root, 'desktop/updater.cjs'), 'exports.validateBundle = async () => {};');
  const scripts = Object.fromEntries(['typecheck', 'lint', 'test', 'desktop:test', 'desktop:dist'].map(name => [name, 'node -e "process.exit(88)"']));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version, scripts }));
  await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
  await fs.writeFile(path.join(root, 'desktop/package.json'), JSON.stringify({ version }));
  for (const file of ['LICENSE', 'electron-builder.yml', 'desktop/main.cjs', 'desktop/update-helper.swift', 'src/app/page.tsx']) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), 'fixture');
  }
  await fs.writeFile(path.join(root, 'desktop/default-sources.cjs'), 'module.exports = [];');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const trust = { keyId: 'test-only', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
  await fs.writeFile(path.join(root, 'desktop/update-trust.json'), JSON.stringify(trust));
  await fs.writeFile(path.join(root, '.secrets/update-signing-private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  await fs.writeFile(path.join(root, 'notes.md'), 'private test notes');
  await fs.writeFile(path.join(root, `dist/YYTV-${version}-apple-silicon.dmg`), crypto.randomBytes(4096));
  const bundle = path.join(root, 'dist/mac-arm64/YYTV.app');
  const appFiles = ['Contents/Info.plist', 'Contents/MacOS/YYTV', 'Contents/_CodeSignature/CodeResources', 'Contents/Resources/app.asar'];
  for (const file of appFiles) {
    await fs.mkdir(path.dirname(path.join(bundle, file)), { recursive: true });
    await fs.writeFile(path.join(bundle, file), file);
  }
  const zip = path.join(root, `dist/YYTV-${version}-apple-silicon.zip`);
  execFileSync('/usr/bin/zip', ['-qr', zip, 'YYTV.app'], { cwd: path.dirname(bundle) });
  const hongguoResources = path.join(bundle, 'Contents/Resources/hongguo');
  await fs.mkdir(hongguoResources, { recursive: true });
  await fs.writeFile(path.join(hongguoResources, 'module.json'), '{"version":"7.6.0"}');
  const gh = `#!/usr/bin/env node
const fs = require('node:fs'), crypto = require('node:crypto');
const args = process.argv.slice(2), file = 'github-state.json';
let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (args[0] === 'api') {
  if (args.includes('POST')) {
    state = { id: 29, ...JSON.parse(fs.readFileSync(0, 'utf8')), assets: [], uploads: [] };
    save();
    console.log(JSON.stringify(state));
  } else if (args.includes('--slurp')) console.log(JSON.stringify([[], ...(state ? [[state]] : [])]));
  else if (args[1].endsWith('/releases/29')) console.log(JSON.stringify(state));
  else console.log(JSON.stringify({ full_name: 'yyxp1989/YYTV-Releases', private: false }));
} else if (args[0] === 'release' && args[1] === 'upload' && state) {
  const location = args[5], name = require('node:path').basename(location), data = fs.readFileSync(location);
  if (process.env.YYTV_FIXTURE_FAIL_UPLOAD && name.endsWith('-source.md')) {
    console.error('simulated HTTP 408');
    process.exit(88);
  }
  state.uploads.push(name);
  state.assets.push({ name, size: data.length, state: 'uploaded', digest: 'sha256:' + crypto.createHash('sha256').update(data).digest('hex') });
  save();
} else if (args[0] === 'release' && args[1] === 'edit' && args.includes('--draft=false') && state) {
  state.draft = false; save();
} else process.exit(89);
`;
  await fs.writeFile(path.join(root, 'bin/gh'), gh, { mode: 0o700 });
  await fs.mkdir(path.join(root, 'docs/internal'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs/internal/UPDATE-CHANGELOG.md'),
    '# YYTV 应用更新日志\n\nv2.0.20 · 观看历史新增分类\nv2.0.21 · 恢复播放时优先重连当前片源\n');
  const args = ['desktop/scripts/release.mjs', '--version', version, '--notes', 'notes.md'];
  const options = { cwd: root, env: { ...process.env, PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}` } };
  const sourceGuide = `YYTV-${version}-source.md`;
  assert.throws(() => execFileSync(process.execPath, [...args, '--prepare-only'], { ...options, stdio: 'pipe' }), /请提供 --source-url/);
  const obsoleteUrl = `https://github.com/yyxp1989/YYTV-Releases/releases/download/v${version}/YYTV-${version}-source.tar.gz`;
  assert.throws(() => execFileSync(process.execPath, [...args, '--source-url', obsoleteUrl, '--prepare-only'],
    { ...options, stdio: 'pipe' }), /独立托管/);
  const sourceUrl = `https://example.com/yytv/source/v${version}`;
  args.push('--source-url', sourceUrl);
  const codeResources = path.join(bundle, appFiles[2]);
  await fs.writeFile(codeResources, 'different build');
  assert.throws(() => execFileSync(process.execPath, [...args, '--prepare-only'], { ...options, stdio: 'pipe' }), /ZIP 与已验收 App 不一致/);
  await fs.writeFile(codeResources, appFiles[2]);
  execFileSync(process.execPath, [...args, '--prepare-only'], options);
  const manifest = await fs.readFile(path.join(root, 'dist/yytv-update.json'));
  await assert.rejects(fs.access(path.join(root, 'github-state.json')), { code: 'ENOENT' });
  await fs.writeFile(path.join(root, 'dist', `YYTV-${version}-source.tar.gz`), 'stale archive');
  await fs.writeFile(path.join(root, 'dist', `YYTV-${version}-hongguo-source.tar`), 'stale component archive');
  assert.throws(() => execFileSync(process.execPath, args, {
    ...options, env: { ...options.env, YYTV_FIXTURE_FAIL_UPLOAD: '1' }, stdio: 'pipe',
  }), /simulated HTTP 408/);
  const interrupted = JSON.parse(await fs.readFile(path.join(root, 'github-state.json')));
  assert.equal(interrupted.draft, true);
  assert.deepEqual(interrupted.uploads, [path.basename(zip)]);
  execFileSync(process.execPath, args, options);
  assert.deepEqual(await fs.readFile(path.join(root, 'dist/yytv-update.json')), manifest);
  assert.equal(verifyManifest(JSON.parse(manifest), trust, version, '2.0.20').notes, 'v2.0.21 · 恢复播放时优先重连当前片源\nv2.0.20 · 观看历史新增分类');
  const remote = JSON.parse(await fs.readFile(path.join(root, 'github-state.json')));
  assert.equal(remote.draft, false);
  assert.deepEqual(remote.assets.map(asset => asset.name), [
    `YYTV-${version}-apple-silicon.zip`, sourceGuide, 'yytv-update.json', 'SHA256SUMS.txt',
  ]);
  assert.deepEqual(remote.uploads, remote.assets.map(asset => asset.name));
  assert.ok((await fs.readFile(path.join(root, 'dist', sourceGuide), 'utf8')).includes(`<${sourceUrl}>`));
  const stage = path.join(root, '.desktop/releases', version);
  assert.equal(await fs.readFile(path.join(stage, 'release-notes.md'), 'utf8'), `v${version}\n`);
  assert.equal(await fs.readFile(path.join(stage, 'private-release-notes.md'), 'utf8'), 'private test notes\n');
});
