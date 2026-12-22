import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sourcePolicy from './source-files.cjs';
import serverPruning from './prune-server.cjs';
import releaseAssets from './release-assets.cjs';
import { buildNodeRuntime } from './build-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(root);
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('请在 Apple Silicon Mac 上构建此版本');
const version = await releaseAssets.readReleaseVersion(root);
sourcePolicy.assertNoDefaultSources(root);
await import('./build-short-runtime.mjs');
execFileSync(process.execPath, ['desktop/scripts/prepare-book-ocr.mjs'], { stdio: 'inherit' });
const staging = path.join(root, '.desktop');
await fs.mkdir(staging, { recursive: true });
for (const [crate, executable] of [['cover-matcher', 'YYTV Cover Matcher'], ['cbz-writer', 'YYTV CBZ Writer'], ['xmltv-parser', 'YYTV XMLTV Parser'], ['media-tools', 'YYTV Media Tools'], ['mcp', 'yytv-mcp'], ['sync-store', 'YYTV Sync Store'], ['vod-service', 'YYTV VOD Service']]) {
  const target = path.join(staging, `${crate}-target`);
  execFileSync('cargo', ['build', '--release', '--locked', '--target', 'aarch64-apple-darwin',
    '--manifest-path', path.join(root, 'desktop', crate, 'Cargo.toml')], {
    stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: target, MACOSX_DEPLOYMENT_TARGET: '13.0' },
  });
  await fs.copyFile(path.join(target, 'aarch64-apple-darwin/release', `yytv-${crate}`), path.join(staging, executable));
}
execFileSync('rustc', ['--edition', '2021', '--target', 'aarch64-apple-darwin', '-C', 'opt-level=3', '-C', 'strip=symbols',
  path.join(root, 'desktop/video-remux.rs'), '-o', path.join(staging, 'YYTV Video Remux')], {
  stdio: 'inherit', env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '13.0' },
});

const temporary = await fs.mkdtemp(path.join(staging, 'desktop-server-'));
try {
  const frontend = path.join(temporary, 'frontend'), runtime = path.join(temporary, 'runtime');
  await Promise.all([fs.mkdir(frontend), fs.mkdir(runtime)]);
  const api = path.join(root, 'src/app/api');
  for (const entry of ['src', 'public', 'next.config.ts', 'tsconfig.json', 'package.json',
    'postcss.config.mjs', 'tailwind.config.ts', 'eslint.config.mjs', 'package-lock.json',
    'desktop/lan-categories.json', 'desktop/update-trust.json', 'desktop/ocr/manifest.json',
    'desktop/hongguo/rankings.json', 'desktop/hongguo/original-novels.json']) {
    await fs.mkdir(path.dirname(path.join(frontend, entry)), { recursive: true });
    await fs.cp(path.join(root, entry), path.join(frontend, entry), {
      recursive: true,
      filter: file => file !== api && file !== path.join(root, 'public/icons/yytv-icon.png'),
    });
  }
  await fs.symlink(path.join(root, 'node_modules'), path.join(frontend, 'node_modules'), 'dir');
  execFileSync(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'build'], {
    cwd: frontend, stdio: 'inherit', env: { ...process.env, DESKTOP_STATIC_BUILD: '1', NEXT_TELEMETRY_DISABLED: '1' },
  });
  await fs.rename(path.join(frontend, 'out'), path.join(runtime, 'static'));
  await buildNodeRuntime(root, runtime, version);
  await fs.cp(path.join(staging, 'book-ocr'), path.join(runtime, 'book-ocr'), { recursive: true });
  const siteId = (await fs.readFile(path.join(frontend, '.next/BUILD_ID'), 'utf8')).trim();
  await fs.writeFile(path.join(runtime, 'BUILD_ID'), 'node-' + siteId);
  const pruned = await serverPruning.pruneServer(runtime);
  console.log(`Excluded ${pruned.files} build-only server files (${pruned.bytes} bytes).`);
  const archive = path.join(temporary, 'server.tar.gz');
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', runtime, '.'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  await fs.rm(path.join(staging, 'server'), { recursive: true, force: true });
  await fs.rename(runtime, path.join(staging, 'server'));
  await fs.rename(archive, path.join(staging, 'server.tar.gz'));
  await fs.copyFile(path.join(staging, 'server/BUILD_ID'), path.join(staging, 'server-build-id'));
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
const iconset = path.join(staging, 'icon.iconset');
await fs.mkdir(iconset, { recursive: true });
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    execFileSync('sips', ['-z', String(size * scale), String(size * scale), 'public/icons/yytv-icon.png', '--out', path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
  }
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(staging, 'icon.icns')]);
console.log('Apple Silicon desktop resources prepared.');
