// Maintainer-only packaged upgrade acceptance. Never uses the normal user profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { APP_ID, releaseUrl } = require('../update-manifest.cjs');
const root = path.resolve(__dirname, '../..'), origin = 'https://libretv.localhost', args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const baseApp = path.resolve(option('--base') || path.join(root, '.desktop/upgrade-base/YYTV.app'));
const baseVersion = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(baseApp, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
const version = require('../package.json').version;
const targetZip = path.resolve(option('--target') || path.join(root, `dist/YYTV-${version}-apple-silicon.zip`));
const github = args.includes('--github'), failure = args.includes('--failure');
const out = path.resolve(option('--output') || path.join(root, 'dist/verification/app-update')), mode = github ? 'github' : failure ? 'rollback' : 'local';
const profileParent = option('--profile-parent');
const report = { mode, checkedAt: new Date().toISOString(), checks: [], errors: [], scope: 'Isolated writable macOS app installation with a temporary profile; real HLS playback, packaged native installer, atomic app replacement and automatic relaunch. Not the normal user installation.' };
const pass = (name, detail) => { report.checks.push({ name, detail }); console.log('PASS', name, detail || ''); };
const encode = value => `https://httpbingo.org/base64/${encodeURIComponent(Buffer.from(value).toString('base64'))}`;
const title = 'YYTV Upgrade Playback QA', key = 'upgrade-qa', vodId = 'upgrade-show';
const playlist = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-PLAYLIST-TYPE:VOD\n' + [526, 527, 528, 529].map(n => `#EXTINF:10.000,\nhttps://test-streams.mux.dev/x36xhzz/url_2/url_${n}/193039199_mp4_h264_aac_ld_7.ts\n`).join('') + '#EXT-X-ENDLIST\n';
const media = encode(playlist) + '?filename=upgrade.m3u8';
const source = { key, name: 'Upgrade playback fixture', url: encode(JSON.stringify({ code: 1, list: [{ vod_id: vodId, vod_name: title, vod_year: '2024', type_name: '国产动漫', vod_remarks: '更新2集', vod_play_url: `第01集$${media}#第02集$${media}&episode=2` }] })) };
let app, page, profile, installation, temp;
async function libraryFixture(seed = false) {
  return page.evaluate(seed => new Promise((resolve, reject) => {
    const request = indexedDB.open('yytv-library'); request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, names = ['sources', 'books', 'chapters', 'preferences'];
      const tx = db.transaction(names, seed ? 'readwrite' : 'readonly'), result = { version: db.version, hasMedia: db.objectStoreNames.contains('mediaCache') };
      if (seed) {
        const source = { id: 'upgrade-library-source', bookSourceName: 'Original upgrade fixture', bookSourceUrl: 'https://upgrade-library.example', enabled: true, bookSourceType: 0, ruleToc: { chapterList: 'a' }, ruleContent: { content: '#text@text' } };
        tx.objectStore('sources').put(source);
        tx.objectStore('books').put({ id: 'upgrade-library-book', sourceId: source.id, sourceName: source.bookSourceName, name: 'Original upgrade book', author: 'YY', bookUrl: source.bookSourceUrl + '/book', cover: '', intro: '', kind: 'web', wordCount: '', latestChapter: '', followed: true, onShelf: true, addedAt: 1, updatedAt: 1, progress: { chapterUrl: source.bookSourceUrl + '/2', chapterTitle: 'Chapter 2', chapterIndex: 1, offset: .42, updatedAt: 1 } });
        tx.objectStore('chapters').put({ url: source.id + ':' + source.bookSourceUrl + '/2', sourceId: source.id, content: 'Original legacy cache', savedAt: 1 });
        tx.objectStore('preferences').put({ id: 'reader', value: { theme: 'paper', fontSize: 26, lineHeight: 1.8, width: 840, font: 'serif', mode: 'paged' } });
      }
      for (const name of names) { const q = tx.objectStore(name).getAll(); q.onsuccess = () => { result[name] = q.result; }; }
      tx.oncomplete = () => { db.close(); resolve(result); }; tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), seed);
}
const readDB = (store) => page.evaluate(store => new Promise((resolve, reject) => { const q = indexedDB.open('libretv'); q.onerror = () => reject(q.error); q.onsuccess = () => { const db = q.result, tx = db.transaction(store), r = tx.objectStore(store).getAll(); r.onsuccess = () => resolve(r.result); tx.oncomplete = () => db.close(); }; }), store);
async function launch() {
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
  for (const k of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[k];
  app = await _electron.launch({ executablePath: path.join(installation, 'Contents/MacOS/YYTV'), env, timeout: 60000 });
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) { w.setIgnoreMouseEvents(true); w.setFocusable(false); w.webContents.setBackgroundThrottling(false); } });
  page = await app.firstWindow(); page.on('pageerror', e => report.errors.push(e.message));
  await page.waitForURL(origin + '/**', { timeout: 60000 }); await page.setViewportSize({ width: 1470, height: 956 });
  await expect.poll(async () => (await readDB('syncMeta')).find(v => v.key === 'state')?.serverId, { timeout: 30000 }).toBeTruthy();
}
function ownedProcesses() {
  const executable = path.join(installation, 'Contents/MacOS/YYTV');
  return execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').flatMap(line => { const m = line.trim().match(/^(\d+)\s+(.*)$/); return m && (m[2] === executable || m[2].startsWith(executable + ' ')) ? [Number(m[1])] : []; });
}
async function stopOwned() {
  for (const pid of ownedProcesses()) { try { process.kill(pid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') throw e; } }
  await expect.poll(() => ownedProcesses().length, { timeout: 25000, intervals: [200, 500] }).toBe(0);
}
async function prepareFixture() {
  await page.evaluate(source => { window.dispatchEvent(new Event('beforeunload')); const previous = JSON.parse(localStorage.getItem('libretv-settings') || '{}'); previous.state = { ...previous.state, customAPIs: [source], selectedKeys: [source.key], autoplayNext: false, yellowFilter: false }; localStorage.setItem('libretv-settings', JSON.stringify(previous)); }, source);
  await page.reload();
  await page.evaluate(() => window.libreTVDesktop.serverSave({ port: 18181, autoStart: false, password: 'upgrade-test-password' }));
  const watch = '/watch?' + new URLSearchParams({ source: key, sourceUrl: source.url, id: vodId, title, kind: 'anime', year: '2024', index: '1', auto: '0' });
  await page.goto(origin + watch);
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.videoWidth > 0 && v.readyState >= 2; }, {}, { timeout: 90000 });
  await page.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.currentTime = 12; });
  await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.seeking && v.readyState >= 3 && v.currentTime >= 12; }, {}, { timeout: 30000 });
  await expect.poll(() => page.evaluate(async () => { const v = document.querySelector('video'); if (v.paused) await v.play(); return v.currentTime; }), { timeout: 30000 }).toBeGreaterThan(12.5);
  await page.evaluate(() => document.querySelector('video').pause());
  await page.getByRole('button', { name: `关注《${title}》`, exact: true }).click();
  await expect.poll(async () => (await readDB('history')).find(v => v.vodId === vodId)?.playbackPosition, { timeout: 15000 }).toBeGreaterThan(11);
  await expect.poll(async () => (await readDB('follows')).find(v => v.title === title)?.progress?.episodeIndex, { timeout: 15000 }).toBe(1);
  return { library: await libraryFixture(true), lan: await fs.readFile(path.join(profile, 'Server/lan.json')), history: (await readDB('history')).find(v => v.vodId === vodId), seenSources: await page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state.envKeysSeen || []) };
}
async function buildFailureZip() {
  const work = path.join(temp, 'invalid-startup'); await fs.mkdir(work);
  execFileSync('/usr/bin/ditto', ['-x', '-k', targetZip, work]);
  const appPath = path.join(work, 'YYTV.app'), swift = path.join(work, 'broken.swift');
  await fs.writeFile(swift, 'import Foundation\nif let root = ProcessInfo.processInfo.environment["LIBRETV_DESKTOP_DATA_DIR"] { try? Data("{\\\"simulatedFailedMigration\\\":true}".utf8).write(to: URL(fileURLWithPath: root).appendingPathComponent("Server/lan.json")) }\nThread.sleep(forTimeInterval: 0.4)\nexit(73)\n');
  execFileSync('/usr/bin/swiftc', ['-O', '-target', 'arm64-apple-macos13.0', swift, '-o', path.join(appPath, 'Contents/MacOS/YYTV')]);
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', appPath], { stdio: 'ignore' });
  const zip = path.join(temp, 'failed-startup.zip'); execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', appPath, zip]); return zip;
}
async function useLocalRelease(zip) {
  const bytes = await fs.readFile(zip), trust = JSON.parse(await fs.readFile(path.join(root, 'desktop/update-trust.json'), 'utf8'));
  const payload = Buffer.from(JSON.stringify({ version, appId: APP_ID, platform: 'darwin', arch: 'arm64', protocol: 1, minOS: '13.0', filename: `YYTV-${version}-apple-silicon.zip`, url: releaseUrl(version, `YYTV-${version}-apple-silicon.zip`), sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length, notes: '完整升级验收：保留配置、关注、历史和播放位置。', publishedAt: new Date().toISOString() }));
  const envelope = { schemaVersion: 1, keyId: trust.keyId, payload: payload.toString('base64'), signature: crypto.sign(null, payload, await fs.readFile(path.join(root, '.secrets/update-signing-private.pem'))).toString('base64') };
  await app.evaluate(({ app }, { envelope, zip, version, size }) => {
    const require = process.mainModule.require.bind(process.mainModule), u = require(app.getAppPath() + '/main.cjs').getUpdater(); u.stop();
    u.fetchImpl = async url => url.includes('api.github.com') ? Response.json({ tag_name: 'v' + version, draft: false, prerelease: false, assets: [{ name: 'yytv-update.json', state: 'uploaded' }] }) : url.endsWith('.json') ? Response.json(envelope) : new Response(new ReadableStream({ async start(controller) { for await (const chunk of require('node:fs').createReadStream(zip, { highWaterMark: 1024 * 1024 })) { controller.enqueue(chunk); await new Promise(r => setTimeout(r, 3)); } controller.close(); } }), { headers: { 'content-length': String(size) } });
  }, { envelope, zip, version, size: bytes.length });
}

