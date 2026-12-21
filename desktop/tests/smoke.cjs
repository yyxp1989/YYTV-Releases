const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');
const defaultSources = require('../default-sources.cjs');

const root = path.resolve(__dirname, '../..');
const packaged = process.argv.includes('--packaged');
const selected = ['startup-only', 'playback', 'download', 'resume'].filter(name => process.argv.includes(`--${name}`));
if (selected.length > 1) throw new Error('Select one smoke test: --startup-only, --playback, --download or --resume');
const mode = selected[0] || 'startup-only';
const executablePath = packaged
  ? process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV')
  : require('electron');
const appArgs = packaged ? [] : [path.join(root, 'desktop')];
const output = process.env.YYTV_TEST_OUTPUT || path.join(root, '.desktop/verification', packaged ? 'packaged' : 'development', mode);
const origin = 'https://libretv.localhost';
const title = 'LibreTV Desktop Test';
const encodeResponse = (text) => `https://httpbingo.org/base64/${encodeURIComponent(Buffer.from(text).toString('base64'))}`;
const segmentBase = 'https://test-streams.mux.dev/x36xhzz/url_2/';
const segments = [526, 527, 528, 529].map((id) => `${segmentBase}url_${id}/193039199_mp4_h264_aac_ld_7.ts`);
const playlist = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-PLAYLIST-TYPE:VOD\n' + segments.map((url) => `#EXTINF:10.000,\n${url}\n`).join('') + '#EXT-X-ENDLIST\n';
const mediaUrl = `${encodeResponse(playlist)}?filename=test.m3u8`;
const catalog = { code: 1, page: 1, pagecount: 1, list: [{ vod_id: 'desktop-demo', vod_name: title, vod_play_url: `正片$${mediaUrl}`, vod_remarks: '测试片段', type_name: '电影' }] };
const source = { key: 'desktop-qa', name: 'Desktop QA', url: encodeResponse(JSON.stringify(catalog)) };
let electronApp;
let page;
const evidence = { packaged, mode, checks: [], errors: [] };
const check = (message, detail) => { console.log(`PASS ${message}`); evidence.checks.push({ message, detail }); };

function isolatedEnvironment(profile) {
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  if (packaged) env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  return env;
}

