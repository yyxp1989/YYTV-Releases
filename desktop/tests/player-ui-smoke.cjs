// Isolated packaged-App regression: original generated media, controlled source responses.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const http = require('node:http');
const { createCipheriv, randomBytes } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const mode = process.argv[2] || 'controls';
if (!['controls', 'episodes', 'following', 'resume', 'auto-source', 'download-repair'].includes(mode)) {
  throw new Error('Choose controls, episodes, following, resume, auto-source or download-repair');
}
const output = path.resolve(process.env.YYTV_PLAYER_TEST_OUTPUT || path.join(root, '.desktop/verification/player-ui', mode));
const appPath = process.env.YYTV_TEST_APP || path.join(root, 'dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const origin = 'https://libretv.localhost', title = 'YYTV 播放回归测试';
const resumeTitle = 'YYTV 暂停续播回归';
const source = { key: 'player-fixture', name: '播放验收来源', url: 'https://player-fixture.example/api' };
const movieTitle = '空枪';
const movieSources = [
  { ...source, name: '验收优先源', preferred: true },
  { key: 'movie-backup', name: '验收备用源', url: 'https://movie-backup.example/api' },
  { key: 'movie-gold', name: '金鹰资源（夹具）', url: 'https://movie-gold.example/api' },
];
const episodes = [];
const resultItem = { sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, vodId: 'fixture', name: title, year: '2026', typeName: '国产剧' };
const detail = { episodes, episodeLabels: ['第01集', '第02集', '第03集'], videoInfo: { sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, title, typeName: '国产剧', year: '2026', remarks: '更新至第03集', totalEpisodes: 20 } };
const report = { mode, checks: [], errors: [], normalProfileModified: false, media: 'Self-generated test pattern and tone; source API responses are fixtures.' };
let app, page, profile, releaseBuffer, releaseExpiredSegment, server;
const pass = name => { report.checks.push(name); console.log('PASS ' + name); };
const clock = () => page.evaluate(() => { const v = document.querySelector('video'); return { time: v.currentTime, duration: v.duration, rate: v.playbackRate, paused: v.paused, ready: v.readyState, buffered: Array.from({ length: v.buffered.length }, (_, i) => [v.buffered.start(i), v.buffered.end(i)]) }; });
const showControls = async () => { const box = await page.locator('video').boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height - 30); };
const rateButton = () => page.getByRole('button', { name: '播放速度', exact: true });
const rateMenu = () => page.getByRole('dialog', { name: '播放速度', exact: true });
const speed = async value => { await showControls(); await rateButton().click(); await rateMenu().getByRole('radio', { name: `${value}×`, exact: true }).click(); await expect.poll(async () => (await clock()).rate).toBe(value); };

