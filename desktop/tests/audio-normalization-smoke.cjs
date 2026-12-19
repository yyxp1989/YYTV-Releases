// Packaged Mac App, isolated profile, generated original HLS and silent output tap.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const output = path.resolve(process.env.YYTV_AUDIO_TEST_OUTPUT || path.join(root, '.desktop/audio-fix-20261101/native'));
const executablePath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const origin = 'https://libretv.localhost';
const source = { key: 'audio-fixture', name: '音量验收来源', url: 'https://audio-fixture.invalid/api' };
const title = 'YYTV 整集响度验收', episodes = [];
const report = { checks: [], errors: [], realProfileModified: false, outputAudible: false, media: 'Original synthetic 1 kHz tone: normal 0–36s with a brief near-full-scale spike at 10s during sampling, 20 dB quieter 36–44s, loud insert 44–46s.' };
let app, page, profile, server;
const pass = name => { report.checks.push(name); console.log('PASS ' + name); };
const showControls = async () => { const b = await page.locator('video').boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height - 30); };
const settings = () => page.getByRole('dialog', { name: '播放设置', exact: true });
const openSettings = async () => { await showControls(); await page.getByRole('button', { name: '播放设置', exact: true }).click(); };
const read = () => page.evaluate(() => {
  const q = window.__audioQA, a = q.contexts.at(-1)?.__tap.analyser, buffer = new Float32Array(4096);
  if (a) a.getFloatTimeDomainData(buffer);
  return { rms: Math.sqrt(buffer.reduce((s, x) => s + x * x, 0) / buffer.length), peak: Math.max(...buffer.map(Math.abs)), last: q.last, sourceCount: q.sourceCount, contexts: q.contexts.length, nodes: q.nodes.length, time: document.querySelector('video')?.currentTime };
});
const seek = async seconds => { await page.evaluate(async seconds => { const v = document.querySelector('video'); v.currentTime = seconds; await v.play(); }, seconds); await expect.poll(() => page.evaluate(() => document.querySelector('video').seeking)).toBe(false); };