async function launch(profile) {
  electronApp = await _electron.launch({
    executablePath, args: appArgs, env: isolatedEnvironment(profile), timeout: 60000,
  });
  electronApp.process().stdout.on('data', (data) => process.stdout.write(data));
  page = await electronApp.firstWindow();
  page.on('pageerror', (error) => evidence.errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') console.log(`RENDERER ${message.text().slice(0, 400)}`); });
  page.on('response', async (response) => {
    if (/\/api\/(search|detail)/.test(response.url())) {
      const body = await response.text().catch(() => 'unavailable');
      console.log(`API ${response.status()} ${new URL(response.url()).pathname} ${body.slice(0, 200)}`);
    }
  });
  await page.waitForURL(`${origin}/**`, { timeout: 60000 });
  await page.waitForFunction(async () => (await fetch('/api/status').then((r) => r.json())).verified, null, { timeout: 30000 });
}

async function getBackend(profile) {
  const log = await fs.readFile(path.join(profile, 'Logs/desktop.log'), 'utf8');
  return [...log.matchAll(/Server ready at (http:\/\/127\.0\.0\.1:\d+)/g)].at(-1)[1];
}

async function assertBackendStopped(url) {
  await expect.poll(async () => {
    try { await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(300) }); return false; } catch { return true; }
  }, { timeout: 10000 }).toBe(true);
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'libretv-desktop-qa-'));
  try {
    await launch(profile);
    const backend = await getBackend(profile);
    if (mode === 'startup-only') {
      const status = await page.evaluate(() => fetch('/api/status').then((r) => r.json()));
      assert.equal(status.verified, true);
      assert.equal(status.passwordRequired, true);
      assert.equal(await page.locator('input[type=password]').count(), 0);
      check('Automatic login without a deployment password', { version: status.version });
      assert.equal(await page.title(), 'YYTV');
      assert.equal(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'YYTV');
      await expect(page.locator('footer')).toContainText('仅供学习研究使用');
      check('Homepage title, native window title and footer');
      assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
      assert.equal(await page.evaluate(() => document.cookie.includes('ltv_session')), false);
      assert.equal(await page.evaluate(() => window.libreTVDesktop.platform), 'macos-arm64');
      const unauthorized = await fetch(`${backend}/api/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(unauthorized.status, 401);
      check('Renderer isolated; loopback API rejects unauthenticated requests');

      assert.deepEqual(defaultSources, []);
      assert.deepEqual(status.defaultSources, []);
      assert.deepEqual(status.defaultLiveSources, []);
      assert.deepEqual(status.defaultSubscriptions, []);
      await page.getByLabel('更多功能', { exact: true }).click();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await expect(page.getByRole('tabpanel', { name: '点播源' }).getByText('还没有点播源', { exact: true })).toBeVisible();
      await page.screenshot({ path: path.join(output, 'empty-sources.png') });
      await page.keyboard.press('Escape');
      check('First launch has no playback sources, live sources or subscriptions; users supply their own');
      const mainPid = electronApp.process().pid;
      const second = spawn(executablePath, appArgs, { env: isolatedEnvironment(profile), stdio: 'ignore' });
      await new Promise((resolve, reject) => { second.on('error', reject); second.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`Second instance exited ${code}`))); });
      assert.equal(electronApp.process().pid, mainPid);
      check('Single-instance launch focuses the existing application');
      await electronApp.close(); electronApp = null;
      await assertBackendStopped(backend);
      check('Application quit stops the local server');
      assert.deepEqual(evidence.errors, []);
      evidence.success = true;
      return;
    }

    await page.addInitScript(({ source, mode }) => {
      if (location.origin !== 'https://libretv.localhost' || localStorage.getItem('desktop-qa-seeded')) return;
      const settings = JSON.parse(localStorage.getItem('libretv-settings') || '{"state":{},"version":7}');
      Object.assign(settings.state, {
        customAPIs: [source],
        selectedKeys: [source.key],
        vodSourceTags: { names: [], assignments: { [source.url]: 'movie' } },
        recommendSource: 'bangumi',
        recommendSourceTouched: true,
        autoplayNext: false,
        adFilter: false,
      });
      if (mode === 'download') localStorage.setItem('libretv-download-settings', JSON.stringify({ proxy: true }));
      localStorage.setItem('libretv-settings', JSON.stringify(settings));
      localStorage.setItem('desktop-qa-seeded', '1');
    }, { source, mode });
    if (mode === 'playback') {
      await page.reload();
      await page.waitForFunction(async () => (await fetch('/api/status').then((r) => r.json())).verified);
      const search = page.getByRole('combobox', { name: '搜索影片' });
      await search.fill(title);
      await page.getByRole('button', { name: '搜索', exact: true }).click();
      const results = page.getByRole('region', { name: '搜索结果' });
      await expect(results.getByRole('button').filter({ hasText: title }).first()).toBeVisible({ timeout: 30000 });
      check('UI search → Next.js API → public synthetic CMS response → result card');
      await results.getByRole('button').filter({ hasText: title }).first().click();
      const details = page.getByRole('dialog', { name: `${title} 详情` });
      await details.getByRole('button', { name: '播放正片', exact: true }).click({ timeout: 30000 });
      await page.waitForURL('**/watch?**');
    } else {
      const watch = new URL('/watch', origin);
      watch.search = new URLSearchParams({ source: source.key, sourceUrl: source.url, id: 'desktop-demo', title, kind: 'movie', index: '0', auto: '0' }).toString();
      await page.goto(watch.href);
    }
    await page.waitForFunction(() => { const video = document.querySelector('video'); return video && video.readyState >= 2 && video.videoWidth > 0; }, null, { timeout: 45000 });
    if (mode !== 'download') {
      await page.evaluate(() => document.querySelector('video').play());
      await page.waitForFunction(() => document.querySelector('video').currentTime > 2, null, { timeout: 20000 });
    }

    if (mode === 'playback') {
      const media = await page.evaluate(() => { const v = document.querySelector('video'); return { currentTime: v.currentTime, width: v.videoWidth, height: v.videoHeight, duration: v.duration }; });
      check('HLS video decoded and playback advances', media);
      await page.screenshot({ path: path.join(output, 'playback.png') });
      const proxy = await page.evaluate(async (segment) => {
        const response = await fetch(`/api/proxy?url=${encodeURIComponent(segment)}`);
        return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
      }, segments[0]);
      assert.equal(proxy.status, 200);
      assert.ok(proxy.bytes > 10000);
      check('Authenticated streaming video proxy', proxy);
    }

    if (mode === 'download') {
      const destination = path.join(output, 'download-test.mp4');
      await fs.rm(destination, { force: true });
      await electronApp.evaluate(({ dialog }, destination) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination }); }, destination);
      await page.getByLabel('更多功能', { exact: true }).click();
      await page.getByRole('button', { name: '下载本集', exact: true }).click();
      const completed = page.getByRole('status').filter({ hasText: `《${title}》下载完成` });
      const failed = page.getByRole('alert').filter({ hasText: `《${title}》下载失败` });
      await expect(completed.or(failed)).toBeVisible({ timeout: 60000 });
      if (await failed.isVisible()) throw new Error(await failed.innerText());
      const { size } = await fs.stat(destination);
      assert.ok(size > 10000);
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'quiet', '-show_format', '-show_streams', '-of', 'json', destination], { encoding: 'utf8' }));
      assert.ok(probe.streams.some((stream) => stream.codec_type === 'video'));
      check('Download button → native save bridge → playable MP4 on disk', { bytes: size, duration: probe.format.duration });
    }

    if (mode !== 'resume') {
      assert.deepEqual(evidence.errors, []);
      evidence.success = true;
      return;
    }

    await page.keyboard.press('Escape');
    await page.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 12; v.pause(); localStorage.setItem('desktop-qa-persist', 'kept'); });
    const watchUrl = page.url();
    const readProgress = () => page.evaluate(async () => new Promise((resolve, reject) => {
      const req = indexedDB.open('libretv');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['history', 'progress'], 'readonly');
        const history = tx.objectStore('history').getAll();
        const progress = tx.objectStore('progress').getAll();
        tx.oncomplete = () => { resolve({ history: history.result, progress: progress.result }); db.close(); };
      };
      req.onerror = () => reject(req.error);
    }));
    await expect.poll(async () => {
      const { history, progress } = await readProgress();
      return history.length > 0 && progress.some(p => p.position >= 10);
    }).toBe(true);
    await electronApp.close(); electronApp = null;
    await assertBackendStopped(backend);
    check('Application quit stops the local server');

    await launch(profile);
    const secondBackend = await getBackend(profile);
    assert.equal(await page.evaluate(() => localStorage.getItem('desktop-qa-persist')), 'kept');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state);
    assert.deepEqual(saved.selectedKeys, [source.key]);
    assert.equal(saved.vodSourceTags.assignments[source.url], 'movie');
    await page.goto(watchUrl);
    await page.waitForFunction(() => { const v = document.querySelector('video'); return v && v.readyState >= 2 && v.videoWidth > 0 && v.currentTime >= 10; }, null, { timeout: 45000 });
    await page.evaluate(() => document.querySelector('video').play());
    await page.waitForFunction(() => document.querySelector('video').currentTime >= 13, null, { timeout: 20000 });
    check('Restart restores settings, IndexedDB history and playback progress across backend ports', { backendPortChanged: backend !== secondBackend });
    await page.screenshot({ path: path.join(output, 'restart.png') });
    await electronApp.close(); electronApp = null;
    await assertBackendStopped(secondBackend);
    assert.deepEqual(evidence.errors, []);
    evidence.success = true;
  } catch (error) {
    evidence.success = false;
    evidence.failure = error.stack;
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    if (electronApp) await electronApp.close().catch(() => {});
    await fs.cp(path.join(profile, 'Logs'), path.join(output, 'logs'), { recursive: true }).catch(() => {});
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(evidence, null, 2));
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