(async () => {
  await fs.mkdir(output, { recursive: true });
  const assets = path.join(output, 'media'); await fs.mkdir(assets, { recursive: true });
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '72', '-keyint_min', '72', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '64k', '-hls_time', '3', '-hls_list_size', '0', '-hls_segment_filename', path.join(assets, 'part%02d.ts'), '-f', 'hls', path.join(assets, 'index.m3u8')]);
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-player-regression-'));
  const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'GH_TOKEN', 'GITHUB_TOKEN', 'LIBRETV_DESKTOP_APP_DATA_DIR']) delete env[key];
  const blocked = new Promise(resolve => { releaseBuffer = resolve; }); let releaseSecond = false;
  const staleSegment = new Promise(resolve => { releaseExpiredSegment = resolve; });
  let staleSegmentWaiting = false, staleSegmentRejected = false, refreshedManifest = false;
  const key = randomBytes(16), iv = Buffer.alloc(16, 1), receipts = new Map();
  try {
    server = http.createServer(async (request, response) => {
      try {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname, file = path.basename(pathname);
        if (pathname.startsWith('/download-repair/')) {
          const requestKey = pathname;
          receipts.set(requestKey, (receipts.get(requestKey) || 0) + 1);
          let body;
          if (file === 'key.bin') body = key;
          else if (file === 'index.m3u8') {
            const manifest = await fs.readFile(path.join(assets, file), 'utf8');
            body = Buffer.from(manifest.replace('#EXTINF:', `#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x${iv.toString('hex')}\n#EXTINF:`));
          } else {
            const part = await fs.readFile(path.join(assets, file));
            const cipher = createCipheriv('aes-128-cbc', key, iv);
            body = Buffer.concat([cipher.update(part), cipher.final()]);
            if (file === 'part02.ts' && receipts.get(requestKey) === 1) body = body.subarray(0, 121);
          }
          response.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Length': body.length });
          response.end(body);
          return;
        }
        if (pathname.includes('episode-2') && /^part0[2-9]\.ts$/.test(file) && !releaseSecond) await blocked;
        if (pathname.startsWith('/resume-expired/') && /^part\d{2}\.ts$/.test(file) && Number(file.slice(4, 6)) >= 3) {
          staleSegmentWaiting = true;
          await staleSegment;
          response.writeHead(403, { 'Access-Control-Allow-Origin': '*' }); response.end();
          staleSegmentRejected = true;
          return;
        }
        if (pathname === '/resume-fresh/index.m3u8') refreshedManifest = true;
        const body = await fs.readFile(path.join(assets, file));
        response.writeHead(200, { 'Content-Type': file.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl', 'Access-Control-Allow-Origin': '*', 'Content-Length': body.length }); response.end(body);
      } catch { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    episodes.push(...[1, 2, 3].map(n => `http://127.0.0.1:${server.address().port}/episode-${n}/index.m3u8`));
    app = await _electron.launch({ executablePath: appPath, env, timeout: 60000 }); page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.hide(); w.webContents.setBackgroundThrottling(false); });
    page.on('pageerror', error => report.errors.push(error.message));
    report.mediaRequests = [];
    page.on('request', request => { if (/player-fixture|\/api\/detail/.test(request.url())) report.mediaRequests.push(request.url()); });
    const mediaOrigin = `http://127.0.0.1:${server.address().port}`;
    await page.addInitScript(({ detail, resultItem, mediaOrigin, resumeTitle, movieTitle, movieSources, mode }) => {
      window.__resumeRequests = { fresh: 0, search: 0 };
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.href);
        if (mode === 'auto-source') {
          const items = movieSources.map(source => ({ sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
            vodId: source.key, name: movieTitle, year: '2026', typeName: '剧情片' }));
          if (url.pathname === '/api/search/actor') return Response.json({ items: [] });
          if (url.pathname === '/api/search') {
            const { includeBackups, sources } = JSON.parse(init.body);
            const visible = (includeBackups ? items : items.slice(0, 2)).filter(row => sources.some(source => source.key === row.sourceKey));
            const result = { list: visible, failures: [] };
            return url.searchParams.has('stream') ? new Response(JSON.stringify({ type: 'done', ...result })) : Response.json(result);
          }
          if (url.pathname === '/api/detail') {
            const id = url.searchParams.get('id');
            const source = items.find(row => row.vodId === id) || items[0];
            const media = mediaOrigin + '/movie-' + id + '/index.m3u8';
            const empty = id === 'empty' || (location.pathname === '/' && location.search.includes('empty=1') && id !== 'movie-gold');
            return Response.json({ episodes: empty ? [] : id === 'movie-gold' ? [media + '?pv=1', media] : [media],
              episodeLabels: empty ? [] : id === 'movie-gold' ? ['预告', '正片'] : ['高清'],
              videoInfo: { ...source, title: movieTitle } });
          }
          if (url.pathname === '/api/playback/probe') {
            const { url: reference } = JSON.parse(init.body);
            const playable = reference.includes('/movie-movie-gold/') && !reference.includes('?pv=');
            return Response.json({ playable, height: playable ? 720 : undefined, latencyMs: 20 });
          }
        }
        if (url.pathname === '/api/detail' && url.searchParams.get('id') === 'resume-fixture') {
          const fresh = url.searchParams.get('fresh') === '1';
          if (fresh) window.__resumeRequests.fresh++;
          const episode = `${mediaOrigin}/resume-${fresh ? 'fresh' : 'expired'}/index.m3u8`;
          return Response.json({ ...detail, episodes: [episode], episodeLabels: ['第01集'] });
        }
        if (url.pathname === '/api/detail') return Response.json(detail);
        if (url.pathname === '/api/search') {
          const resumeSearch = JSON.parse(init?.body || '{}').wd === resumeTitle;
          if (resumeSearch) window.__resumeRequests.search++;
          return Response.json({ list: resumeSearch ? [] : [resultItem], failures: [] });
        }
        if (url.pathname === '/api/follow/episodes') return Response.json({ totalEpisodes: 20, source: 'douban' });
        return original(input, init);
      };
      // Use real HLS requests against the fixture without weakening the production proxy's SSRF checks.
      const open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, input, ...args) {
        const url = new URL(input, location.href);
        const upstream = url.origin === location.origin && url.pathname === '/api/proxy' ? url.searchParams.get('url') : null;
        return open.call(this, method, upstream && (upstream.startsWith(`${mediaOrigin}/resume-`) || upstream.startsWith(`${mediaOrigin}/movie-`)) ? upstream : input, ...args);
      };
    }, { detail, resultItem, mediaOrigin, resumeTitle, movieTitle, movieSources, mode });
    await page.waitForURL(origin + '/**', { timeout: 60000 });
    await page.waitForFunction(async () => (await fetch('/api/status').then(r => r.json())).verified);
    await page.evaluate(({ sources, kind }) => {
      window.dispatchEvent(new Event('beforeunload'));
      const before = JSON.parse(localStorage.getItem('libretv-settings') || '{}');
      before.state = {
        ...before.state,
        customAPIs: sources,
        selectedKeys: sources.map(source => source.key),
        vodSourceTags: { names: [], assignments: Object.fromEntries(sources.map(source => [source.url, kind])) },
        autoplayNext: true,
        adFilter: false,
      };
      localStorage.setItem('libretv-settings', JSON.stringify(before));
      localStorage.setItem('libretv-video-cache-settings', JSON.stringify({ enabled: false }));
    }, { sources: mode === 'auto-source' ? movieSources : [source], kind: mode === 'auto-source' ? 'movie' : 'tv' });
    const watch = origin + '/watch?' + new URLSearchParams({ source: source.key, sourceUrl: source.url, id: 'fixture', title, kind: 'tv', year: '2026', index: '0', auto: '0' });
    if (!['resume', 'auto-source', 'download-repair'].includes(mode)) {
      await page.goto(watch);
      await page.waitForFunction(() => { const v = document.querySelector('video'); if (v) v.muted = true; return v?.videoWidth > 0 && v?.readyState >= 3; }, {}, { timeout: 30000 });
    }
    if (mode === 'auto-source') {
      const waitForGold = async () => {
        await page.waitForURL(/\/watch\?.*source=movie-gold/);
        await page.waitForFunction(() => {
          const video = document.querySelector('video');
          if (video) video.muted = true;
          return video?.videoWidth > 0 && video.currentTime > 0.2;
        }, {}, { timeout: 20000 });
        expect(new URL(page.url()).searchParams.get('index')).toBe('1');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      };
      const goFromSearch = async (empty = false) => {
        await page.goto(origin + '/?kind=movie&s=' + encodeURIComponent(movieTitle) + (empty ? '&empty=1' : ''));
        await page.getByRole('button', { name: movieTitle + '，自动优选播放' }).click();
        await page.getByRole('button', { name: '播放正片', exact: true }).click();
        await waitForGold();
      };
      await goFromSearch();
      pass('Initial movie playback discovers the omitted source after preferred and known backup media fail');
      await goFromSearch(true);
      pass('The detail dialog checks remaining sources when the initial candidates have empty directories');
      const saved = new URL(watch);
      for (const [key, value] of Object.entries({ kind: 'movie', id: 'empty', title: movieTitle, auto: '1' })) saved.searchParams.set(key, value);
      await page.goto(saved.href);
      await waitForGold();
      pass('The player recovers automatically from a successful but empty directory response');
    }
    if (mode === 'download-repair') {
      await page.reload();
      const titles = ['电影验收一', '电影验收二'];
      const destinations = titles.map(title => path.join(profile, `${title}.mp4`));
      await app.evaluate(({ dialog }, destinations) => {
        let index = 0;
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: destinations[index++] });
      }, destinations);
      await page.evaluate(({ mediaOrigin, titles }) => {
        titles.forEach((title, index) => window.dispatchEvent(new CustomEvent('libretv:add-download', {
          detail: { title, url: `${mediaOrigin}/download-repair/${index}/index.m3u8`, format: 'MP4' },
        })));
      }, { mediaOrigin, titles });
      await page.getByRole('button', { name: /^下载管理/ }).click();
      await expect(page.getByText('MP4 · 已完成', { exact: true })).toHaveCount(2, { timeout: 20000 });
      for (const [index, destination] of destinations.entries()) {
        expect(receipts.get(`/download-repair/${index}/part02.ts`)).toBe(2);
        const result = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', destination], { encoding: 'utf8' }));
        expect(result.streams.some(stream => stream.codec_type === 'video')).toBe(true);
      }
      pass('Concurrent downloads retry only their short AES segment and save both playable MP4 files');
    }
    if (mode === 'controls') {
      await speed(1.5);
      await expect(rateButton()).toHaveText('1.5×');
      await showControls(); await page.getByRole('button', { name: '播放设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '播放设置', exact: true });
      await expect(settings.getByText('画面比例', { exact: true })).toBeVisible();
      await expect(settings.getByText('播放速度', { exact: true })).toHaveCount(0); await page.keyboard.press('Escape');
      pass('Speed is beside episodes, opens a compact picker, applies immediately and is absent from Settings');

      for (const width of [1470, 1280, 1024, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 956 });
        await showControls(); await rateButton().click(); await expect(rateMenu()).toBeVisible();
        const box = await rateMenu().boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        const frame = await page.locator('.yytv-player').boundingBox();
        for (const control of ['rate', 'episodes', 'sources', 'picture-in-picture', 'fullscreen']) {
          const bounds = await page.locator(`.art-control-${control}`).boundingBox();
          expect(bounds.x).toBeGreaterThanOrEqual(frame.x); expect(bounds.x + bounds.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
        }
        await page.screenshot({ path: path.join(output, `speed-${width}.png`) });
        await page.keyboard.press('Escape'); await expect(rateMenu()).toHaveCount(0);
      }
      pass('Speed picker and controls fit 1470, 1280, 1024 and 390 pixel viewports; Escape closes it');
      await page.setViewportSize({ width: 1470, height: 956 }); await showControls();
      await page.evaluate(() => { window.__originalVideo = document.querySelector('video'); });
      await page.getByRole('button', { name: '网页全屏', exact: true }).click();
      await speed(2); await showControls(); await rateButton().click();
      await expect(rateMenu().getByRole('radio', { name: '2×', exact: true })).toHaveAttribute('aria-checked', 'true');
      await page.screenshot({ path: path.join(output, 'speed-fullscreen.png') }); await page.keyboard.press('Escape');
      await showControls(); await page.locator('.art-control-fullscreenWeb').click();
      expect(await page.evaluate(() => window.__originalVideo === document.querySelector('video'))).toBe(true);
      pass('Fullscreen uses the same picker, selected state and video element');
    }
    if (mode === 'episodes') {
      await speed(1.5);
      // Natural media completion, not a synthetic ended event, runs the production auto-next path.
      await page.waitForFunction(() => { const v = document.querySelector('video'); return v.buffered.length && v.buffered.end(v.buffered.length - 1) >= v.duration - 0.1; });
      await page.evaluate(async () => { const v = document.querySelector('video'); v.currentTime = v.duration - 0.6; await v.play(); });
      await page.waitForURL(/index=1/);
      await page.waitForFunction(() => { const v = document.querySelector('video'); return v.readyState >= 2 && v.currentTime < 5 && v.buffered.length && v.buffered.end(0) < 10; });
      expect((await clock()).rate).toBe(1); await expect(rateButton()).toHaveText('1.5×');
      releaseSecond = true; releaseBuffer();
      await expect.poll(async () => (await clock()).rate, { timeout: 20000 }).toBe(1.5);
      report.afterAutoNext = await clock();
      pass('Natural auto-next retains 1.5× preference, starts at 1× with less than 10 seconds, then restores it after buffering');
      await page.keyboard.press('Alt+ArrowRight');
      await page.waitForURL(/index=2/); await expect.poll(async () => (await clock()).rate).toBe(1.5);
      pass('Manual episode switching also retains the selected speed');
    }
    if (mode === 'following') {
      await page.locator('.watch-tools .follow-button').click();
      await expect(page.locator('.watch-tools .follow-button')).toHaveAttribute('aria-pressed', 'true');
      await page.locator('.watch-tools .follow-nav').click();
      await page.getByRole('tab', { name: /^剧集/ }).click();
      await page.locator('.following-card-cover').click();
      await expect(page.getByRole('dialog', { name: `${title} 详情`, exact: true })).toBeVisible();
      await page.locator('summary').filter({ hasText: /^播放来源/ }).click();
      await page.getByRole('combobox', { name: '播放来源', exact: true }).selectOption(`${source.key}:fixture`);
      await page.getByRole('button', { name: '开始播放', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
      pass('Playback from a nested Following detail closes both overlays and releases body scrolling, including on the same /watch route');
    }
    if (mode === 'resume') {
      const resume = new URL(watch);
      resume.searchParams.set('id', 'resume-fixture'); resume.searchParams.set('auto', '1');
      resume.searchParams.set('title', resumeTitle);
      await page.goto(resume.href);
      await page.waitForFunction(() => {
        const video = document.querySelector('video');
        if (video) video.muted = true;
        return video?.currentTime > 3 && !video.paused;
      });
      await expect.poll(() => staleSegmentWaiting).toBe(true);
      const pausedAt = await page.evaluate(() => {
        const video = document.querySelector('video');
        window.__originalVideo = video;
        window.__originalMedia = video.currentSrc;
        video.pause();
        const now = Date.now.bind(Date);
        Date.now = () => now() + 60 * 60 * 1000;
        return video.currentTime;
      });
      releaseExpiredSegment();
      await expect.poll(() => staleSegmentRejected).toBe(true);
      await page.waitForTimeout(1200);
      await page.waitForFunction(() => document.querySelector('video').paused);
      expect(await page.evaluate(() => window.__resumeRequests)).toEqual({ fresh: 0, search: 0 });
      await page.evaluate(() => { void document.querySelector('video').play().catch(() => {}); });
      await expect.poll(() => refreshedManifest, { timeout: 25000 }).toBe(true);
      await page.waitForFunction(() => {
        const video = document.querySelector('video');
        return video.currentSrc !== window.__originalMedia && !video.paused && !video.seeking && video.readyState >= 3;
      });
      expect((await clock()).time).toBeGreaterThan(pausedAt - 0.5);
      await page.waitForFunction(position => {
        const video = document.querySelector('video');
        return video === window.__originalVideo && !video.paused && video.currentTime >= position + 1;
      }, pausedAt);
      expect(await page.evaluate(() => window.__resumeRequests)).toEqual({ fresh: 1, search: 0 });
      expect(new URL(page.url()).searchParams.get('source')).toBe(source.key);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      pass('After an hour-long pause (simulated clock) and real HTTP 403, refreshes the original source and resumes at the saved position without searching');
    }
    if (report.errors.length) throw new Error('Renderer errors: ' + report.errors.join('; '));
    report.passed = true;
  } finally {
    if (page && !report.passed) {
      await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
      report.failureState = await page.evaluate(() => ({ url: location.href, text: document.body.innerText.slice(-5000), videos: [...document.querySelectorAll('video')].map(v => ({ src: v.src, currentSrc: v.currentSrc, width: v.videoWidth, ready: v.readyState, error: v.error?.message })) })).catch(() => null);
    }
    releaseBuffer?.(); releaseExpiredSegment?.(); await app?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    if (profile) await fs.rm(profile, { recursive: true, force: true });
    await fs.writeFile(path.join(output, 'player-ui-report.json'), JSON.stringify(report, null, 2));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