(async () => {
  await fs.mkdir(output, { recursive: true });
  const media = path.join(output, 'media'); await fs.mkdir(media, { recursive: true });
  const audio = "aevalsrc='if(between(t,10,10.02),0.99,if(lt(t,36),0.04,if(lt(t,44),0.004,if(lt(t,46),0.95,0.04))))*sin(2*PI*1000*t)':s=48000";
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x182432:s=640x360:r=15', '-f', 'lavfi', '-i', audio, '-t', '90', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '45', '-keyint_min', '45', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-hls_time', '3', '-hls_list_size', '0', '-hls_segment_filename', path.join(media, 'part%02d.ts'), '-f', 'hls', path.join(media, 'index.m3u8')]);
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-audio-test-'));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'GH_TOKEN', 'GITHUB_TOKEN', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[key];
  try {
    server = http.createServer(async (request, response) => {
      try {
        const file = path.basename(new URL(request.url, 'http://127.0.0.1').pathname), body = await fs.readFile(path.join(media, file));
        response.writeHead(200, { 'Content-Type': file.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl', 'Content-Length': body.length, 'Access-Control-Allow-Origin': '*' }); response.end(body);
      } catch { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    episodes.push(...[1, 2].map(i => `http://127.0.0.1:${server.address().port}/episode-${i}/index.m3u8`));
    app = await _electron.launch({ executablePath, env, timeout: 60000 }); page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.webContents.setBackgroundThrottling(false); });
    page.on('pageerror', e => report.errors.push(e.message));
    await page.addInitScript(({ source, title, episodes }) => {
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.href);
        if (url.pathname === '/api/detail') return Response.json({ episodes, episodeLabels: ['第01集', '第02集'], videoInfo: { sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, title, typeName: '国产剧', year: '2026' } });
        return original(input, init);
      };
      const q = window.__audioQA = { contexts: [], nodes: [], sourceCount: 0, last: null, messages: [] };
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function(destination, ...args) {
        const tap = this.context.__tap;
        return connect.call(this, tap && destination === this.context.destination && this !== tap.silent ? tap.analyser : destination, ...args);
      };
      const NativeContext = window.AudioContext, NativeWorklet = window.AudioWorkletNode;
      window.AudioContext = class extends NativeContext {
        constructor(...args) {
          super(...args);
          const analyser = this.createAnalyser(), silent = this.createGain(); analyser.fftSize = 4096; silent.gain.value = 0;
          connect.call(analyser, silent); connect.call(silent, this.destination);
          this.__tap = { analyser, silent }; q.contexts.push(this);
        }
        createMediaElementSource(video) { const source = super.createMediaElementSource(video); q.sourceCount++; return source; }
      };
      window.AudioWorkletNode = class extends NativeWorklet {
        constructor(...args) {
          super(...args); q.nodes.push(this);
          this.port.addEventListener('message', ({ data }) => { q.last = data; q.messages.push(data); if (q.messages.length > 400) q.messages.shift(); }); this.port.start();
        }
      };
      // Suppress native video output before it is safely routed into the silent tap.
      document.addEventListener('play', event => { if (event.target instanceof HTMLVideoElement && !q.sourceCount) event.target.muted = true; }, true);
    }, { source, title, episodes });
    await page.waitForURL(origin + '/**', { timeout: 60000 });
    await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
    await page.evaluate(source => {
      window.dispatchEvent(new Event('beforeunload'));
      const before = JSON.parse(localStorage.getItem('libretv-settings') || '{}');
      before.state = { ...before.state, customAPIs: [source], selectedKeys: [source.key], yellowFilter: false, autoplayNext: true, adFilter: false };
      delete before.state.audioNormalization;
      localStorage.setItem('libretv-settings', JSON.stringify(before));
      localStorage.setItem('libretv-video-cache-settings', JSON.stringify({ enabled: false }));
    }, source);
    const watch = origin + '/watch?' + new URLSearchParams({ source: source.key, sourceUrl: source.url, id: 'audio', title, kind: 'tv', index: '0', auto: '0' });
    await page.goto(watch); await page.waitForFunction(() => document.querySelector('video')?.readyState >= 3);
    await openSettings(); const toggle = settings().getByRole('switch', { name: '启用局部音量均衡', exact: true });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(settings().getByRole('slider', { name: /^目标响度/ })).toBeDisabled();
    expect((await read()).sourceCount).toBe(0);
    await toggle.click(); await expect.poll(async () => (await read()).sourceCount).toBe(1);
    const target = settings().getByRole('slider', { name: /^目标响度/ });
    await target.focus(); await page.keyboard.press('ArrowLeft'); await expect(target).toHaveValue('-19'); await page.keyboard.press('ArrowRight');
    const strength = settings().getByRole('slider', { name: /^均衡强度/ }); await strength.focus(); await page.keyboard.press('End');
    await page.evaluate(async () => { const v = document.querySelector('video'); v.volume = 1; v.muted = false; v.currentTime = 0; await v.play(); });
    pass('Legacy settings retain original audio by default; enabling creates exactly one graph; keyboard/sliders work');
    for (const width of [1470, 1280, 1024, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 956 });
      const box = await settings().boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(await settings().evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: path.join(output, `audio-settings-${width}.png`), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1470, height: 956 }); await page.keyboard.press('Escape');
    pass('Settings fit 1470, 1280, 1024 and 390 pixel viewports without clipping');
    if (process.env.YYTV_AUDIO_UI_ONLY === '1') {
      await showControls(); await page.getByRole('button', { name: '网页全屏', exact: true }).click(); await openSettings();
      await expect.poll(() => settings().evaluate(element => Number(getComputedStyle(element.parentElement).opacity))).toBe(1);
      await page.screenshot({ path: path.join(output, 'audio-settings-fullscreen.png'), animations: 'disabled' });
      pass('Fullscreen settings are visually stable'); report.passed = true; return;
    }
    await expect.poll(async () => (await read()).last?.locked, { timeout: 45000 }).toBe(true);
    await expect.poll(async () => (await read()).last?.gainDb, { timeout: 4000 }).toBeGreaterThan(6);
    await page.waitForFunction(() => document.querySelector('video').currentTime > 33);
    const normal = await read(); report.normal = normal;
    await page.waitForFunction(() => document.querySelector('video').currentTime > 39);
    const quiet = await read(); report.quiet = quiet;
    expect(quiet.last.lufs).toBe(normal.last.lufs); expect(quiet.last.gainDb).toBeCloseTo(normal.last.gainDb, 3);
    expect(20 * Math.log10(normal.rms / quiet.rms)).toBeGreaterThan(18);
    pass('A near-full-scale spike during sampling does not veto compensation; fixed gain locks and a 20 dB quiet passage remains quiet');
    await seek(44.1); await page.waitForFunction(() => document.querySelector('video').currentTime > 44.6);
    // Meter reports arrive every 500 ms; synchronize with the actual guard
    // report rather than reading the last pre-insert message after a seek.
    await expect.poll(async () => (await read()).last?.protectionDb, { timeout: 1500, intervals: [50] }).toBeGreaterThan(10);
    const loud = await read(); report.loudInsert = loud;
    expect(loud.peak).toBeLessThanOrEqual(Math.pow(10, -1 / 20) + 0.001); expect(loud.last.protectionDb).toBeGreaterThan(10);
    expect(loud.last.lufs).toBe(normal.last.lufs);
    pass('A sudden loud insert activates attenuation-only protection without changing the fixed estimate');
    await seek(49); await expect.poll(async () => (await read()).last?.protectionDb, { timeout: 6000 }).toBeLessThan(0.3);
    const full = await read(); await page.evaluate(() => { document.querySelector('video').volume = 0.5; });
    await expect.poll(async () => (await read()).rms, { timeout: 3000 }).toBeLessThan(full.rms * 0.58);
    const half = await read(); expect(full.rms / half.rms).toBeGreaterThan(1.8);
    await page.evaluate(() => { document.querySelector('video').muted = true; });
    await expect.poll(async () => (await read()).peak).toBeLessThan(0.0001);
    await page.evaluate(() => { document.querySelector('video').muted = false; document.querySelector('video').volume = 0; });
    await expect.poll(async () => (await read()).peak).toBeLessThan(0.0001);
    await page.evaluate(() => { document.querySelector('video').volume = 1; });
    await expect.poll(async () => (await read()).rms).toBeGreaterThan(0.05);
    pass('Half-volume stays half, mute and zero-volume stay silent, and playback recovers');
    await openSettings();
    for (let i = 0; i < 3; i++) { await settings().getByRole('switch', { name: '启用局部音量均衡' }).click(); await settings().getByRole('switch', { name: '启用局部音量均衡' }).click(); }
    await page.keyboard.press('Escape'); expect((await read()).sourceCount).toBe(1);
    await page.evaluate(() => { window.__sameVideo = document.querySelector('video'); });
    await showControls(); await page.getByRole('button', { name: '网页全屏', exact: true }).click(); await openSettings();
    await expect(settings().getByRole('switch', { name: '启用局部音量均衡' })).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: path.join(output, 'audio-settings-fullscreen.png'), animations: 'disabled' }); await page.keyboard.press('Escape');
    await showControls(); await page.locator('.art-control-fullscreenWeb').click();
    // Actual end-of-media event exercises auto-next, not a synthetic dispatched event.
    await seek(89.5); await page.waitForURL(/index=1/);
    await page.waitForFunction(() => document.querySelector('video').readyState >= 3);
    expect(await page.evaluate(() => window.__sameVideo === document.querySelector('video'))).toBe(true);
    const next = await read(); expect(next.sourceCount).toBe(1); expect(next.nodes).toBe(1);
    await expect.poll(async () => (await read()).last?.locked).toBe(false);
    await expect.poll(async () => (await read()).rms).toBeGreaterThan(0.01);
    pass('Repeated toggles, fullscreen and natural auto-next keep the same video/source and reset only the episode estimate');
    await page.reload(); await page.waitForFunction(() => document.querySelector('video')?.readyState >= 3);
    await openSettings(); await expect(settings().getByRole('switch', { name: '启用局部音量均衡' })).toHaveAttribute('aria-checked', 'true');
    await expect(settings().getByRole('slider', { name: /^目标响度/ })).toHaveValue('-18');
    await expect(settings().getByRole('slider', { name: /^均衡强度/ })).toHaveValue('100');
    pass('Enable, target and strength persist after a page restart');
    await page.keyboard.press('Escape'); await page.locator('a[href="/"]').first().click();
    await page.waitForURL(origin + '/');
    expect(await page.evaluate(() => window.__audioQA.contexts.length)).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => window.__audioQA.contexts.every(c => c.state === 'closed'))).toBe(true);
    pass('Leaving playback closes the context and removes the processing graph');
    if (report.errors.length) throw Error(report.errors.join('; ')); report.passed = true;
  } finally {
    if (page && !report.passed) {
      await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
      report.failure = await page.evaluate(() => ({ url: location.href, text: document.body.innerText.slice(-3500), audio: window.__audioQA?.last, videos: [...document.querySelectorAll('video')].map(v => ({ time: v.currentTime, ready: v.readyState, paused: v.paused, muted: v.muted, error: v.error?.message })) })).catch(() => null);
    }
    await app?.close(); if (server) await new Promise(resolve => server.close(resolve));
    if (profile) await fs.rm(profile, { recursive: true, force: true });
    await fs.writeFile(path.join(output, 'audio-report.json'), JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
