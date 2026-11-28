import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sourcePolicy from './source-files.cjs';
import serverPruning from './prune-server.cjs';
import releaseAssets from './release-assets.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(root);
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('请在 Apple Silicon Mac 上构建此版本');
await releaseAssets.readReleaseVersion(root);
sourcePolicy.assertNoDefaultSources(root);
execFileSync(process.execPath, ['desktop/scripts/prepare-book-ocr.mjs'], { stdio: 'inherit' });
execFileSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {
  stdio: 'inherit', env: { ...process.env, DESKTOP_BUILD: '1', NEXT_TELEMETRY_DISABLED: '1' },
});
const staging = path.join(root, '.desktop');
await fs.mkdir(staging, { recursive: true });
await fs.rm(path.join(staging, 'server'), { recursive: true, force: true });
await fs.cp('.next/standalone', path.join(staging, 'server'), { recursive: true });
// Next may trace the development OCR path even though packaged runtime uses
// LIBRETV_BOOK_OCR_DIR=book-ocr. Keep exactly one verified model copy.
await fs.rm(path.join(staging, 'server/.desktop'), { recursive: true, force: true });
await fs.cp('.next/static', path.join(staging, 'server/.next/static'), { recursive: true });
await fs.cp('public', path.join(staging, 'server/public'), { recursive: true });
await fs.cp(path.join(staging, 'book-ocr'), path.join(staging, 'server/book-ocr'), { recursive: true });
// Keep only the native target used by this App, rather than the npm package's
// Windows/Linux/x64 binaries. Assets remain outside the application ASAR.
for (const module of ['onnxruntime-node', 'onnxruntime-common']) await fs.cp(path.join(root, 'node_modules', module), path.join(staging, 'server/node_modules', module), { recursive: true });
const ortBin = path.join(staging, 'server/node_modules/onnxruntime-node/bin');
for (const api of await fs.readdir(ortBin)) {
  const base = path.join(ortBin, api);
  for (const platform of await fs.readdir(base)) if (platform !== 'darwin') await fs.rm(path.join(base, platform), { recursive: true, force: true });
  const darwin = path.join(base, 'darwin');
  for (const arch of await fs.readdir(darwin)) if (arch !== 'arm64') await fs.rm(path.join(darwin, arch), { recursive: true, force: true });
}
// Archive the server so electron-builder cannot apply app dependency filters to
// its separately traced node_modules. Extraction uses macOS's built-in tar.
const pruned = await serverPruning.pruneServer(path.join(staging, 'server'));
console.log(`Excluded ${pruned.files} build-only server files (${pruned.bytes} bytes).`);
execFileSync('/usr/bin/tar', ['-czf', path.join(staging, 'server.tar.gz'), '-C', path.join(staging, 'server'), '.'], {
  env: { ...process.env, COPYFILE_DISABLE: '1' },
});
await fs.copyFile(path.join(staging, 'server/.next/BUILD_ID'), path.join(staging, 'server-build-id'));
const iconset = path.join(staging, 'icon.iconset');
await fs.mkdir(iconset, { recursive: true });
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    execFileSync('sips', ['-z', String(size * scale), String(size * scale), 'public/icons/yytv-icon.png', '--out', path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
  }
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(staging, 'icon.icns')]);
console.log('Apple Silicon desktop resources prepared.');
