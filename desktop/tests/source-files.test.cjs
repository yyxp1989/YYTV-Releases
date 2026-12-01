const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { sourceFiles, isSourceFile, assertNoDefaultSources } = require('../scripts/source-files.cjs');

test('public corresponding source excludes internal notes, designs, credentials and generated files', () => {
  for (const name of ['desktop/scripts/audit-book-sources.mjs', 'desktop/scripts/collect-book-sources.mjs', 'desktop/scripts/probe-book-sources.mjs', 'desktop/scripts/verify-book-source-export.cjs', 'desktop/scripts/export-auth-book-sources.mjs', 'desktop/scripts/book-auth-source-utils.cjs', 'desktop/scripts/book-source-audit-utils.cjs', 'desktop/tests/book-auth-source-audit.test.cjs', 'desktop/tests/book-source-audit.test.cjs', 'local-sources/YYTV-Legado3-无需登录-01.json', 'docs/internal/LIBRARY.md']) assert.equal(isSourceFile(name), false, name);
  for (const name of ['AGENTS.md', '.design/concepts/a.png', 'desktop/UPDATE-PLAN.zh-CN.md', 'desktop/RELEASE-RULES.zh-CN.md', 'desktop/releases/v2.0.1.md', 'desktop/source-audit.json', 'desktop/source-candidates.json', 'desktop/scripts/audit-sources.mjs', '.secrets/github-development.token', 'src/.env', 'desktop/AGENTS.md', 'desktop/.secrets/key', 'desktop/key.pem', '.github/workflows/docker-publish.yml', 'src/../../secret', 'dist/YYTV.zip']) assert.equal(isSourceFile(name), false, name);
  for (const name of ['LICENSE', 'package-lock.json', 'electron-builder.yml', '.env.example', 'src/app/page.tsx', 'public/icons/yytv-icon.png', 'desktop/scripts/build.mjs', 'desktop/scripts/source-files.cjs', 'desktop/update-helper.swift', 'desktop/update-trust.json']) assert.equal(isSourceFile(name), true, name);
});

test('publication guard rejects a reintroduced preset list but accepts an empty source module', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-source-defaults-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'desktop'));
  const file = path.join(root, 'desktop/default-sources.cjs');
  await fs.writeFile(file, 'module.exports = [{name:"Example",url:"https://example.com/api"}];');
  assert.throws(() => assertNoDefaultSources(root), /不得包含预设点播源/);
  await fs.writeFile(file, 'module.exports = [];');
  assert.doesNotThrow(() => assertNoDefaultSources(root));
});

test('downloaded source can be repackaged without Git and rejects leaked credentials and links', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-source-policy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const required = ['LICENSE', 'package.json', 'package-lock.json', 'electron-builder.yml', 'desktop/main.cjs', 'desktop/update-helper.swift', 'desktop/update-trust.json', 'src/app/page.tsx'];
  for (const file of required) { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), 'fixture'); }
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'private instructions');
  assert.deepEqual(await sourceFiles(root), [...required].sort());
  await fs.writeFile(path.join(root, 'src/leak.ts'), 'gh' + 'o_' + 'a'.repeat(36));
  await assert.rejects(sourceFiles(root), /疑似凭据/);
  await fs.rm(path.join(root, 'src/leak.ts'));
  await fs.symlink(path.join(root, 'LICENSE'), path.join(root, 'src/link.ts'));
  await assert.rejects(sourceFiles(root), /符号链接/);
});

test('source archives omit removed tracked files before staging and still require build inputs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-source-deleted-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = [
    'LICENSE', 'package.json', 'package-lock.json', 'electron-builder.yml', 'desktop/main.cjs',
    'desktop/update-helper.swift', 'desktop/update-trust.json', 'src/app/page.tsx', 'desktop/obsolete.cjs',
  ];
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), 'fixture');
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  await fs.unlink(path.join(root, 'desktop/obsolete.cjs'));
  assert.deepEqual(await sourceFiles(root), files.filter(file => file !== 'desktop/obsolete.cjs').sort());
  await fs.unlink(path.join(root, 'desktop/main.cjs'));
  await assert.rejects(sourceFiles(root), /对应源码缺少必要文件：desktop\/main/);
});
