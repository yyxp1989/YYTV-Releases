const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DOCK_POLICY, prepareAgent } = require('./agent.cjs');

const PIN = '0935b59d46c7b664935591cbf0d839c2a7b20e67';
const RELEASES = 'https://github.com/zxsos/HGhubX/releases';
const GIT = 'https://github.com/zxsos/HGhubX.git';

function run(command, args, cwd, extraEnv = {}) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
}

async function replace(root, file, anchor, value) {
  const absolute = path.join(root, file);
  const contents = await fs.readFile(absolute, 'utf8');
  if (!contents.includes(anchor)) throw new Error(`HGhub 的 ${file} 已改变，当前嵌入层需要适配`);
  await fs.writeFile(absolute, contents.replace(anchor, value));
}

async function build(output, revision = PIN) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('无效的 HGhub 版本编号');
  const work = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'hghub-build.'));
  try {
    run('git', ['init', '-q', work]);
    run('git', ['-c', 'http.version=HTTP/1.1', 'fetch', '--depth=1', GIT, revision], work);
    run('git', ['checkout', '-q', '--detach', 'FETCH_HEAD'], work);
    const tauriDir = path.join(work, 'src-tauri');
    const tauriConfigPath = path.join(tauriDir, 'tauri.conf.json');
    const tauriConfig = JSON.parse(await fs.readFile(tauriConfigPath, 'utf8'));
    tauriConfig.identifier = 'com.hghubx.yytv-embedded';
    await fs.writeFile(tauriConfigPath, JSON.stringify(tauriConfig));
    const version = JSON.parse(await fs.readFile(path.join(work, 'package.json'), 'utf8')).version;
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无效的 HGhub 版本');
    await replace(work, 'src-tauri/src/lib.rs', 'mod api;', 'mod api;\nmod embed_bridge;');
    await replace(work, 'src-tauri/src/lib.rs', 'macos_titlebar::create_main_window(app)?;', 'embed_bridge::setup(app)?;');
    await replace(work, 'src-tauri/src/lib.rs', 'api::platform::app_boot,', 'api::platform::app_boot,\n            embed_bridge::embed_ready,\n            embed_bridge::embed_reply,');
    // Tao applies its default regular policy before the Tauri setup hook runs.
    const builder = await fs.readFile(path.join(tauriDir, 'src/lib.rs'), 'utf8');
    if (builder.includes('    builder\n        .plugin(tauri_plugin_clipboard_manager::init())')) {
      await replace(work, 'src-tauri/src/lib.rs', '    builder\n        .plugin(tauri_plugin_clipboard_manager::init())',
        '    let mut app = builder\n        .plugin(tauri_plugin_clipboard_manager::init())');
    } else {
      await replace(work, 'src-tauri/src/lib.rs', 'tauri::Builder::default()', 'let mut app = tauri::Builder::default()');
    }
    await replace(work, 'src-tauri/src/lib.rs', '.run(tauri::generate_context!())\n        .expect("error while running tauri application");',
      '.build(tauri::generate_context!())\n        .expect("error while building tauri application");\n    app.set_activation_policy(tauri::ActivationPolicy::Accessory);\n    app.run(|_, _| {});');
    await replace(work, 'src-tauri/Cargo.toml', '[dependencies]', '[dependencies]\nhyper = { version = "1", features = ["server", "http1"] }\nhttp-body-util = "0.1"\n');
    await replace(work, 'src-tauri/Cargo.toml', 'features = ["client-proxy", "client-proxy-system"]', 'features = ["client-proxy", "client-proxy-system", "tokio"]');
    const lockfile = path.join(tauriDir, 'Cargo.lock');
    const upstreamLock = await fs.readFile(lockfile, 'utf8');
    const rootPackage = 'name = "hghubx"\nversion = "' + version + '"\ndependencies = [';
    if (!upstreamLock.includes(rootPackage)) throw new Error('HGhub 的 Cargo.lock 根包已改变');
    let lock = upstreamLock.replace(rootPackage, rootPackage + '\n "http-body-util",\n "hyper",');
    const httpdate = '[[package]]\nname = "httpdate"';
    if (!lock.includes(httpdate)) {
      lock = lock.replace('[[package]]\nname = "httparse"', httpdate + `
version = "1.0.3"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "df3b46402a9d5adb4c86a0cf463f42e19994e3ee891101b1841f30a545cb49a9"

[[package]]
name = "httparse"`);
    }
    lock = lock.replace(/(name = "hyper"\n[^[]+?dependencies = \[\n)([^\]]*)/, (_, start, entries) => {
      if (entries.includes('"httpdate"')) return start + entries;
      return start + entries.replace(' "httparse",', ' "httparse",\n "httpdate",');
    });
    await fs.writeFile(lockfile, lock);
    await replace(work, 'src/shared/api/api.ts', 'export const LOCAL =', 'export const LOCAL = location.hostname === "hghub.localhost" ? location.origin + document.documentElement.dataset.hgMedia :');
    await replace(work, 'src/main.tsx', 'media=${LOCAL}', 'media=${new URL(LOCAL).origin}');
    await replace(work, 'src/app/App.tsx', '<DesktopTitleBar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />',
      '{location.hostname === "hghub.localhost" ? <button type="button" className="h-9 shrink-0 self-start px-4 text-xs pressable" onClick={() => setCollapsed((c) => !c)}>{collapsed ? "展开侧栏" : "收起侧栏"}</button> : <DesktopTitleBar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />}');
    await replace(work, 'index.html', '<div id="root"></div>', '<div id="root"></div>\n    <script src="/embed-browser.js"></script>');
    await fs.copyFile(path.join(__dirname, 'bridge.rs'), path.join(tauriDir, 'src/embed_bridge.rs'));
    await fs.mkdir(path.join(work, 'public'), { recursive: true });
    for (const file of ['browser.js', 'worker.js', 'worker.html'])
      await fs.copyFile(path.join(__dirname, file), path.join(work, 'public', 'embed-' + file));
    run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], work);
    run('pnpm', ['exec', 'vite', 'build'], work);
    const cache = process.env.YYTV_HG_BUILD_CACHE || path.join(work, 'target');
    run('cargo', ['build', '--release', '--locked', '--features', 'custom-protocol'], tauriDir, { CARGO_TARGET_DIR: cache, MACOSX_DEPLOYMENT_TARGET: '13.0' });
    const executable = path.join(cache, 'release', 'hghubx');
    const staged = await fs.mkdtemp(path.join(path.dirname(output), '.hghub.'));
    try {
      await prepareAgent(staged, executable);
      await fs.copyFile(path.join(work, 'LICENSE'), path.join(staged, 'LICENSE'));
      await fs.writeFile(path.join(staged, 'module.json'), JSON.stringify({ version, revision, releases: RELEASES, dockPolicy: DOCK_POLICY }));
      await fs.rename(staged, output);
    } finally {
      await fs.rm(staged, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  if (!process.argv[2]) throw new Error('请指定 HGhub 模块输出目录');
  const output = path.resolve(process.argv[2]);
  fs.mkdir(path.dirname(output), { recursive: true }).then(() => build(output, process.argv[3])).catch(error => {
    console.error(error.message); process.exitCode = 1;
  });
}
module.exports = { PIN, RELEASES };
