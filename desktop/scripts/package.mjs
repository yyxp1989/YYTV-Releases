import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sourcePolicy from './source-files.cjs';
import releaseAssets from './release-assets.cjs';
import updater from '../updater.cjs';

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
await fs.access('.desktop/YYTV Cover Matcher');
await fs.access('.desktop/YYTV CBZ Writer');
await fs.access('.desktop/YYTV XMLTV Parser');
await fs.access('.desktop/YYTV Media Tools');
await fs.access('.desktop/yytv-mcp');
await fs.access('.desktop/YYTV Sync Store');
await fs.access('.desktop/YYTV VOD Service');
await fs.access('.desktop/YYTV Video Remux');
execFileSync(process.execPath, ['desktop/scripts/build-update-helper.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['desktop/scripts/build-javdb-login.mjs'], { stdio: 'inherit' });
if (prepared) await import('./build-short-runtime.mjs');
const args = ['--config', 'electron-builder.yml', '--mac', ...(directoryOnly ? ['dir'] : targets), '--arm64'];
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
