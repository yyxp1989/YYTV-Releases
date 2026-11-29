import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sourcePolicy from './source-files.cjs';
import releaseAssets from './release-assets.cjs';
import updater from '../updater.cjs';
import hghubAgent from '../hghub/agent.cjs';
import hghubBuild from '../hghub/build.cjs';
import hongguoAdapter from '../hongguo/adapter.cjs';
import lvguoBuild from '../hongguo/build-lvguo.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(root);
const builder = path.join(root, 'node_modules/.bin/electron-builder');
const directoryOnly = process.argv.includes('--dir');
const withDmg = process.argv.includes('--dmg');
const fromApp = process.argv.includes('--from-app');
const prepared = process.argv.includes('--prepared');
const withSource = process.argv.includes('--source');
const targets = withDmg ? ['zip', 'dmg'] : ['zip'];
if (withDmg && process.argv.includes('--zip-only')) throw new Error('--dmg 与 --zip-only 不能同时使用');
if (fromApp && (directoryOnly || prepared)) throw new Error('--from-app 仅用于生成发行附件');
const version = await releaseAssets.readReleaseVersion(root);

async function writeSourceArchive() {
  const archive = path.join(root, 'dist', `YYTV-${version}-source.tar.gz`);
  const files = await sourcePolicy.writeSourceArchive(root, archive);
  await releaseAssets.verifySourceArchive(root, archive, files);
}

if (fromApp) {
  sourcePolicy.assertNoDefaultSources(root);
  const app = path.join(root, 'dist/mac-arm64/YYTV.app');
  await updater.validateBundle(app, version);
  const missing = [];
  for (const target of targets) {
    try { await fs.access(path.join(root, 'dist', `YYTV-${version}-apple-silicon.${target}`)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; missing.push(target); }
  }
  if (missing.length) execFileSync(builder, ['--config', 'electron-builder.yml', '--mac', ...missing, '--arm64', '--prepackaged', app], { stdio: 'inherit' });
  if (withSource) await writeSourceArchive();
  console.log('Prepared missing release artifacts from the existing App.');
  process.exit(0);
}
if (prepared) sourcePolicy.assertNoDefaultSources(root);
else execFileSync(process.execPath, ['desktop/scripts/build.mjs'], { stdio: 'inherit' });
const hghubDirectory = '.desktop/hghub';
const hghubMetadata = await fs.readFile(path.join(hghubDirectory, 'module.json'), 'utf8').then(JSON.parse).catch(() => null);
if (hghubMetadata?.dockPolicy !== hghubAgent.DOCK_POLICY || hghubMetadata.revision !== hghubBuild.PIN) {
  const staged = await fs.mkdtemp('.desktop/hghub-package-');
  try {
    const candidate = path.join(staged, 'module');
    execFileSync(process.execPath, ['desktop/hghub/build.cjs', candidate], { stdio: 'inherit' });
    await fs.rm(hghubDirectory, { recursive: true, force: true });
    await fs.rename(candidate, hghubDirectory);
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}
execFileSync(process.execPath, ['desktop/scripts/build-update-helper.mjs'], { stdio: 'inherit' });
await lvguoBuild.buildLvguo();
const { upstream: hongguoUpstream } = await import('../hongguo/build.cjs').then(module => module.default);
const hongguoModule = await fs.readFile('.desktop/hongguo/module.json', 'utf8').then(JSON.parse).catch(() => null);
if (hongguoModule?.revision !== hongguoUpstream.revision || hongguoModule.adapterRevision !== hongguoAdapter.ADAPTER_REVISION) {
  const staged = await fs.mkdtemp('.desktop/hongguo-package-');
  try {
    const candidate = path.join(staged, 'module');
    const upstreamZip = path.join('.desktop/hongguo-input', `v${hongguoUpstream.version.replace(/\.0$/, '')}`, 'upstream-arm64.zip');
    const cached = await fs.access(upstreamZip).then(() => [upstreamZip], error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    execFileSync(process.execPath, ['desktop/hongguo/build.cjs', candidate, ...cached], { stdio: 'inherit' });
    await fs.rm('.desktop/hongguo', { recursive: true, force: true });
    await fs.rename(candidate, '.desktop/hongguo');
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}
const args = ['--config', 'electron-builder.yml', '--mac', ...targets, '--arm64'];
if (directoryOnly) args.push('--dir');
let identities = '';
try { identities = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }); } catch { /* No keychain available. */ }
if (!process.env.CSC_LINK && !process.env.CSC_NAME && !identities.includes('Developer ID Application:')) {
  args.push('--config.mac.identity=-');
  console.log('No Developer ID certificate available: building an ad-hoc signed local version.');
}
execFileSync(builder, args, { stdio: 'inherit' });
if (!directoryOnly) {
  if (withSource) await writeSourceArchive();
  await fs.copyFile('desktop/README.zh-CN.md', 'dist/使用说明.md');
  await fs.copyFile('desktop/SOURCES.md', 'dist/点播源清单.md');
  console.log(`Release artifacts are in ${path.join(root, 'dist')}`);
}
