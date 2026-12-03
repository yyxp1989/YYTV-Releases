const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const mode = process.argv[2] || 'navigation';
const origin = 'https://libretv.localhost';
const executablePath = process.env.YYTV_TEST_APP || path.resolve(__dirname, '../../dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const synopsis = '列车穿过蓝湾，旅人沿着潮水找到回家的路。';
const sources = ['蓝湾片库', '东岸收藏', '西岸频道与高清档案整理精选一号', '海岛放映室与蓝湾动画收藏频道'].map((name, index) => ({
  key: 'h-fixture-' + index, name, url: 'https://fixture-' + index + '.example.com/api',
}));
sources.push({
  key: 'short-fixture', name: '测试短剧', url: 'https://short.example.com/source',
  hg: { id: 'com.hghubx.huangguo', origin: 'https://short.example.com', name: '测试短剧', version: '1', apiVersion: '1',
    channels: [{ id: 'short', label: 'AI成人漫剧', kind: 'video' }] },
});

async function navigation(page, button) {
  await expect(button('短剧')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('热榜')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('热榜示例短剧', { exact: true })).toBeVisible();

  const picker = page.getByRole('group', { name: '榜单来源', exact: true });
  const sourceButton = name => picker.getByRole('button', { name, exact: true });
  const selected = async (source, title) => {
    await expect(sourceButton(source.name)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(title + ' · ' + source.name, { exact: true })).toBeVisible();
  };
  await button('影片').click();
  await expect(button('影片浏览榜')).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('combobox')).toHaveCount(0);
  await sourceButton(sources[1].name).click();
  await selected(sources[1], '蓝湾影片');
  await page.goBack();
  await selected(sources[0], '蓝湾影片');
  await page.goForward();
  await selected(sources[1], '蓝湾影片');

  await button('动漫').click();
  await selected(sources[0], '蓝湾动漫');
  await page.setViewportSize({ width: 470, height: 850 });
  await expect.poll(() => picker.evaluate(element =>
    element.scrollWidth > element.clientWidth &&
    element.getBoundingClientRect().right <= innerWidth &&
    new Set([...element.querySelectorAll('button')].map(button => button.offsetTop)).size === 1
  )).toBe(true);
  await sourceButton(sources[0].name).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(sourceButton(sources[3].name)).toBeFocused();
  await expect.poll(() => picker.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await page.keyboard.press('Space');
  await selected(sources[3], '蓝湾动漫');
}

async function cards(page, button) {
  await button('动漫').click();
  await button('片库').click();
  const card = page.locator('.adult-media-card').first();
  const description = card.getByText(synopsis, { exact: true });
  const detail = card.getByRole('button', { name: /查看详情/ });
  await page.mouse.move(0, 0);
  await expect(detail).toHaveAccessibleDescription(synopsis);
  await expect(description).toBeHidden();
  const height = await card.evaluate(element => element.offsetHeight);
  await card.locator('.adult-media-cover').hover();
  await expect(description).toBeVisible();
  assert.equal(await card.evaluate(element => element.offsetHeight), height);
  await page.mouse.move(0, 0);
  await expect(description).toBeHidden();
  await page.keyboard.press('Tab');
  await detail.focus();
  await expect(description).toBeVisible();
}

async function personal(page) {
  const h = id => page.getByRole('navigation', { name: '片库分类' }).getByRole('button', { name: id, exact: true });
  const card = name => page.locator('.adult-action-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const shortName = '热榜示例短剧', movieName = '蓝湾影片 · ' + sources[0].name;
  await card(shortName).locator('.adult-action-poster').hover();
  await card(shortName).getByRole('button', { name: '加入收藏', exact: true }).click();
  await expect(card(shortName).getByRole('button', { name: '取消收藏', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await h('影片').click();
  await card(movieName).getByRole('button', { name: /查看详情/ }).click();
  const details = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: movieName, exact: true }) });
  await details.getByRole('button', { name: '加入收藏', exact: true }).click();
  await details.getByRole('button', { name: '关闭', exact: true }).click();
  await h('收藏').click();
  const personal = page.getByRole('region', { name: 'H 收藏' });
  await expect(personal.getByRole('heading').first()).toHaveText(movieName);
  const refresh = personal.getByRole('button', { name: '刷新', exact: true });
  assert.equal((await refresh.boundingBox()).x, (await personal.boundingBox()).x);
  await refresh.click();
  await expect(personal.getByRole('status')).toHaveText('1 部短剧有新集');
  await expect(personal.getByRole('heading').first()).toHaveText(shortName);
  await expect(card(shortName).getByText('更新至 3 集')).toBeVisible();
  await personal.getByRole('button', { name: '影片', exact: true }).click();
  await expect(card(shortName)).toHaveCount(0);
  await expect(card(movieName)).toBeVisible();
  await personal.getByRole('button', { name: '全部', exact: true }).click();
  await expect(card(shortName)).toBeVisible();
  if (process.env.YYTV_H_TEST_OUTPUT) {
    const dir = process.env.YYTV_H_TEST_OUTPUT;
    await fs.mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, 'favorites.png') });
    await page.setViewportSize({ width: 470, height: 820 });
    await expect(h('观看历史')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(dir, 'favorites-narrow.png') });
    await page.setViewportSize({ width: 1200, height: 900 });
  }

  for (const [type, source, title] of [['short', sources.at(-1), shortName], ['movie', sources[0], movieName],
    ['anime', sources[0], '蓝湾动漫 · ' + sources[0].name]]) {
    const sp = new URLSearchParams({ source: source.key, sourceUrl: source.url, id: type === 'short' ? 'hot' : 'fixture',
      title, kind: 'adult', hSection: type, auto: '0', index: '0', returnTo: '/adult?view=history' });
    await page.goto(origin + '/watch?' + sp);
    const rail = page.getByRole('group', { name: 'H 播放工具' });
    const favorite = rail.getByRole('button', { name: type === 'anime' ? '加入收藏' : '取消收藏', exact: true });
    try { await expect(favorite).toBeEnabled(); }
    catch (error) {
      console.error('H playback fixture:', type, await page.locator('body').innerText(), await rail.count());
      throw error;
    }
    if (type === 'anime') {
      await favorite.click();
      await expect(rail.getByRole('button', { name: '取消收藏' })).toHaveAttribute('aria-pressed', 'true');
    }
    await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.75);
    await page.locator('video').evaluate(async video => {
      const seeked = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
      video.currentTime = 5;
      await seeked;
      video.pause();
    });
    await page.getByRole('button', { name: '返回 H' }).click();
    await expect(page.getByRole('region', { name: 'H 观看历史' })).toBeVisible();
    await expect(card(title)).toContainText(/已看 (4[0-9]|5[0-9])%/);
  }
  const history = page.getByRole('region', { name: 'H 观看历史' });
  await history.getByRole('button', { name: '短剧', exact: true }).click();
  await expect(history.getByRole('heading')).toHaveCount(1);
  await card(shortName).getByRole('button', { name: /继续观看/ }).click();
  await page.waitForURL('**/watch?**');
  await page.waitForFunction(() => document.querySelector('video')?.currentTime >= 4.75);
  await page.getByRole('button', { name: '返回 H' }).click();
  await expect(history.getByRole('button', { name: '短剧', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await card(shortName).locator('.adult-action-poster').hover();
  await card(shortName).getByRole('button', { name: '移除记录' }).click();
  await expect(history.getByText('该分类暂无记录')).toBeVisible();
  await h('收藏').click();
  await expect(card(shortName)).toBeVisible();
}

(async () => {
  assert.ok(['navigation', 'cards', 'personal'].includes(mode), 'Choose navigation, cards or personal');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-h-page-'));
  let app, media;
  try {
    let mediaOrigin;
    if (mode === 'personal') {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=256x144:rate=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-g', '48', '-c:a', 'aac', '-hls_time', '2', '-hls_list_size', '0', '-hls_segment_filename',
        path.join(profile, 'part%02d.ts'), '-f', 'hls', path.join(profile, 'index.m3u8')]);
      media = http.createServer(async (request, response) => {
        const name = path.basename(new URL(request.url, 'http://localhost').pathname);
        if (name !== 'index.m3u8' && !/^part\d{2}\.ts$/.test(name)) { response.writeHead(404).end(); return; }
        const body = await fs.readFile(path.join(profile, name));
        response.writeHead(200, { 'Content-Type': name.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl',
          'Access-Control-Allow-Origin': '*', 'Content-Length': body.length });
        response.end(body);
      });
      await new Promise(resolve => media.listen(0, '127.0.0.1', resolve));
      mediaOrigin = 'http://127.0.0.1:' + media.address().port;
    }
    const env = { ...process.env, LIBRETV_DESKTOP_DATA_DIR: profile };
    for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH']) delete env[key];
    app = await _electron.launch({ executablePath, env, timeout: 60000 });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForURL(origin + '/**');
    await page.waitForFunction(async () => (await fetch('/api/status').then(response => response.json())).verified);
    await page.addInitScript(({ origin, sources }) => {
      if (location.origin !== origin || localStorage.getItem('h-smoke-seeded')) return;
      const settings = JSON.parse(localStorage.getItem('libretv-settings') || '{"version":7}');
      const categories = [{ typeId: '31', name: '日本无码', kind: 'adult' }, { typeId: '32', name: '里番动漫', kind: 'adult' }];
      const sourceChecks = Object.fromEntries(sources.filter(source => !source.hg).map(source => [source.key, {
        fingerprint: JSON.stringify([source.url, '', null]), categories, status: 'playable',
        ms: 12, checkedAt: Date.now(), categoryEvidence: 'catalog',
      }]));
      settings.state = { ...settings.state, adultPageEnabled: true, customAPIs: sources, sourceChecks, selectedKeys: sources.map(source => source.key) };
      localStorage.setItem('libretv-settings', JSON.stringify(settings));
      localStorage.setItem('h-smoke-seeded', '1');
    }, { origin, sources });
    await page.addInitScript(({ synopsis, mode, mediaOrigin }) => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname === '/api/hg/ranks') {
          const { source, kind } = JSON.parse(init.body);
          return Promise.resolve(Response.json(kind === 'hot' ? [{
            item: { vodId: 'hot', name: '热榜示例短剧', typeName: 'AI成人漫剧', sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, isAdult: true, hgMetadata: { tags: [], availableEpisodes: 2 } },
            position: 1, metricValue: 80,
          }] : []));
        }
        if (mode === 'personal' && url.pathname === '/api/detail' && url.searchParams.get('kind') === 'adult') {
          const section = url.searchParams.get('hSection');
          const source = JSON.parse(url.searchParams.get('source'));
          const count = section === 'short' ? url.searchParams.has('fresh') ? 3 : 2 : 1;
          const titles = { short: '热榜示例短剧', movie: '蓝湾影片 · ' + source.name, anime: '蓝湾动漫 · ' + source.name };
          const types = { short: 'AI成人漫剧', movie: '日本无码', anime: '里番动漫' };
          return Promise.resolve(Response.json({
            episodes: Array.from({ length: count }, (_, i) => mediaOrigin + '/episode-' + (i + 1) + '/index.m3u8'),
            episodeLabels: Array.from({ length: count }, (_, i) => '第 ' + (i + 1) + ' 集'),
            videoInfo: { title: titles[section], typeName: types[section], typeId: section === 'movie' ? '31' : '32',
              sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, isAdult: true },
          }));
        }
        if (url.pathname !== '/api/search') return original(input, init);
        const { hSection, sources = [] } = JSON.parse(init?.body || '{}');
        if (hSection !== 'movie' && hSection !== 'anime') return Promise.resolve(Response.json({ list: [], failures: [] }));
        const movie = hSection === 'movie';
        const list = sources.map(source => ({
          vodId: 'fixture', name: (movie ? '蓝湾影片' : '蓝湾动漫') + ' · ' + source.name,
          hSection, typeName: movie ? '日本无码' : '里番动漫', typeId: movie ? '31' : '32', isAdult: true,
          desc: synopsis, cmsMetadata: { views: 51 }, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
        }));
        return Promise.resolve(Response.json({ list, failures: [], hasMore: false }));
      };
    }, { synopsis, mode, mediaOrigin });
    await page.reload();
    await page.getByRole('link', { name: 'H', exact: true }).click();
    await page.setViewportSize({ width: 1200, height: 900 });
    const button = name => page.getByRole('button', { name, exact: true });
    if (mode === 'personal') await personal(page);
    else await (mode === 'cards' ? cards : navigation)(page, button);
    assert.deepEqual(errors, []);
    console.log('PASS H ' + mode);
  } finally {
    await app?.close().catch(() => {});
    media?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