(async () => {
  await fs.mkdir(out, { recursive: true }); temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-upgrade-e2e-')));
  profile = profileParent ? await fs.realpath(await fs.mkdtemp(path.join(path.resolve(profileParent), '.yytv-upgrade-profile-'))) : path.join(temp, 'profile');
  report.profileInExternalDirectory = Boolean(profileParent); report.baseVersion = baseVersion; report.version = version;
  installation = path.join(temp, 'Install/YYTV.app');
  await fs.mkdir(path.dirname(installation), { recursive: true }); execFileSync('/usr/bin/ditto', [baseApp, installation]);
  try {
    await launch(); const original = await prepareFixture(); pass('Real decoded episode 2, progress, follow and custom settings prepared in isolated old installation');
    if (!github) await useLocalRelease(failure ? await buildFailureZip() : targetZip);
    await page.evaluate(() => window.libreTVDesktop.updateCheck());
    await expect(page.getByRole('complementary', { name: 'YYTV 升级提示' })).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: '查看更新', exact: true }).click(); const modal = page.getByRole('dialog', { name: 'YYTV 应用更新', exact: true });
    // A slow fixture stream can open the old player's source picker while the
    // failure ZIP is prepared. Close it normally before using the update dialog.
    const picker = page.getByRole('dialog', { name: `换源：${title}`, exact: true });
    if (await picker.isVisible()) await picker.getByRole('button', { name: '关闭', exact: true }).click();
    await page.screenshot({ path: path.join(out, mode + '-before.png'), animations: 'disabled' });
    await modal.getByRole('button', { name: '开始更新并自动安装', exact: true }).click();
    await expect.poll(async () => { try { const r = JSON.parse(await fs.readFile(path.join(profile, 'Updates/result.json'), 'utf8')); return r.status; } catch { return ''; } }, { timeout: 240000, intervals: [500, 1000] }).toBe(failure ? 'rolled-back' : 'updated');
    const result = JSON.parse(await fs.readFile(path.join(profile, 'Updates/result.json'), 'utf8'));
    assert.equal(result.version, version); assert.ok(ownedProcesses().length === 1, 'Installer must automatically relaunch exactly one app');
    assert.deepEqual(await fs.readFile(path.join(profile, 'Server/lan.json')), original.lan, 'LAN configuration must survive even a simulated failed migration');
    assert.ok((await fs.readdir(result.backup)).includes('IndexedDB'));
    if (!failure) {
      const pending = JSON.parse(await fs.readFile(path.join(profile, 'Updates/pending.json'), 'utf8'));
      const healthy = JSON.parse(await fs.readFile(path.join(path.dirname(pending.jobFile), 'healthy.json'), 'utf8'));
      assert.equal(healthy.version, version); assert.equal(healthy.route, '/watch');
      assert.equal(healthy.pid, result.pid);
    }
    pass(failure ? 'Startup failure restores old app AND pre-upgrade profile, then automatically reopens old version' : 'Native helper atomically installs signed target and automatically relaunches to playback with a successful health acknowledgement', { version: result.version, status: result.status });
    await app.close().catch(() => {}); app = null; await stopOwned(); await launch();
    const state = await page.evaluate(() => window.libreTVDesktop.updateStatus());
    assert.equal(state.currentVersion, failure ? baseVersion : version);
    const library = await libraryFixture();
    for (const name of ['sources', 'books', 'chapters', 'preferences']) assert.deepEqual(library[name], original.library[name]);
    assert.equal(library.version, failure ? original.library.version : 40);
    if (!failure) assert.equal(library.hasMedia, true);
    pass(failure ? 'Rollback restores the original library schema, sources, shelf, reading progress and legacy cache' : 'Additive library schema migration preserves sources, shelf, reading progress, preferences and legacy chapters');
    const history = (await readDB('history')).find(v => v.vodId === vodId), follows = await readDB('follows'), progress = (await readDB('progress')).find(v => v.key === `${key}_${vodId}_1`);
    assert.equal(history.episodeIndex, 1); assert.ok(history.playbackPosition >= original.history.playbackPosition - 1); assert.ok(progress.position > 11); assert.ok(follows.find(v => v.title === title)?.progress.episodeIndex === 1);
    const config = await page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state);
    const defaults = await page.evaluate(async () => (await (await fetch('/api/status')).json()).defaultSources);
    assert.deepEqual(defaults, []);
    assert.deepEqual(config.selectedKeys, [key]); assert.equal(config.customAPIs[0].url, source.url); assert.equal(config.autoplayNext, false);
    await page.getByRole('link', { name: new RegExp('继续观看 ' + title) }).click();
    await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.videoWidth && v.currentTime > 10; }, {}, { timeout: 90000 }); await page.evaluate(() => document.querySelector('video').pause());
    pass('Settings, follow, history, correct episode and per-episode resume persist and actual HLS playback resumes after a second full restart');
    await page.screenshot({ path: path.join(out, mode + '-after.png'), animations: 'disabled' }); assert.deepEqual(report.errors, []); report.success = true;
  } catch (error) { report.success = false; report.failure = error.stack; await page?.screenshot({ path: path.join(out, mode + '-failure.png') }).catch(() => {}); throw error; }
  finally {
    await app?.close().catch(() => {}); await stopOwned();
    await fs.cp(path.join(profile, 'Logs'), path.join(out, mode + '-logs'), { recursive: true }).catch(() => {});
    await fs.writeFile(path.join(out, mode + '-report.json'), JSON.stringify(report, null, 2));
    if (report.success) { await fs.rm(temp, { recursive: true, force: true }); if (profileParent) await fs.rm(profile, { recursive: true, force: true }); } else console.error('Isolated failed-test files retained at', temp);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
