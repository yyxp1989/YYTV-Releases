const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');

const mode = process.argv[2] || 'navigation';
const origin = 'https://libretv.localhost';
const executablePath = process.env.YYTV_TEST_APP || path.resolve(__dirname, '../../dist/mac-arm64/YYTV.app/Contents/MacOS/YYTV');
const synopsis = '列车穿过蓝湾，旅人沿着潮水找到回家的路。';
const expiredHgCover = '/api/hg/cover?ref=oldCover.' + '0'.repeat(64);
const sources = ['蓝湾片库', '东岸收藏', '西岸频道与高清档案整理精选一号', '海岛放映室与蓝湾动画收藏频道'].map((name, index) => ({
  key: 'h-fixture-' + index, name, url: 'https://fixture-' + index + '.example.com/api',
}));
sources.push({
  key: 'short-fixture', name: '测试短剧', url: 'https://short.example.com/source',
  hg: { id: 'com.hghubx.huangguo', origin: 'https://short.example.com', name: '测试短剧', version: '1', apiVersion: '1',
    channels: [{ id: 'short', label: 'AI成人漫剧', kind: 'video' }] },
});

const sourceRank = page => page.locator('.adult-source-rank-disclosure > summary');
const libraryTab = (page, name) => page.getByRole('group', { name: '片库匹配分类' }).getByRole('button', { name, exact: true });
async function openSourceRank(page, button, name) {
  if (!(await button(name).isVisible())) await sourceRank(page).click();
  await button(name).click();
}

async function navigation(page, button) {
  await expect(button('短剧')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('热榜')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('热榜示例短剧', { exact: true })).toBeVisible();

  const picker = page.getByRole('group', { name: '榜单来源', exact: true });
  const sourceButton = name => picker.getByRole('button', { name, exact: true });
  const selected = async (source, title) => {
    await expect(sourceButton(source.name)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('heading', { name: title + ' · ' + source.name, exact: true })).toBeVisible();
  };
  await button('影片').click();
  await expect(button('JavDB 周榜')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('影片浏览榜')).toBeHidden();
  await expect(page.getByText('JavDB 有码榜 · 周榜 · 高评价', { exact: true })).toBeVisible();
  await expect(page.locator('[data-rank="3"]').getByRole('heading', { name: '榜单影片', exact: true })).toBeVisible();
  await expect(page.locator('[data-rank="9"]').getByRole('heading', { name: '补查匹配影片', exact: true })).toBeVisible();
  await expect(page.locator('[data-rank="5"]').getByRole('heading', { name: '由番号补齐的榜单片目' })).toBeVisible();
  await expect(page.locator('[data-rank="10"]').getByRole('heading', { name: '仅榜单命中屏蔽' })).toBeVisible();
  await expect(page.locator('[data-rank="11"]').getByRole('heading', { name: '完整封面屏蔽样例' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查找片源', exact: true })).toHaveCount(0);
  await expect(page.getByText('片源待匹配')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__rankSourceSearches), []);
  await expect.poll(() => page.evaluate(() => window.__rankMetadataRequests.includes('/v/verified'))).toBe(true);
  await button('片库').click();
  await libraryTab(page, '全部').click();
  const lookup = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: '补查匹配影片', exact: true }) });
  await expect(lookup.getByText('番号 XY-998', { exact: true })).toBeVisible();
  await expect(lookup.getByText('片源待匹配')).toBeVisible();
  await lookup.getByRole('button', { name: '查找片源', exact: true }).click();
  await expect(lookup.getByRole('button', { name: /查看详情/ })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.__rankSourceSearches), ['XY-998']);
  await page.reload();
  await expect(lookup.getByRole('button', { name: /查看详情/ })).toBeVisible();
  await expect(lookup.getByText('番号 XY-998', { exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.__rankSourceSearches), []);
  await lookup.getByRole('button', { name: '重新查找', exact: true }).click();
  await expect(lookup.getByRole('button', { name: '重新查找', exact: true })).toBeEnabled();
  assert.deepEqual(await page.evaluate(() => window.__rankSourceSearches), ['XY-998']);
  for (const [label, origin, period] of [
    ['JavDB 日榜', 'JavDB 有码榜', '日榜'], ['JavDB 月榜', 'JavDB 有码榜', '月榜'],
  ]) {
    await button(label).click();
    await expect(button(label)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(origin + ' · ' + period + ' · 高评价', { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: /^FC2\s.*榜$/ })).toHaveCount(0);
  await openSourceRank(page, button, '影片浏览榜');
  await expect(button('影片浏览榜')).toBeHidden();
  await expect(picker.getByRole('combobox')).toHaveCount(0);
  await sourceButton(sources[1].name).click();
  await selected(sources[1], '蓝湾影片');
  await page.goBack();
  await selected(sources[0], '蓝湾影片');
  await page.goForward();
  await selected(sources[1], '蓝湾影片');

  await button('动漫').click();
  await expect(button('JavDB 动漫')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('DLsite 7 天热榜')).toHaveCount(0);
  await expect(button('近期发行')).toHaveCount(0);
  const animeRankCard = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: '榜单动漫', exact: true }) });
  await expect(animeRankCard).toBeVisible();
  assert.equal(await page.evaluate(() => window.__rankMetadataRequests.includes('AN-123')), false);
  await animeRankCard.locator('.adult-action-poster').hover();
  await animeRankCard.getByRole('button', { name: '加入补全队列' }).click();
  await expect(page.getByRole('heading', { name: '核实动漫', exact: true })).toBeVisible();
  await button('片库').click();
  await libraryTab(page, '全部').click();
  const animeCard = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: '核实动漫', exact: true }) });
  await expect(animeCard.getByText('番号 AN-123', { exact: true })).toBeVisible();
  await expect(animeCard.getByText('制作公司 · 核实片商', { exact: true })).toBeVisible();
  await expect(animeCard.getByText('系列 · 核实系列', { exact: true })).toBeVisible();
  await expect(animeCard.getByText('28 分钟', { exact: true })).toBeVisible();
  await expect(animeCard.getByTitle('JavDB 评分')).toHaveText('8.5');
  await openSourceRank(page, button, '动漫浏览榜');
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

  const tabs = page.getByRole('navigation', { name: '片库分类', exact: true });
  const rapidSwitch = names => tabs.evaluate((nav, labels) => {
    const buttons = Array.from(nav.querySelectorAll('button'));
    for (const label of labels) buttons.find(item => item.textContent === label).click();
  }, names);
  await rapidSwitch(['影片', '动漫']);
  await expect(tabs.getByRole('button', { name: '动漫', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(tabs.getByRole('button', { name: '影片', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await tabs.getByRole('button', { name: '收藏', exact: true }).click();
  await rapidSwitch(['观看历史', '收藏']);
  await expect(tabs.getByRole('button', { name: '收藏', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(tabs.getByRole('button', { name: '观看历史', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('libretv-settings'));
    settings.state.customAPIs = [];
    settings.state.selectedKeys = [];
    localStorage.setItem('libretv-settings', JSON.stringify(settings));
  });
  await page.goto(origin + '/adult?section=movie&rank=javdb');
  await expect(page.locator('[data-rank="3"]').getByRole('heading', { name: '榜单影片', exact: true })).toBeVisible();
  await expect(page.locator('[data-rank="3"]').getByText('暂无可播片源')).toHaveCount(0);
}

async function javDbNoAccount(page, button, backgroundLogin) {
  const response = await backgroundLogin;
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.json(), { configured: false });
  await expect(page.getByRole('dialog', { name: '访问验证' })).toHaveCount(0);
  await button('影片').click();
  await expect(page.getByText('尚未添加 JavDB 账号', { exact: true })).toBeVisible();
  await expect(page.getByText('登录 JavDB 后查看榜单', { exact: true })).toBeVisible();
  await button('登录 JavDB').click();
  const prompt = page.getByRole('dialog', { name: '登录 APP-API 后继续' });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole('button', { name: '稍后', exact: true })).toHaveCount(0);
  await prompt.getByRole('button', { name: '关闭登录提示', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '访问验证' })).toHaveCount(0);
}

async function javDbAccountState(page, button) {
  await button('影片').click();
  const notice = page.getByText('尚未添加 JavDB 账号', { exact: true });
  await expect(notice).toBeVisible();
  await page.locator('.adult-catalog-actions').getByRole('button', { name: '设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'H 设置' });
  await settings.getByRole('tab', { name: 'JAVDB账号管理' }).click();
  const register = settings.getByRole('link', { name: '注册账号' });
  await expect(register).toHaveAttribute('href', 'https://javdb.com/users/new');
  await expect(register).toHaveAttribute('target', '_blank');
  const addAccount = async username => {
    await settings.getByRole('button', { name: '添加账号', exact: true }).click();
    const add = page.getByRole('dialog', { name: '添加 JavDB 账号' });
    await add.getByPlaceholder('JavDB 用户名或邮箱').fill(username);
    await add.getByPlaceholder('JavDB 密码').fill('fixture-password');
    await add.getByPlaceholder('输入图片中的字符').fill('ok');
    await add.getByRole('button', { name: '确认添加并登录' }).click();
    await expect(add).toHaveCount(0);
  };
  const firstUser = 'first-fixture-user';
  const secondUser = 'long-account-name-for-the-narrow-window@example.test';
  assert.deepEqual(await page.evaluate(() => window.__javDbSignIns), []);
  await addAccount(firstUser);
  const row = username => settings.getByRole('listitem').filter({ has: page.getByText(username, { exact: true }) });
  const active = row => row.locator('.javdb-account-dot.is-on');
  await expect(active(row(firstUser))).toBeVisible();
  await addAccount(secondUser);
  await expect(active(row(firstUser))).toHaveCount(0);
  await expect(active(row(secondUser))).toBeVisible();
  await expect(row(secondUser).getByRole('button', { name: '登入', exact: true })).toHaveCount(0);
  await expect(row(firstUser).getByRole('button', { name: '登出', exact: true })).toHaveCount(0);
  await row(firstUser).getByRole('button', { name: '登入', exact: true }).click();
  const login = page.getByRole('dialog', { name: '登入 ' + firstUser });
  await login.getByPlaceholder('输入图片中的字符').fill('ok');
  await login.getByRole('button', { name: '确认登录', exact: true }).click();
  await expect(active(row(firstUser))).toBeVisible();
  await expect(active(row(secondUser))).toHaveCount(0);
  const dotColor = account => row(account).locator('.javdb-account-dot').evaluate(el => getComputedStyle(el).backgroundColor);
  assert.notEqual(await dotColor(secondUser), 'rgba(0, 0, 0, 0)');
  assert.notEqual(await dotColor(secondUser), await dotColor(firstUser));
  await page.setViewportSize({ width: 440, height: 780 });
  assert.equal(await settings.locator('.javdb-account-panel').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await expect(row(secondUser).getByRole('button', { name: '登入', exact: true })).toBeVisible();
  const output = process.env.YYTV_H_TEST_OUTPUT;
  if (output) {
    await fs.mkdir(output, { recursive: true });
    await page.screenshot({ path: path.join(output, 'accounts-narrow.png') });
  }
  await page.setViewportSize({ width: 1200, height: 900 });
  if (output) await page.screenshot({ path: path.join(output, 'accounts.png') });
  await settings.getByRole('button', { name: '关闭 H 设置' }).click();
  await expect(page.getByRole('heading', { name: '已登录榜单样例', exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.locator('.adult-catalog-actions').getByRole('button', { name: '设置', exact: true }).click();
  await settings.getByRole('tab', { name: 'JAVDB账号管理' }).click();
  await row(firstUser).getByRole('button', { name: '登出', exact: true }).click();
  await expect(settings.getByRole('button', { name: '登入', exact: true })).toHaveCount(2);
  await expect(settings.locator('.javdb-account-dot.is-on')).toHaveCount(0);
  await settings.getByRole('tab', { name: '显示设置' }).click();
  await settings.getByRole('switch', { name: '影片', exact: true }).uncheck();
  await settings.getByRole('switch', { name: '动漫', exact: true }).uncheck();
  await settings.getByRole('button', { name: '关闭 H 设置' }).click();
  await expect(button('影片')).toHaveCount(0);
  await expect(button('动漫')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__javDbSignIns), ['add:first-fixture-user', 'add:long-account-name-for-the-narrow-window@example.test', 'first-fixture-user', 'logout']);
}

async function javDbAnimeScroll(page, button) {
  await button('动漫').click();
  const cards = page.locator('.adult-media-card[data-rank]');
  const sentinel = page.locator('[data-catalog-sentinel]');
  await expect(cards).toHaveCount(48);
  assert.deepEqual(await page.evaluate(() => window.__animeRankPages), [1]);
  await sentinel.scrollIntoViewIfNeeded();
  const retry = button('重试加载');
  await expect(retry).toBeVisible();
  await expect(cards).toHaveCount(48);
  await retry.click();
  await expect(cards).toHaveCount(95);
  for (const count of [143, 191, 239, 287]) {
    await sentinel.scrollIntoViewIfNeeded();
    await expect(cards).toHaveCount(count);
  }
  await expect(cards.last()).toHaveAttribute('data-rank', '287');
  await expect(sentinel).toHaveCount(0);
  const years = page.getByRole('group', { name: '动漫发行年份' });
  await years.getByRole('button', { name: '2023', exact: true }).click();
  await expect(cards).toHaveCount(48);
  await expect(cards.first()).toContainText('旧年译名样例');
  await years.getByRole('button', { name: '全部年份', exact: true }).click();
  await expect(cards).toHaveCount(287);
  assert.deepEqual(await page.evaluate(() => window.__animeRankPages), [1, 2, 2, 3, 4, 5, 6]);
  assert.equal(await cards.getByRole('heading', { name: '动漫样本 48', exact: true }).count(), 1);
  const title = 'OVA田舎にはこれくらいしか娯楽がない ＃1';
  await expect(page.locator('.adult-media-card[data-rank="84"]')).toContainText(title);
  const search = page.getByRole('searchbox', { name: '搜索 H 片库', exact: true });
  await search.fill('これくらいしか娯楽がない');
  await search.press('Enter');
  const match = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await expect(match).toContainText('尚未确认片源');
  assert.deepEqual(await page.evaluate(() => window.__animeRankPages), [1, 2, 2, 3, 4, 5, 6]);

  await button('清空搜索').click();
  await button('片库').click();
  await waitForCoverIndex(page, 'anime', 'cover-series');
  await waitForCoverIndex(page, 'anime', 'excluded-cover');
  await page.locator('.adult-catalog-actions').getByRole('button', { name: '设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'H 设置', exact: true });
  await settings.getByRole('tab', { name: '补全设置', exact: true }).click();
  const animeMatches = settings.getByRole('group', { name: '动漫匹配来源', exact: true });
  await animeMatches.getByRole('button', { name: '清空选择', exact: true }).click();
  await expect(animeMatches.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await animeMatches.getByRole('checkbox', { name: sources[0].name, exact: true }).check();
  await animeMatches.getByRole('checkbox', { name: sources[2].name, exact: true }).check();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state.adultMatchSources))
    .toEqual({ anime: [sources[0].url, sources[2].url] });
  const matching = settings.getByRole('region', { name: '匹配来源', exact: true });
  await expect(matching.locator('summary').filter({ hasText: '影片' })).toContainText('4 / 4 已选');
  await settings.getByRole('button', { name: '关闭 H 设置' }).click();
  await button('一键匹配片源').click();
  const matchPanel = page.getByRole('group', { name: '批量匹配片源' });
  await expect(matchPanel.getByRole('status')).toContainText('匹配结束', { timeout: 30_000 });
  await expect(matchPanel.getByRole('status')).toContainText('JavDB 287/287');
  await expect(matchPanel.getByRole('status')).toContainText('已确认片源 1');
  await button('待确认 1').click();
  const bind = page.getByRole('dialog', { name: '绑定片源' });
  await expect(bind.getByRole('heading', { name: '旧年译名样例 #2', exact: true })).toBeVisible();
  await expect(bind.getByRole('button', { name: /别称动画 第1集|排除源的同封面/ })).toHaveCount(0);
  await bind.getByRole('button', { name: /中文合集/ }).click();
  await expect(bind.getByText('已核对第 2 集')).toBeVisible();
  await bind.getByRole('button', { name: '确认绑定', exact: true }).click();
  await expect(bind).toHaveCount(0);
  await expect(button('待确认 1')).toHaveCount(0);
  await button('已匹配').click();
  await expect(cards).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '旧年译名样例 #2', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '旧年番号样例', exact: true })).toBeVisible();
  await page.reload();
  await button('JavDB 动漫').click();
  await expect(cards).toHaveCount(48);
  await years.getByRole('button', { name: '2023', exact: true }).click();
  await expect(cards.first()).toContainText('旧年译名样例', { timeout: 10_000 });
  await expect(cards).toHaveCount(48);
  assert.deepEqual(await page.evaluate(() => window.__animeRankPages), []);
}

async function globalSearch(page, button) {
  await expect(page.getByRole('heading', { name: '热榜示例短剧', exact: true })).toBeVisible();
  await button('影片').click();
  await button('片库').click();
  await expect(page.getByText('当前没有已匹配的片目', { exact: true })).toBeVisible();
  await button('短剧').click();
  await page.evaluate(async source => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('yytv-h-library');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('metadata', 'readwrite');
      tx.objectStore('metadata').put({ id: JSON.stringify(['movie', source.url, 'shared']), state: 'bound', method: 'manual',
        updatedAt: 1, item: { vodId: 'shared', name: '统一搜索影片', isAdult: true, hSection: 'movie',
          sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
        match: { provider: 'javdb', id: 'javdb:XY-808', number: 'XY-808', title: '统一搜索影片' } });
      tx.objectStore('metadata').put({ id: JSON.stringify(['anime', source.url, 'global-anime']), state: 'bound', method: 'manual',
        updatedAt: 1, item: { vodId: 'global-anime', name: '统一搜索动漫 · 片源原名', isAdult: true, hSection: 'anime',
          sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
        match: { provider: 'javdb', id: 'javdb:AN-85', number: 'AN-85', title: '统一搜索动漫 · 片库资料' } });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, sources[0]);
  await page.reload();
  await expect(page.getByRole('heading', { name: '热榜示例短剧', exact: true })).toBeVisible();
  const search = page.getByRole('searchbox', { name: '搜索 H 片库', exact: true });
  const submit = async title => { await search.fill(title); await search.press('Enter'); };
  const card = name => page.locator('.card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await submit('统一搜索');
  const libraryNav = page.getByRole('navigation', { name: '片库分类' });
  await expect(libraryNav).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'H 收藏与历史' })).toBeVisible();
  await expect(card('统一搜索短剧')).toContainText('源库');
  const film = card('统一搜索影片');
  await expect(film).toHaveCount(1);
  for (const origin of ['片库', '榜单', '源库']) await expect(film.getByText(origin, { exact: true })).toBeVisible();
  const savedAnime = card('统一搜索动漫 · 片库资料');
  for (const origin of ['片库', '榜单', '源库']) await expect(savedAnime.getByText(origin, { exact: true })).toBeVisible();
  const category = page.getByRole('group', { name: '搜索内容分类' });
  const origins = page.getByRole('group', { name: '搜索结果来源' });
  await expect(origins.getByRole('button', { name: '全部来源', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await category.getByRole('button', { name: '影片', exact: true }).click();
  await expect(film).toBeVisible();
  await expect(card('统一搜索短剧')).toHaveCount(0);
  const animeCategory = category.getByRole('button', { name: '动漫', exact: true });
  await animeCategory.click();
  for (const [origin, title] of [
    ['片库', '统一搜索动漫 · 片库资料'], ['榜单', '统一搜索动漫'], ['源库', '统一搜索动漫 · 片源原名'],
  ]) {
    const filter = origins.getByRole('button', { name: origin, exact: true });
    await filter.click();
    await page.mouse.move(4, 870);
    await expect(animeCategory).toHaveAttribute('aria-pressed', 'true');
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    await expect(filter).toHaveCSS('background-color', 'rgb(8, 118, 232)');
    await expect(page.getByRole('heading', { name: '动漫 · ' + origin + ' 1', exact: true })).toBeVisible();
    await expect(card(title).getByText(origin, { exact: true })).toBeVisible();
    for (const other of ['片库', '榜单', '源库'].filter(value => value !== origin)) {
      await expect(card(title).getByText(other, { exact: true })).toHaveCount(0);
    }
    await expect(film).toHaveCount(0);
  }
  await expect(savedAnime).toHaveCount(0);
  if (process.env.YYTV_H_TEST_OUTPUT) {
    const dir = process.env.YYTV_H_TEST_OUTPUT;
    await fs.mkdir(dir, { recursive: true });
    await page.mouse.move(4, 870);
    await page.screenshot({ path: path.join(dir, 'h-search-filters.png') });
    await page.setViewportSize({ width: 470, height: 820 });
    await expect(origins.getByRole('button', { name: '源库', exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(dir, 'h-search-filters-narrow.png') });
    await page.setViewportSize({ width: 1200, height: 900 });
  }
  await origins.getByRole('button', { name: '全部来源', exact: true }).click();
  await expect(savedAnime.getByText('榜单', { exact: true })).toBeVisible();
  await expect(savedAnime.getByText('源库', { exact: true })).toBeVisible();
  await submit('これくらいしか娯楽がない');
  const translated = card('乡下几乎没有娱乐活动 第1集');
  await expect(translated.getByText('榜单', { exact: true })).toBeVisible();
  await expect(translated.getByText('源库', { exact: true })).toBeVisible();
  await expect(card('OVA田舎にはこれくらいしか娯楽がない ＃2')).toContainText('尚未确认片源');
  assert.deepEqual(await page.evaluate(() => window.__animeRankPages), [2, 3, 4, 5]);
  await button('清空搜索').click();
  await expect(page.getByRole('heading', { name: '热榜示例短剧', exact: true })).toBeVisible();
  await expect(libraryNav.getByRole('button', { name: '短剧' })).toHaveAttribute('aria-pressed', 'true');
  await button('动漫').click();
  const rankCard = page.locator('.adult-media-card[data-rank="1"]');
  await expect(rankCard).toBeVisible();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await rankCard.locator('.adult-action-poster').hover({ position: { x: 70, y: 70 } });
  await rankCard.getByRole('button', { name: '加入补全队列' }).click();
  await expect(rankCard.getByRole('button', { name: '资料已补全' })).toBeDisabled();
  assert.deepEqual(await page.evaluate(() => window.__rankMetadataRequests), ['1']);
}

async function playbackBinding(page, button) {
  await button('动漫').click();
  await button('片库').click();
  await expect(page.getByText('当前没有已匹配的片目', { exact: true })).toBeVisible();
  await page.evaluate(async source => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('yytv-h-library');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['metadata', 'favorites'], 'readwrite');
      tx.objectStore('metadata').put({ id: JSON.stringify(['anime', 'javdb:rank', 'cover-fixture']), state: 'bound',
        method: 'auto', updatedAt: 1, rankOnly: true, match: { id: 'javdb:cover-fixture', provider: 'javdb',
          title: '动画封面样例 #2', date: '2026-09-02', cover: 'https://images.example/rank.png' } });
      ['cover-ep1', 'cover-series', 'cover-series-alt'].forEach((vodId, index) => tx.objectStore('favorites').put({
        id: JSON.stringify(['anime', source.url, vodId]), section: 'anime', addedAt: index + 1, item: {
          vodId, name: ['别称动画 第1集', '中文合集', '另一家合集'][index], pic: 'https://images.example/' + vodId + '.png',
          isAdult: true, hSection: 'anime', typeId: '32', typeName: '里番动漫',
          sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
        },
      }));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, sources[0]);
  await page.reload();
  await libraryTab(page, '全部').click();
  const card = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: '动画封面样例 #2', exact: true }) });
  await card.getByRole('button', { name: '查找片源', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '绑定片源', exact: true });
  await expect(dialog.getByText('封面相似的片源可能是同一作品。', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: /别称动画 第1集/ }).click();
  await expect(dialog.getByText('目录中无法确认第 2 集')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '确认绑定', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: /中文合集/ }).click();
  await expect(dialog.getByText('已核对第 2 集')).toBeVisible();
  await dialog.getByRole('button', { name: '确认绑定', exact: true }).click();
  await expect(card.getByText('手动绑定', { exact: true })).toBeVisible();
  const libraryFilter = page.getByRole('group', { name: '片库匹配分类' });
  await libraryFilter.getByRole('button', { name: '已匹配', exact: true }).click();
  await expect(card).toBeVisible();
  await libraryFilter.getByRole('button', { name: '全部', exact: true }).click();
  await page.reload();
  await card.getByRole('button', { name: /查看详情/ }).click();
  const details = page.locator('.detail-play');
  await expect(details).toHaveText('播放第 2 集');
  await expect(details).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await card.getByRole('button', { name: '调整绑定', exact: true }).click();
  const search = dialog.getByRole('searchbox', { name: '搜索候选片源', exact: true });
  await search.fill('另一家合集');
  await search.press('Enter');
  await dialog.getByRole('button', { name: /另一家合集/ }).click();
  await expect(dialog.getByText('已核对第 2 集')).toBeVisible();
  await dialog.getByRole('button', { name: '确认绑定', exact: true }).click();
  await card.getByRole('button', { name: '调整绑定', exact: true }).click();
  await expect(dialog.getByText(/当前绑定.*另一家合集/)).toBeVisible();
  await dialog.getByRole('button', { name: '解除绑定', exact: true }).click();
  await expect(card.getByText('手动绑定', { exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: '查找片源', exact: true })).toBeVisible();
}

async function waitForCoverIndex(page, section, vodId) {
  await expect.poll(() => page.evaluate(async section => {
    const name = 'yytv-h-' + section + '-source-index';
    const names = await indexedDB.databases();
    if (!names.some(db => db.name === name)) return [];
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('pages').objectStore('pages').getAll();
        request.onsuccess = () => resolve(request.result.flatMap(row => row.entries.map(({ item }) => item.vodId)));
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, section)).toContain(vodId);
}

async function coverSourceScan(page, button) {
  await button('动漫').click();
  await button('片库').click();
  await expect(page.getByText('当前没有已匹配的片目', { exact: true })).toBeVisible();
  const title = 'テスト用の原題 ＃2';
  const exactTitle = 'OVA田舎にはこれくらいしか娯楽がない ＃2';
  await waitForCoverIndex(page, 'anime', 'cover-series-alt');
  const warmup = await page.evaluate(() => ({ pages: window.__coverScanPages, covers: window.__coverLookupLog }));
  for (const key of ['h-fixture-0', 'h-fixture-1', 'h-fixture-2']) {
    assert(warmup.pages.some(([source, page]) => source === key && page === 1));
  }
  assert.equal(warmup.pages.filter(([key, page]) => key === 'h-fixture-2' && page === 3).length, 1);
  assert(warmup.covers.includes('cache:https://images.example/localized.png'));
  await page.evaluate(async titles => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('yytv-h-library');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('metadata', 'readwrite');
      titles.forEach((title, index) => tx.objectStore('metadata').put({
        id: JSON.stringify(['anime', 'javdb:rank', 'cover-source-scan-' + index]), state: 'bound',
        method: 'auto', updatedAt: 1, rankOnly: true, match: { id: 'javdb:cover-source-scan-' + index, provider: 'javdb',
          title, date: '2026-09-02', cover: 'https://images.example/rank.png' } }));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, [title, exactTitle]);
  await page.reload();
  await libraryTab(page, '全部').click();
  const named = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: exactTitle, exact: true }) });
  await named.getByRole('button', { name: '查找片源', exact: true }).click();
  await expect(named.getByText('1 个播放来源', { exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.__coverLookupLog), ['name:乡下几乎没有娱乐活动']);
  await expect(page.getByRole('dialog', { name: '绑定片源', exact: true })).toHaveCount(0);
  const card = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const dialog = page.getByRole('dialog', { name: '绑定片源', exact: true });
  const open = async () => {
    await card.getByRole('button', { name: '查找片源', exact: true }).click();
    await expect(dialog.getByRole('button', { name: /另一家合集.*封面相似/ })).toBeVisible();
  };
  await open();
  const stats = dialog.getByRole('region', { name: '封面对比', exact: true });
  await expect(stats).toContainText('已检查 1 个片目');
  await expect(stats).toContainText(sources[2].name + ' · 3 页');
  const results = await page.evaluate(() => ({ pages: window.__coverScanPages, log: window.__coverLookupLog }));
  assert.deepEqual(results.pages, []);
  assert.deepEqual(results.log.slice(1), ['name:テスト用の原題', 'reference:https://images.example/rank.png']);
  await dialog.getByRole('button', { name: '关闭绑定片源', exact: true }).click();
  await page.reload();
  await libraryTab(page, '全部').click();
  await open();
  assert.equal(await page.evaluate(() => window.__coverScanImages), 0);
  await dialog.getByRole('button', { name: /另一家合集.*封面相似/ }).click();
  await expect(dialog.getByText('已核对第 2 集')).toBeVisible();
  await dialog.getByRole('button', { name: '确认绑定', exact: true }).click();
  await expect(card.getByText('手动绑定', { exact: true })).toBeVisible();
}

async function movieSourceScan(page, button, batch = false) {
  await button('影片').click();
  await button('片库').click();
  await expect(page.getByText('当前没有已匹配的片目', { exact: true })).toBeVisible();
  await waitForCoverIndex(page, 'movie', 'film-cover');
  assert((await page.evaluate(() => window.__coverLookupLog)).includes('cache:https://images.example/film-cover.png'));
  const titles = [
    { title: '番号可直接匹配', number: 'XY-998', date: '2026-09-03' },
    { title: '海风吹过旧灯塔', number: 'XY-889', date: '2026-09-02', cover: 'https://images.example/library-reference.png' },
    { title: '摄影片名样例', number: 'XY-999', date: '2026-09-01', cover: 'https://images.example/film-reference.png' },
  ];
  await page.evaluate(async titles => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('yytv-h-library');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('metadata', 'readwrite');
        for (const match of titles) {
          const id = JSON.stringify(['movie', 'javdb:rank', match.number]);
          tx.objectStore('metadata').put({ id, state: 'bound', method: 'auto', updatedAt: 1, rankOnly: true,
            match: { id: 'javdb:' + match.number, provider: 'javdb', ...match } });
        }
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, titles);
  await page.reload();
  const card = title => page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await expect(libraryTab(page, '已匹配')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('当前没有已匹配的片目', { exact: true })).toBeVisible();
  await expect(card(titles[0].title)).toHaveCount(0);
  const start = title => card(title).getByRole('button', { name: '查找片源', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '绑定片源', exact: true });
  if (batch) {
    const controls = page.locator('[aria-label="批量匹配片源"]');
    const status = controls.locator('[role="status"]');
    await controls.getByRole('button', { name: '一键匹配片源' }).click();
    await expect(status).toContainText('正在匹配 · 片库 2/3 · 已确认片源 1');
    await button('动漫').click();
    await button('影片').click();
    if (!(await controls.isVisible())) await button('片库').click();
    await expect(status).toContainText('正在匹配 · 片库 2/3 · 已确认片源 1');
    await controls.getByRole('button', { name: '待确认 1' }).click();
    const reference = dialog.getByRole('region', { name: '片库片目' });
    const candidates = dialog.getByRole('group', { name: '候选片源' });
    await expect(reference.getByRole('heading', { name: titles[1].title, exact: true })).toBeVisible();
    await expect(reference.getByRole('img')).toBeVisible();
    await expect(candidates.getByRole('button')).toHaveCount(2);
    await expect(candidates.getByRole('img')).toHaveCount(2);
    assert((await candidates.boundingBox()).x > (await reference.boundingBox()).x);
    const output = process.env.YYTV_H_TEST_OUTPUT;
    if (output) await dialog.screenshot({ path: path.join(output, 'h-source-review.png') });
    await page.setViewportSize({ width: 540, height: 720 });
    assert((await candidates.boundingBox()).y > (await reference.boundingBox()).y);
    assert(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    if (output) await dialog.screenshot({ path: path.join(output, 'h-source-review-narrow.png') });
    await page.setViewportSize({ width: 1200, height: 900 });
    await candidates.getByRole('button', { name: /海风吹过旧灯塔 · 暮版/ }).click();
    await expect(candidates.getByRole('button', { name: /海风吹过旧灯塔 · 暮版/ })).toHaveAttribute('aria-pressed', 'true');
    await candidates.getByRole('button').filter({ has: page.getByText('海风吹过旧灯楼', { exact: true }) }).click();
    await expect(dialog.getByText('已确认有可用播放目录')).toBeVisible();
    await page.evaluate(() => window.__finishPlaybackBatchFixture());
    await expect(status).toContainText('匹配结束 · 片库 3/3 · 已确认片源 1');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '确认绑定', exact: true }).click();
    await expect(dialog.getByRole('region', { name: '片库片目' }).getByRole('heading', { name: titles[2].title, exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '关闭绑定片源' }).click();
    await expect(libraryTab(page, '已匹配')).toHaveAttribute('aria-pressed', 'true');
    await expect(card(titles[0].title)).toBeVisible();
    await expect(card(titles[1].title).getByText('手动绑定', { exact: true })).toBeVisible();
    await expect(card(titles[2].title)).toHaveCount(0);
    await card(titles[1].title).getByRole('button', { name: /查看详情/ }).click();
    const detail = page.getByRole('dialog', { name: titles[1].title + ' 详情', exact: true });
    const original = detail.getByRole('button', { name: '海风吹过旧灯楼', exact: true });
    await original.click();
    const source = page.getByRole('dialog', { name: '片源资料', exact: true });
    await expect(source.getByRole('heading', { name: '海风吹过旧灯楼', exact: true })).toBeVisible();
    await expect(source.getByRole('img')).toBeVisible();
    await expect(source.getByText('片源自带简介', { exact: true })).toBeVisible();
    if (output) await source.screenshot({ path: path.join(output, 'h-source-info.png') });
    await page.keyboard.press('Escape');
    await expect(source).toHaveCount(0);
    await expect(original).toBeFocused();
    await expect(detail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.__coverLookupLog.filter(value => /^(number|name|reference):/.test(value))),
      ['number:XY-998', 'number:XY-889', 'name:海风吹过旧灯塔', 'number:XY-999', 'name:摄影片名样例', 'reference:https://images.example/film-reference.png']);
    return;
  }
  await libraryTab(page, '全部').click();
  await page.locator('.adult-catalog-actions').getByRole('button', { name: '设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'H 设置', exact: true });
  await settings.getByRole('tab', { name: '补全设置', exact: true }).click();
  await settings.getByRole('group', { name: '影片匹配来源', exact: true })
    .getByRole('checkbox', { name: sources[1].name, exact: true }).uncheck();
  await settings.getByRole('button', { name: '关闭 H 设置' }).click();
  await start(titles[0].title);
  await expect(card(titles[0].title).getByText('1 个播放来源', { exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.__coverLookupLog), ['number:XY-998']);
  await start(titles[1].title);
  await expect(dialog.getByRole('button', { name: /海风吹过旧灯楼/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /相同片名异号/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: '关闭绑定片源', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.__coverLookupLog), ['number:XY-998', 'number:XY-889', 'name:海风吹过旧灯塔']);
  await start(titles[2].title);
  await dialog.getByRole('button', { name: /其他译名.*封面相似/ }).click();
  await expect(dialog.getByText('已确认有可用播放目录')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /异号同封面/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: '确认绑定', exact: true }).click();
  await expect(card(titles[2].title).getByText('手动绑定', { exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.__coverLookupLog.slice(3)),
    ['number:XY-999', 'name:摄影片名样例', 'reference:https://images.example/film-reference.png']);
  assert.equal(await page.evaluate(() => window.__coverScanPages.some(([source, page]) => source === 'h-fixture-2' && page === 3)), false);
  const requested = await page.evaluate(() => window.__filmMatchSources);
  assert(requested.length > 0);
  assert(requested.every(keys => JSON.stringify(keys) === JSON.stringify(['h-fixture-0', 'h-fixture-2'])));
}

async function animeLinkedDetails(page, button) {
  await expect(button('收藏')).toBeVisible();
  const cover = (width, height, background) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
  const [wideCover, portraitCover] = await Promise.all([cover(96, 64, '#2c5975'), cover(72, 120, '#775449')]);
  await page.evaluate(({ wide, portrait }) => {
    // Electron resolves this HTTPS origin through its own protocol handler.
    const fixture = value => {
      if (value === '/icons/portrait-fixture.png') return portrait;
      if (typeof value === 'string' && value.startsWith('/api/adult-metadata?cover=') &&
          new URL(value, location.origin).searchParams.get('cover')?.startsWith('https://images.example/linked-')) return wide;
      return value;
    };
    const imageSource = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      ...imageSource, set(value) { imageSource.set.call(this, fixture(value)); },
    });
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      return setAttribute.call(this, name, name === 'src' && this instanceof HTMLImageElement ? fixture(value) : value);
    };
  }, { wide: 'data:image/png;base64,' + wideCover.toString('base64'), portrait: 'data:image/png;base64,' + portraitCover.toString('base64') });
  await page.evaluate(source => new Promise((resolve, reject) => {
    const request = indexedDB.open('yytv-h-library', 30);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [name, index] of [['favorites', 'addedAt'], ['history', 'watchedAt'], ['metadata', 'retryAt']]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' }).createIndex(index, index);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['favorites', 'metadata'], 'readwrite');
      const make = (vodId, name) => ({ vodId, name, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
        hSection: 'anime', isAdult: true, typeId: '32', typeName: '里番动漫', pic: '/icons/icon-48.png',
        cmsMetadata: { alternateTitle: '不用展示的别名', views: 1542 } });
      const sourceItem = make('linked-series', '源内三集合');
      for (const [index, item] of [sourceItem, { ...make('direct-anime', '直接收藏作品'), pic: '/icons/portrait-fixture.png' }].entries()) {
        const id = JSON.stringify(['anime', source.url, item.vodId]);
        tx.objectStore('favorites').put({ id, section: 'anime', addedAt: index + 1, item });
      }
      for (const episode of [1, 2]) {
        const id = JSON.stringify(['anime', 'javdb:rank', 'AN-10' + episode]);
        tx.objectStore('metadata').put({ id, state: 'bound', method: 'auto', rankOnly: true, updatedAt: episode,
          match: { id: 'javdb:AN-10' + episode, provider: 'javdb', number: 'AN-10' + episode,
            title: '片库作品 #' + episode, series: '片库作品系列',
            cover: 'https://images.example/linked-' + episode + '.png', tags: ['已核实标签'], synopsis: '片库简介样本' },
          manualPlayback: { item: sourceItem, episode, updatedAt: episode },
        });
      }
      for (const episode of [5, 6]) {
        const number = episode === 5 ? 'GLOD-345' : 'GLOD-347';
        const sourceItem = make('ova-episode-' + episode, '姐妹调教饲育者');
        tx.objectStore('metadata').put({
          id: JSON.stringify(['anime', 'javdb:rank', number]), state: 'bound', method: 'auto', rankOnly: true, updatedAt: episode,
          match: { id: 'javdb:' + number, provider: 'javdb', number, title: 'OVAシスターブリーダー ＃' + episode,
            series: 'OVAシスターブリーダーシリーズ',
            tags: episode === 5 ? ['里番'] : ['已核实标签'],
            javDbTagKeys: episode === 5 ? ['anime:c0:2'] : undefined },
          manualPlayback: { item: sourceItem, episode, updatedAt: episode },
        });
      }
      tx.objectStore('metadata').put({
        id: JSON.stringify(['anime', 'javdb:rank', 'AN-201']), state: 'bound', method: 'auto', rankOnly: true, updatedAt: 3,
        match: { id: 'javdb:AN-201', provider: 'javdb', number: 'AN-201', title: '【アニメ】样例合辑 ＃1・＃2', tags: ['已核实标签'] },
        manualPlayback: { item: make('bundled-series', '目录内两集合'), episode: 2, updatedAt: 3 },
      });
      tx.objectStore('metadata').put({
        id: JSON.stringify(['anime', 'javdb:rank', 'AN-999']), state: 'bound', method: 'auto', rankOnly: true, updatedAt: 4,
        match: { id: 'javdb:AN-999', provider: 'javdb', number: 'AN-999', title: '等待匹配的动漫' },
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), sources[0]);
  await button('收藏').click();
  const favorites = page.getByRole('region', { name: 'H 收藏', exact: true });
  await favorites.getByRole('button', { name: '动漫', exact: true }).click();
  const details = page.locator('.cinema-detail');
  const find = (name, ancestor = favorites) => ancestor.locator('.adult-media-card, .card').filter({
    has: page.getByRole('heading', { name, exact: true }),
  }).first();
  await expect(find('片库作品 #1')).toContainText('已核实标签');
  const output = process.env.YYTV_H_TEST_OUTPUT;
  const cardSize = async (name) => {
    const card = find(name);
    const box = await card.boundingBox();
    const poster = await card.locator('.adult-action-poster').boundingBox();
    const image = await card.locator('.adult-action-poster img').boundingBox();
    assert.ok(Math.abs(image.height - poster.height) < 1 && Math.abs(image.width - poster.width) < 1, '封面应完整贴合自己的图片区域');
    assert.ok(Math.abs(box.width - poster.width - 2) < 1, '封面应铺满整张卡片宽度');
    return { box, poster };
  };
  await expect(find('片库作品 #1').getByRole('img')).toHaveJSProperty('naturalWidth', 96);
  await expect(find('直接收藏作品').getByRole('img')).toHaveJSProperty('naturalWidth', 72);
  for (const width of [1200, 800, 470]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(4, 870);
    await expect.poll(async () => {
      const wide = await find('片库作品 #1').boundingBox();
      const tall = await find('直接收藏作品').boundingBox();
      return wide.width >= tall.width * 2 && wide.x + wide.width <= width && tall.x + tall.width <= width;
    }).toBe(true);
    const linked = await cardSize('片库作品 #1');
    const direct = await cardSize('直接收藏作品');
    assert.ok(linked.box.width <= 341 && direct.box.width <= 165, '收藏封面尺寸应受上限约束');
    if (output && width !== 800) await favorites.screenshot({ path: path.join(output, 'anime-favorites-' + width + '.png') });
    if (width >= 800) {
      assert.ok(linked.box.width > linked.box.height, `横版封面应使用横版卡片，窗口 ${width}，卡片 ${linked.box.width}×${linked.box.height}`);
    }
    assert.ok(direct.box.height > direct.box.width, '竖版封面应使用竖版卡片');
    assert.ok(Math.abs(linked.poster.height - linked.poster.width * 64 / 96) < 1);
    assert.ok(Math.abs(direct.poster.height - direct.poster.width * 120 / 72) < 1);
    assert.ok(direct.box.x + direct.box.width <= linked.box.x);
    assert.ok(Math.abs(direct.box.y - linked.box.y) < 1);
  }
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(find('源内三集合')).toHaveCount(0);
  await find('直接收藏作品').getByRole('button', { name: /查看详情/ }).click();
  await expect(details.getByRole('heading', { name: '直接收藏作品', exact: true })).toBeVisible();
  await expect(details.getByText('更新至6集', { exact: true })).toBeVisible();
  await expect(details.getByText('总集数', { exact: true })).toHaveCount(0);
  await expect(details.getByRole('region', { name: '关联集数' })).toHaveCount(0);
  await details.getByRole('button', { name: '关闭', exact: true }).click();

  await find('片库作品 #1').getByRole('button', { name: /查看详情/ }).click();
  let related = details.getByRole('region', { name: '关联集数' });
  await expect(related.getByRole('button')).toHaveCount(1);
  await expect(related.getByRole('img')).toHaveCount(1);
  await expect(related.getByText(sources[0].name, { exact: true })).toBeVisible();
  await expect(details.getByRole('heading', { name: '片库作品 #1', exact: true })).toBeVisible();
  await expect(details.getByRole('group', { name: '片目标签' }).getByText('已核实标签', { exact: true })).toBeVisible();
  await expect(details.locator('.detail-episode-grid').getByRole('button').nth(0)).toHaveAttribute('aria-current', 'true');
  await expect(details.getByText('1,542', { exact: true })).toBeVisible();
  await expect(details.getByText('不用展示的别名')).toHaveCount(0);
  await expect(details.locator('summary').filter({ hasText: '补全资料' })).toHaveCount(0);
  assert.equal(await details.locator('.detail-body').evaluate(body => body.lastElementChild.classList.contains('detail-source-options')), true);
  if (output) {
    await details.screenshot({ path: path.join(output, 'anime-detail-wide.png') });
    await page.setViewportSize({ width: 470, height: 740 });
    await details.screenshot({ path: path.join(output, 'anime-detail-narrow.png') });
    assert(await details.evaluate(panel => panel.getBoundingClientRect().right <= innerWidth));
    await page.setViewportSize({ width: 1200, height: 900 });
  }
  await related.getByRole('button', { name: /第 2 集/ }).click();
  await expect(details.getByRole('button', { name: '播放第 2 集', exact: true })).toBeEnabled();
  await expect(related.getByRole('button')).toHaveCount(1);
  await details.getByRole('button', { name: '匹配片库', exact: true }).click();
  const match = page.getByRole('dialog', { name: '匹配片库', exact: true });
  await expect(match.getByRole('textbox')).toHaveValue('源内三集合');
  await expect(match.getByRole('combobox').locator('option')).toHaveCount(1);
  await expect(match.getByRole('combobox').locator('option')).toHaveText('第 3 集');
  await match.getByRole('button', { name: '搜索资料' }).click();
  await match.getByRole('button', { name: /错误集数/ }).click();
  await expect(match.getByText('这条资料的集数不符，或该片目已有绑定。')).toBeVisible();
  await match.getByRole('button', { name: /片库作品 #3/ }).click();
  await expect(match).toHaveCount(0);
  await expect(details.getByRole('button', { name: '匹配片库', exact: true })).toHaveCount(0);
  await expect(related.getByRole('button')).toHaveCount(2);
  await details.getByRole('button', { name: '关闭', exact: true }).click();

  await page.getByRole('navigation', { name: '片库分类' }).getByRole('button', { name: '动漫', exact: true }).click();
  await button('片库').click();
  await expect(libraryTab(page, '已匹配')).toHaveAttribute('aria-pressed', 'true');
  const unmatchedAnime = page.getByRole('heading', { name: '等待匹配的动漫', exact: true });
  await expect(unmatchedAnime).toHaveCount(0);
  await libraryTab(page, '全部').click();
  await expect(unmatchedAnime).toBeVisible();
  await libraryTab(page, '已匹配').click();
  const card = find('片库作品 #3', page);
  await card.getByRole('button', { name: /查看详情/ }).click();
  await expect(details.getByRole('button', { name: '播放第 3 集', exact: true })).toBeEnabled();
  await expect(related.getByRole('button')).toHaveCount(2);
  await details.getByRole('button', { name: '关闭', exact: true }).click();

  const collection = find('【アニメ】样例合辑 ＃1・＃2', page);
  const openCollection = () => collection.getByRole('button', { name: /查看详情/ }).click();
  await openCollection();
  const directory = details.locator('.detail-episode-grid');
  await expect(directory.getByRole('button')).toHaveText(['1', '2']);
  await expect(details.getByText('全2集', { exact: true })).toBeVisible();
  await expect(details.getByRole('button', { name: '开始播放', exact: true })).toBeEnabled();
  await expect(details.getByRole('button', { name: '匹配片库', exact: true })).toHaveCount(0);
  await details.locator('.detail-source-options > summary').click();
  await expect(details.getByRole('button', { name: '复制播放链接' })).toHaveCount(0);
  const original = details.getByRole('button', { name: '目录内两集合', exact: true });
  await original.click();
  const source = page.getByRole('dialog', { name: '片源资料', exact: true });
  await expect(source.getByRole('heading', { name: '目录内两集合', exact: true })).toBeVisible();
  await expect(source.getByText('共 2 集', { exact: true })).toBeVisible();
  await expect(source.getByText('全2集', { exact: true })).toBeVisible();
  if (output) await source.screenshot({ path: path.join(output, 'anime-collection-source.png') });
  await page.keyboard.press('Escape');
  await expect(source).toHaveCount(0);
  await expect(original).toBeFocused();
  if (output) await details.screenshot({ path: path.join(output, 'anime-collection-detail.png') });
  await details.getByRole('button', { name: '切换为倒序排列' }).click();
  await expect(directory.getByRole('button')).toHaveText(['2', '1']);

  for (const [number, index] of [[1, '1'], [2, '0']]) {
    await directory.getByRole('button', { name: '第 ' + number + ' 集', exact: true }).click();
    await page.waitForURL('**/watch?**');
    const playback = new URL(page.url()).searchParams;
    assert.equal(playback.get('id'), 'bundled-series');
    assert.equal(playback.get('index'), index);
    assert.equal(playback.get('url'), 'https://media.example/' + index + '.mp4');
    assert.equal(playback.get('auto'), '0');
    await page.getByRole('button', { name: '返回 H', exact: true }).click();
    if (number === 1) await openCollection();
  }
  await expect(details).toHaveCount(0);
  await page.getByRole('navigation', { name: '片库分类' }).getByRole('button', { name: '动漫', exact: true }).click();
  await button('片库').click();
  const ovaFive = find('OVAシスターブリーダー ＃5', page);
  await ovaFive.getByRole('button', { name: /查看详情/ }).click();
  await expect(details.getByRole('button', { name: '播放第 5 集', exact: true })).toBeEnabled();
  const animeTags = details.getByRole('group', { name: '片目标签', exact: true });
  await expect(animeTags.getByText('里番', { exact: true })).toBeVisible();
  await expect(animeTags.getByText('冒险', { exact: true })).toBeVisible();
  const ovaDirectory = details.locator('.detail-episode-grid').getByRole('button');
  await expect(ovaDirectory).toHaveText(['1', '2', '3', '4', '5', '6']);
  await expect(ovaDirectory.nth(4)).toHaveAttribute('aria-current', 'true');
  await expect(ovaDirectory.nth(1)).not.toHaveAttribute('aria-current', 'true');
  await expect(details.getByText('共 6 集', { exact: true }).first()).toBeVisible();
  const otherEpisode = details.getByRole('region', { name: '关联集数' }).getByRole('button', { name: /第 6 集/ });
  await expect(otherEpisode).toContainText(sources[0].name);
  await details.locator('.detail-episode-grid').getByRole('button', { name: '第 3 集', exact: true }).click();
  await page.waitForURL('**/watch?**');
  assert.equal(new URL(page.url()).searchParams.get('id'), 'ova-episode-5');
  assert.equal(new URL(page.url()).searchParams.get('index'), '2');
  await page.getByRole('button', { name: '返回 H', exact: true }).click();
  await button('片库').click();
  await find('OVAシスターブリーダー ＃5', page).getByRole('button', { name: /查看详情/ }).click();
  await details.getByRole('region', { name: '关联集数' }).getByRole('button', { name: /第 6 集/ }).click();
  await expect(details.getByRole('button', { name: '播放第 6 集', exact: true })).toBeEnabled();
  await expect(details.locator('.detail-episode-grid').getByRole('button')).toHaveCount(6);
  await details.getByRole('button', { name: '播放第 6 集', exact: true }).click();
  await page.waitForURL('**/watch?**');
  assert.equal(new URL(page.url()).searchParams.get('id'), 'ova-episode-6');
  assert.equal(new URL(page.url()).searchParams.get('index'), '5');

  await page.getByRole('button', { name: '返回 H', exact: true }).click();
  await button('片库').click();
  await page.evaluate(() => { window.__hChangedAnimeDirectory = true; });
  await ovaFive.getByRole('button', { name: /查看详情/ }).click();
  await expect(details.getByRole('button', { name: '重新加载', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: '需要配置密码' })).toHaveCount(0);
  await expect(otherEpisode).toBeVisible();
  await otherEpisode.click();
  await expect(details.getByRole('button', { name: '播放第 6 集', exact: true })).toBeEnabled();
  await details.getByRole('button', { name: '关闭', exact: true }).click();

  await openCollection();
  await expect(details.getByText('当前片源无法确认合集集数')).toBeVisible();
  await expect(details.getByRole('button', { name: '开始播放', exact: true })).toBeDisabled();
  await expect(directory.getByRole('button')).toHaveText(['3', '4']);
  await directory.getByRole('button', { name: '第 3 集', exact: true }).click();
  await page.waitForURL('**/watch?**');
  assert.equal(new URL(page.url()).searchParams.get('episode'), '#3');
}

async function favoriteCovers(page, button) {
  const card = title => page.locator('.adult-action-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  const titles = ['热榜示例短剧', '原本没有封面', '已有可用封面'];
  for (const title of titles) {
    await card(title).locator('.adult-action-poster').hover();
    await card(title).getByRole('button', { name: '加入收藏', exact: true }).click();
    await expect(card(title).getByRole('button', { name: '取消收藏', exact: true })).toBeVisible();
  }
  await button('收藏').click();
  const image = title => card(title).getByRole('img', { name: title, exact: true });
  for (const title of titles) await expect(image(title)).toHaveJSProperty('naturalWidth', 48);
  assert.deepEqual((await page.evaluate(() => window.__personalCoverRequests)).sort(), ['hot', 'missing']);
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('yytv-h-library');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const rows = db.transaction('favorites').objectStore('favorites').getAll();
      rows.onsuccess = () => resolve(rows.result.length === 3 && rows.result.every(row => row.item.pic?.endsWith('/icons/icon-48.png')));
      rows.onerror = () => reject(rows.error);
      rows.transaction.oncomplete = () => db.close();
    };
  }));
  await page.reload();
  for (const title of titles) await expect(image(title)).toHaveJSProperty('naturalWidth', 48);
  assert.deepEqual(await page.evaluate(() => window.__personalCoverRequests), []);
}

async function sourceCoverStorage(page, profile) {
  const films = ['https://images.example/shared.webp', 'https://images.example/film.webp', 'https://images.example/unassigned.webp',
    'https://images.example/rank.webp'];
  const anime = 'https://images.example/anime.webp';
  const file = (section, url) => path.join(profile, section,
    createHash('sha256').update(url).digest('hex') + '.yytvcover');
  await fs.mkdir(path.join(profile, 'H-Movie-Covers'), { recursive: true });
  await fs.mkdir(path.join(profile, 'H-Anime-Covers'), { recursive: true });
  const record = size => Buffer.concat([Buffer.from('YYTV-COVER\x01'), Buffer.alloc(size - 11)]);
  await Promise.all([
    ...films.map((url, index) => fs.writeFile(file('H-Movie-Covers', url), record(1024 << index))),
    fs.writeFile(file('H-Anime-Covers', anime), record(512)),
    fs.writeFile(file('H-Movie-Covers', films[1]) + '.abcd.tmp', record(1024)),
    fs.writeFile(path.join(profile, 'H-Movie-Covers', 'keep.txt'), 'other file'),
  ]);
  await page.evaluate(async ({ sources, films, anime }) => {
    for (const section of ['movie', 'anime']) {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(`yytv-h-${section}-source-index`, 10);
        request.onupgradeneeded = () => {
          const pages = request.result.createObjectStore('pages', { keyPath: ['scope', 'page'] });
          pages.createIndex('savedAt', 'savedAt');
          request.result.createObjectStore('covers', { keyPath: ['scope', 'page'] });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('pages', 'readwrite');
          const put = (source, pics) => tx.objectStore('pages').put({
            scope: JSON.stringify([source.url, [], []]), page: 1, savedAt: Date.now(), hasMore: false,
            entries: pics.map(pic => ({ item: { pic, sourceName: source.name } })),
          });
          if (section === 'movie') {
            put(sources[0], [films[0], films[0], 'https://images.example/missing.webp']);
            put(sources[1], ['/api/adult-metadata?cover=' + encodeURIComponent(films[0]) + '&section=movie', films[1]]);
          } else put(sources[0], [anime]);
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    }
    const library = await new Promise((resolve, reject) => {
      const request = indexedDB.open('yytv-h-library', 30);
      request.onupgradeneeded = () => {
        for (const [name, field] of [['favorites', 'addedAt'], ['history', 'watchedAt'], ['metadata', 'retryAt']]) {
          request.result.createObjectStore(name, { keyPath: 'id' }).createIndex(field, field);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = library.transaction('metadata', 'readwrite');
        tx.objectStore('metadata').put({ id: JSON.stringify(['movie', 'javdb:rank', 'cache-fixture']), rankOnly: true,
          state: 'bound', method: 'auto', match: { id: 'javdb:cache-fixture', title: '榜单封面样例', provider: 'javdb', cover: films[3] } });
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally { library.close(); }
  }, { sources: sources.slice(0, 2), films, anime });
  await page.locator('.adult-catalog-actions').getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'H 设置', exact: true });
  await dialog.getByRole('tab', { name: '补全设置', exact: true }).click();
  const storage = dialog.getByRole('region', { name: '源封面缓存', exact: true });
  const filmTotal = storage.locator('summary').filter({ hasText: '影片' });
  await expect(filmTotal).toContainText('4 张 · 15.0 KB');
  const filmStorage = storage.getByRole('list', { name: '影片各源封面缓存' });
  const rows = filmStorage.getByRole('listitem');
  await expect(rows.filter({ hasText: sources[0].name })).toContainText('1 张 · 1.0 KB');
  await expect(rows.filter({ hasText: sources[1].name })).toContainText('2 张 · 3.0 KB');
  await expect(rows.filter({ hasText: sources[2].name })).toContainText('0 张 · 0 B');
  await expect(rows.filter({ hasText: '未归属' })).toContainText('1 张 · 4.0 KB');
  await expect(rows.filter({ hasText: '榜单' })).toContainText('1 张 · 8.0 KB');
  await expect(storage.getByText('共用封面计入各源，清空时保留，合计按文件去重。')).toBeVisible();
  const animeTotal = storage.locator('summary').filter({ hasText: '动漫' });
  await expect(animeTotal).toContainText('1 张 · 512 B');
  await animeTotal.click();
  await expect(storage.getByRole('list', { name: '动漫各源封面缓存' }).getByRole('listitem').filter({ hasText: sources[0].name }))
    .toContainText('1 张 · 512 B');
  const clearSource = name => filmStorage.getByRole('button', { name: '清空' + name + '封面缓存', exact: true });
  const confirmSource = name => filmStorage.getByRole('button', { name: '确认清空' + name + '封面缓存', exact: true });
  await expect(clearSource(sources[0].name)).toBeDisabled();
  await clearSource(sources[1].name).click();
  await storage.getByRole('button', { name: '取消', exact: true }).click();
  await expect(filmTotal).toContainText('4 张 · 15.0 KB');
  await clearSource(sources[1].name).click();
  await confirmSource(sources[1].name).click();
  await expect(filmTotal).toContainText('3 张 · 13.0 KB');
  await expect(rows.filter({ hasText: sources[1].name })).toContainText('1 张 · 1.0 KB');
  await expect(animeTotal).toContainText('1 张 · 512 B');
  assert.deepEqual((await fs.readdir(path.join(profile, 'H-Movie-Covers'))).sort(),
    [0, 2, 3].map(index => path.basename(file('H-Movie-Covers', films[index]))).concat('keep.txt').sort());
  await clearSource('榜单').click();
  await confirmSource('榜单').click();
  await expect(filmTotal).toContainText('2 张 · 5.0 KB');
  await clearSource('未归属').click();
  await confirmSource('未归属').click();
  await expect(filmTotal).toContainText('1 张 · 1.0 KB');
  await expect(animeTotal).toContainText('1 张 · 512 B');
  const animeStorage = storage.getByRole('list', { name: '动漫各源封面缓存' });
  await animeStorage.getByRole('button', { name: '清空' + sources[0].name + '封面缓存', exact: true }).click();
  await animeStorage.getByRole('button', { name: '确认清空' + sources[0].name + '封面缓存', exact: true }).click();
  await expect(animeTotal).toContainText('0 张 · 0 B');
  await expect(filmTotal).toContainText('1 张 · 1.0 KB');
  await expect(dialog.getByText('现有补全源', { exact: true })).toHaveCount(0);
}

async function shortTags(page, button) {
  const nav = page.getByRole('group', { name: '片库与榜单', exact: true });
  const panel = page.getByRole('region', { name: '片目标签筛选' });
  const tags = panel.getByRole('group', { name: '可筛选标签' });
  const tag = name => tags.getByRole('button', { name, exact: true });
  const heading = name => page.getByRole('heading', { name, exact: true });
  await expect(heading('热榜示例短剧')).toBeVisible();
  await expect(tags).toBeHidden();
  await panel.getByRole('button', { name: '标签筛选' }).click();
  await expect(panel.getByText('短剧标签暂时无法加载')).toBeVisible();
  await panel.getByRole('button', { name: '重试', exact: true }).click();
  await expect(tag('奇幻')).toHaveCount(1);
  await expect(tags.getByRole('heading', { name: '题材', exact: true })).toBeVisible();
  await expect(tag('榜单专用词')).toHaveCount(0);
  await nav.getByRole('button', { name: '推荐榜', exact: true }).click();
  await expect(tag('悬疑')).toBeVisible();
  assert.equal(await page.evaluate(() => window.__shortTagRequests), 2);

  await tag('奇幻').click();
  await expect(button('片库')).toHaveAttribute('aria-pressed', 'true');
  await expect(heading('单标签样例 1')).toBeVisible();
  assert.deepEqual(new URL(page.url()).searchParams.getAll('tag'), ['fantasy']);
  await tag('悬疑').click();
  await expect(heading('单标签样例 1')).toHaveCount(0);
  await expect(button('重试加载')).toBeVisible();
  await expect(page.getByText('没有符合所选标签的短剧')).toHaveCount(0);
  await button('重试加载').click();
  await expect(heading('后续页多标签短剧')).toBeVisible();
  await expect(heading('已屏蔽的多标签短剧')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__shortTagPages), [
    ['fantasy', 1], ['fantasy', 2], ['fantasy', 2], ['fantasy', 3],
  ]);

  await tag('科幻').click();
  await expect(page.getByText('没有符合所选标签的短剧')).toBeVisible();
  await page.goBack();
  await expect(heading('后续页多标签短剧')).toBeVisible();
  await expect(tag('科幻')).toHaveAttribute('aria-pressed', 'false');
  await panel.getByRole('button', { name: '清空选择', exact: true }).click();
  await expect(heading('未筛选短剧')).toBeVisible();
  await expect(button('片库')).toHaveAttribute('aria-pressed', 'true');
  assert.deepEqual(new URL(page.url()).searchParams.getAll('tag'), []);
  assert.equal(await page.evaluate(() => window.__shortTagRequests), 2);
}

async function metadataQueue(page, button) {
  const tools = page.locator('.adult-catalog-actions');
  const tasks = tools.locator('summary');
  const queue = page.getByRole('region', { name: '补全任务' });
  const openSettings = async () => {
    await tools.getByRole('button', { name: '设置', exact: true }).click();
    return page.getByRole('dialog', { name: 'H 设置', exact: true });
  };

  await expect(button('短剧')).toHaveAttribute('aria-pressed', 'true');
  await expect(tasks).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__queueStarted), []);
  await button('影片').click();
  await button('源库').click();
  await expect.poll(() => page.evaluate(() => window.__queueStarted.toSorted())).toEqual(['movie']);
  await button('动漫').click();
  await button('源库').click();
  assert.deepEqual(await page.evaluate(() => window.__queueStarted), ['movie']);

  const settings = await openSettings();
  const tabs = settings.getByRole('tablist', { name: '设置分类' });
  const displayTab = tabs.getByRole('tab', { name: '显示设置' });
  const blockingTab = tabs.getByRole('tab', { name: '屏蔽设置' });
  const metadataTab = tabs.getByRole('tab', { name: '补全设置' });
  const topBefore = (await tabs.boundingBox()).y;
  await expect(displayTab).toHaveAttribute('aria-selected', 'true');
  await expect(settings.getByRole('tabpanel', { name: '显示设置' })).toBeVisible();
  await displayTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(blockingTab).toBeFocused();
  await expect(blockingTab).toHaveAttribute('aria-selected', 'true');
  const keywords = settings.getByRole('textbox', { name: '屏蔽关键词' });
  await keywords.fill('尚未保存的关键词');
  await metadataTab.click();
  await expect(settings.getByRole('tabpanel', { name: '补全设置' })).toBeVisible();
  const interval = settings.getByRole('spinbutton', { name: '任务间隔' });
  await expect(interval).toHaveValue('5');
  await interval.fill('1');
  await interval.press('Enter');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('libretv-settings')).state.adultMetadataTaskIntervalSeconds)).toBe(1);
  assert.equal((await tabs.boundingBox()).y, topBefore);
  await blockingTab.click();
  await expect(keywords).toHaveValue('尚未保存的关键词');
  await page.keyboard.press('End');
  await expect(tabs.getByRole('tab', { name: 'JAVDB账号管理' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(displayTab).toBeFocused();
  await expect(settings.getByRole('tabpanel')).toHaveCount(1);

  await settings.getByRole('button', { name: '关闭 H 设置' }).click();
  await page.getByRole('link', { name: '首页', exact: true }).click();
  await page.waitForURL(origin + '/');
  await expect(tasks).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__queueAborted), []);
  await page.evaluate(() => window.__finishQueueFilm());
  await expect.poll(() => page.evaluate(() => window.__queueStarted)).toEqual(['movie', 'anime']);
  await page.getByRole('link', { name: 'H', exact: true }).click();
  await button('影片').click();
  await expect(tasks).toHaveAccessibleName('自动补全，1 项待处理');
  await openSettings();

  await settings.getByRole('switch', { name: '动漫', exact: true }).uncheck();
  await expect.poll(() => page.evaluate(() => window.__queueAborted.toSorted())).toEqual(['anime']);
  await expect(page.getByRole('navigation', { name: '片库分类' }).getByRole('button', { name: '动漫' })).toHaveCount(0);
  await settings.getByRole('tab', { name: '补全设置', exact: true }).click();
  const storage = settings.getByRole('group', { name: '已补全资料与占用' });
  await expect(storage).toContainText('0 部');
  await storage.getByRole('button', { name: /^影片/ }).click();
  await settings.getByRole('button', { name: '清空影片补全资料', exact: true }).click();
  await settings.getByRole('button', { name: '确认清空影片', exact: true }).click();
  await expect(settings.getByRole('status').filter({ hasText: '已清空影片补全资料' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => [...new Set(window.__queueAborted)].toSorted())).toEqual(['anime']);
  const output = process.env.YYTV_H_TEST_OUTPUT;
  if (output) {
    await settings.screenshot({ path: path.join(output, 'h-settings-wide.png') });
    await page.setViewportSize({ width: 430, height: 680 });
    await settings.screenshot({ path: path.join(output, 'h-settings-narrow.png') });
    await expect.poll(() => settings.evaluate(node => node.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await expect.poll(() => tabs.evaluate(node => new Set([...node.children].map(tab => tab.getBoundingClientRect().top)).size)).toBe(1);
    await blockingTab.click();
    const reset = await settings.getByRole('button', { name: '清空规则', exact: true }).boundingBox();
    const save = await settings.getByRole('button', { name: '保存屏蔽规则', exact: true }).boundingBox();
    assert.ok(Math.abs(reset.y + reset.height / 2 - save.y - save.height / 2) < 2);
    await settings.screenshot({ path: path.join(output, 'h-settings-blocking-narrow.png') });
  }
  await settings.getByRole('button', { name: '关闭 H 设置' }).click();
  await tasks.click();
  await expect(queue.getByRole('switch', { name: '自动补全', exact: true })).toHaveAttribute('aria-checked', 'false');
  await page.evaluate(() => { window.__queueFail = true; });
  await queue.getByRole('button', { name: '一键补全' }).click();
  await expect(queue.getByRole('alert')).toContainText('补全取源网络连接失败，请检查启用 Clash 连接国际网站。');
  await expect(queue.getByRole('switch', { name: '自动补全', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => page.evaluate(() => window.__queueStarted.filter(section => section === 'anime').length)).toBe(1);
  await expect(queue.getByRole('button', { name: '取消全部任务' })).toBeDisabled();
  if (output) await queue.screenshot({ path: path.join(output, 'h-queue-narrow.png') });
}


async function javDbLoginUi(page) {
  const native = path.resolve(path.dirname(executablePath), '../Helpers/YYTV JavDB Login.app/Contents/MacOS/YYTV JavDB Login');
  assert.ok((await fs.stat(native)).isFile());
  const helperIsRunning = () => execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' })
    .split('\n').some(line => line === native);
  await page.getByRole('button', { name: '影片', exact: true }).click();
  await expect(page.getByText('登录 JavDB 后查看榜单', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '登录 JavDB', exact: true }).click();
  const rankPrompt = page.getByRole('dialog', { name: '登录后查看榜单', exact: true });
  await expect(rankPrompt).toBeVisible();
  await rankPrompt.getByRole('button', { name: '关闭登录提示', exact: true }).click();
  await expect(rankPrompt).toBeHidden();
  await page.locator('.adult-metadata-tasks > summary').click();
  const tasks = page.getByRole('region', { name: '补全任务' });
  await tasks.getByRole('button', { name: '一键补全' }).click();
  const prompt = page.getByRole('dialog', { name: '登录后执行一键补全', exact: true });
  await expect(prompt).toBeVisible();
  const login = prompt.getByRole('region', { name: 'JavDB 登录' });
  await expect(login.getByText('未登录', { exact: true })).toBeVisible();
  await login.getByRole('button', { name: '登录 JavDB', exact: true }).click();
  await expect(login.getByText(/保存会话/)).toBeVisible();
  await expect.poll(helperIsRunning).toBe(true);
  await prompt.getByRole('button', { name: '关闭登录提示', exact: true }).click();
  await expect.poll(helperIsRunning).toBe(false);
  assert.deepEqual(await page.evaluate(() => [window.__movieAutoRequests, window.__rankMetadataRequests.length]), [0, 0]);

}

async function cards(page, button) {
  await button('动漫').click();
  await button('源库').click();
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

async function savedCatalog(page, button) {
  await page.goto(origin + '/adult?section=movie&rank=catalog');
  const picker = page.getByRole('group', { name: '源库来源' });
  const source = index => picker.getByRole('button', { name: sources[index].name, exact: true });
  const canonical = page.getByRole('heading', { name: '已核实影片原名', exact: true });
  await expect(source(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '蓝湾影片 · 蓝湾片库', exact: true })).toBeVisible();
  await page.evaluate(() => window.__completeCatalogMetadata());
  await expect(page.getByText('这个源暂无待补全片目')).toBeVisible();
  await expect(canonical).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '蓝湾影片 · 东岸收藏', exact: true })).toHaveCount(0);
  await source(1).click();
  await expect(source(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '蓝湾影片 · 东岸收藏', exact: true })).toBeVisible();
  await expect(canonical).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText('这个源暂无待补全片目')).toBeVisible();
  await expect(canonical).toHaveCount(0);
  await page.setViewportSize({ width: 470, height: 850 });
  await expect.poll(() => picker.evaluate(node => node.scrollWidth > node.clientWidth &&
    node.getBoundingClientRect().right <= innerWidth)).toBe(true);
  if (process.env.YYTV_H_TEST_OUTPUT) {
    await picker.screenshot({ path: path.join(process.env.YYTV_H_TEST_OUTPUT, 'h-source-switcher-narrow.png') });
  }
  await page.setViewportSize({ width: 1200, height: 900 });

  await page.evaluate(async ({ legacyUrl, duplicateUrl }) => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('yytv-h-library');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('metadata', 'readwrite');
      const table = tx.objectStore('metadata');
      for (const [url, title, number] of [[legacyUrl, '历史补全影片', 'XY-88'], [duplicateUrl, '已核实影片原名', 'XY-120']]) {
        table.put({ id: JSON.stringify(['movie', url, 'legacy']), state: 'bound', method: 'auto',
          match: { id: 'jav321:' + number, provider: 'jav321', title, number, date: '2025-04-18' } });
      }
      table.put({ id: JSON.stringify(['movie', 'javdb:rank', 'XY-88']), state: 'bound', method: 'auto', rankOnly: true,
        match: { id: 'javdb:XY-88', provider: 'javdb', title: '历史补全影片', number: 'XY-88' } });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, { legacyUrl: sources[0].url, duplicateUrl: sources[2].url });
  // Hold same-page server navigation to reproduce a busy local service without blocking catalogue data.
  const routeRequests = [];
  let releaseRoute;
  const routeGate = new Promise(resolve => { releaseRoute = resolve; });
  const samePageFlight = url => url.pathname === '/adult' && url.searchParams.has('_rsc');
  const holdFlight = async route => {
    routeRequests.push(route.request().url());
    await routeGate;
    await route.continue().catch(() => {});
  };
  const clickTab = async name => {
    const box = await button(name).boundingBox();
    assert.ok(box, 'H subpage button is visible');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await page.route(samePageFlight, holdFlight);
  try {
    for (let i = 0; i < 5; i++) {
      await clickTab('片库');
      await expect(button('片库')).toHaveAttribute('aria-pressed', 'true', { timeout: 1800 });
      await expect(canonical).toBeVisible();
      await clickTab('源库');
      await expect(button('源库')).toHaveAttribute('aria-pressed', 'true', { timeout: 1800 });
      await expect(picker).toBeVisible();
    }
    assert.equal(routeRequests.length, 0, 'Switching an H subpage should not wait on server navigation');
  } finally {
    releaseRoute();
    await page.unroute(samePageFlight, holdFlight);
  }

  await openSourceRank(page, button, '影片浏览榜');
  await expect(canonical).toBeVisible();
  await button('片库').click();
  await expect(picker).toHaveCount(0);
  await expect(canonical).toHaveCount(1);
  const tagFilter = page.getByRole('region', { name: '片目标签筛选' });
  const tagOptions = tagFilter.getByRole('group', { name: '可筛选标签' });
  const tag = name => tagOptions.getByRole('button', { name, exact: true });
  await expect(tagOptions).toBeHidden();
  await tagFilter.getByRole('button', { name: '标签筛选' }).click();
  for (const name of ['有码', '无码', '欧美', 'FC2']) {
    await expect(tagOptions.locator('summary').getByText(name, { exact: true })).toBeVisible();
  }
  await tagOptions.locator('summary').getByText('有码', { exact: true }).click();
  await expect(tag('科幻')).toBeVisible();
  await tag('科幻').click();
  await expect(page.getByText('没有同时符合所选标签的片目')).toBeVisible();
  await tagFilter.getByRole('button', { name: '清空选择' }).click();
  await expect(tag('蓝湾片源标签')).toBeVisible();
  const canonicalCard = page.locator('.adult-media-card').filter({ has: canonical });
  await canonicalCard.getByRole('button', { name: /查看详情/ }).click();
  const canonicalDetail = page.getByRole('dialog', { name: '已核实影片原名 详情' });
  await expect(canonicalDetail.getByRole('group', { name: '片目标签' })).toHaveText('蓝湾片源标签');
  await page.evaluate(() => window.__completeFilmTags());
  await expect(canonicalDetail.getByRole('group', { name: '片目标签' })).toHaveText('奇幻悬疑眼镜');
  await canonicalDetail.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(tag('蓝湾片源标签')).toHaveCount(0);
  await expect(tagOptions.getByRole('heading', { name: '服装', exact: true })).toBeVisible();
  await expect(tag('眼镜')).toBeVisible();
  await expect(tag('メガネ')).toHaveCount(0);
  await expect(tag('奇幻')).toBeVisible();
  await tag('奇幻').click();
  await tag('悬疑').click();
  await expect(canonical).toBeVisible();
  await expect(page.getByRole('heading', { name: '历史补全影片' })).toHaveCount(0);
  await tagFilter.getByRole('button', { name: '清空选择' }).click();
  await expect(tag('奇幻')).toHaveAttribute('aria-pressed', 'false');
  const legacy = page.locator('.adult-media-card').filter({ hasText: '历史补全影片' });
  await expect(legacy).toBeVisible();
  await legacy.getByRole('button', { name: /查看详情/ }).click();
  const legacyDetail = page.getByRole('dialog', { name: '历史补全影片 详情' });
  await expect(legacyDetail.getByRole('button', { name: /^(播放正片|开始播放)$/ })).toBeEnabled();
  await legacyDetail.getByRole('button', { name: '关闭', exact: true }).click();
  const removeLegacy = legacy.getByRole('button', { name: '从片库移除《历史补全影片》', exact: true });
  await expect(removeLegacy).toBeVisible();
  await removeLegacy.click();
  await expect(legacy).toHaveCount(0);
  const removedNotice = page.getByRole('status').filter({ hasText: '已从片库移除《历史补全影片》' });
  await removedNotice.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(legacy).toBeVisible();
  await legacy.getByRole('button', { name: '从片库移除《历史补全影片》', exact: true }).click();
  await expect(legacy).toHaveCount(0);

  // Two selections can arrive before React paints the intermediate selection.
  const immediate = await page.getByRole('group', { name: '片库与榜单' }).evaluate(nav => {
    const length = history.length;
    const buttons = Array.from(nav.querySelectorAll('button'));
    buttons.find(button => button.textContent === '源库').click();
    const source = new URL(location.href).searchParams.get('rank') !== 'library';
    buttons.find(button => button.textContent === '片库').click();
    return { source, added: history.length - length, library: new URL(location.href).searchParams.get('rank') === 'library' };
  });
  await expect(button('片库')).toHaveAttribute('aria-pressed', 'true');
  assert.deepEqual(immediate, { source: true, added: 2, library: true });
  await page.goBack();
  await expect(button('源库')).toHaveAttribute('aria-pressed', 'true');
  await page.goForward();
  await expect(button('片库')).toHaveAttribute('aria-pressed', 'true');

  await page.evaluate(() => {
    const settings = JSON.parse(localStorage.getItem('libretv-settings'));
    Object.assign(settings.state, { customAPIs: [], selectedKeys: [], sourceChecks: {}, adultAutoMetadata: false });
    localStorage.setItem('libretv-settings', JSON.stringify(settings));
  });
  await page.reload();
  await expect(canonical).toBeVisible();
  await expect(legacy).toHaveCount(0);
  await page.goto(origin + '/adult?section=movie&rank=library&s=历史');
  const searchOrigins = page.getByRole('group', { name: '搜索结果来源' });
  await expect(legacy.getByText('榜单', { exact: true })).toBeVisible();
  await searchOrigins.getByRole('button', { name: '片库', exact: true }).click();
  await expect(legacy).toHaveCount(0);
  await expect(canonical).toHaveCount(0);

  await page.goto(origin + '/adult?section=anime&rank=library&s=' + encodeURIComponent('没有匹配的样例标题'));
  await expect(searchOrigins).toBeVisible();
  await expect(page.getByText(/未找到匹配片目|暂无已确认的匹配结果/)).toBeVisible();
  await page.goto(origin + '/adult?section=anime&rank=library');
  await tagFilter.getByRole('button', { name: '标签筛选' }).click();
  await expect(tag('科幻小说')).toBeVisible();
  await tag('科幻小说').click();
  await expect(page.getByText('没有同时符合所选标签的片目')).toBeVisible();

  const openBlocking = async () => {
    await page.locator('.adult-catalog-actions').getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'H 设置' });
    await settings.getByRole('tab', { name: '屏蔽设置' }).click();
    return settings;
  };
  const settings = await openBlocking();
  assert.deepEqual(await settings.locator('summary').allTextContents(), ['影片 · 有码', '影片 · 无码', '影片 · 欧美', '影片 · FC2', '动漫']);
  const search = settings.getByRole('searchbox', { name: '搜索可屏蔽标签' });
  await search.fill('Glasses');
  await settings.getByRole('region', { name: '影片 · 有码' }).getByRole('checkbox', { name: '眼镜', exact: true }).check();
  await expect(settings.getByRole('region', { name: '影片 · 欧美' }).getByRole('checkbox', { name: '眼镜', exact: true })).toBeChecked();
  await settings.getByRole('button', { name: '保存屏蔽规则' }).click();
  await expect(settings).toBeHidden();
  await openBlocking();
  await search.fill('眼镜');
  await expect(settings.getByRole('region', { name: '动漫' }).getByRole('checkbox', { name: '眼镜', exact: true })).toBeChecked();
  if (process.env.YYTV_H_TEST_OUTPUT) {
    await page.setViewportSize({ width: 430, height: 680 });
    await settings.screenshot({ path: path.join(process.env.YYTV_H_TEST_OUTPUT, 'h-full-blocking-tags.png') });
  }
  await settings.getByRole('button', { name: '关闭 H 设置', exact: true }).click();
  await page.goto(origin + '/adult?section=movie&rank=javdb');
  const rankCard = page.locator('.adult-media-card').filter({ hasText: '历史补全影片' });
  await rankCard.locator('.adult-action-poster').hover();
  await rankCard.getByRole('button', { name: '重新收录', exact: true }).click({ timeout: 5000 });
  await expect(rankCard.getByRole('button', { name: '资料已补全', exact: true })).toBeVisible({ timeout: 10000 });
  await button('片库').click();
  await expect(libraryTab(page, '已匹配')).toHaveAttribute('aria-pressed', 'true');
  await expect(legacy).toHaveCount(0);
  await libraryTab(page, '全部').click();
  await expect(legacy).toBeVisible();
}

async function metadata(page) {
  await page.goto(origin + '/adult?section=movie&s=蓝湾');
  const movie = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', {
    name: /^(蓝湾影片 · 蓝湾片库|已核实影片原名)$/,
  }) });
  const tasks = page.locator('.adult-metadata-tasks > summary');
  const status = page.getByRole('region', { name: '补全任务' });
  await expect(movie).toBeVisible();
  await expect(page.getByRole('heading', { name: '无番号影片', exact: true })).toBeVisible();
  await expect(tasks).toHaveAccessibleName('自动补全，4 项待处理');
  await expect(status).toBeHidden();
  await tasks.click();
  await expect(status).toContainText('正在补全');
  await expect(status).toContainText('完成 0');
  await expect.poll(() => page.evaluate(() => window.__metadataRequests)).toEqual([
    '蓝湾影片 · 蓝湾片库', '蓝湾影片 · 东岸收藏',
  ]);
  await tasks.press('Escape');
  await expect(status).toBeHidden();
  await expect(tasks).toBeFocused();
  await expect(movie.locator('.adult-media-cover img')).toHaveCount(0);
  const originalCard = await movie.elementHandle();
  await page.evaluate(() => window.__completeCatalogMetadata());
  await expect(movie.getByText('制作公司 · 自动资料社')).toBeVisible();
  await expect(movie.getByRole('heading', { name: '已核实影片原名', exact: true })).toBeVisible();
  await expect(movie.getByText('核实演员', { exact: true })).toBeVisible();
  await expect(movie.getByText('2025-04-18', { exact: true })).toBeVisible();
  await expect(movie.getByText('核实标签', { exact: true })).toBeVisible();
  await expect(movie.getByText('片源标签', { exact: true })).toHaveCount(0);
  await expect(movie.locator('.adult-media-cover img')).toHaveJSProperty('naturalWidth', 48);
  assert.equal(await movie.evaluate((node, previous) => node === previous, originalCard), true);
  await tasks.click();
  await expect(status).toContainText('未匹配 1');
  await expect(status).not.toContainText('待重试');
  await page.getByRole('heading', { name: 'H', exact: true }).click();
  await expect(status).toBeHidden();
  const movieSearches = () => page.evaluate(() => Number(localStorage.getItem('h-meta-movie-count')));
  await expect.poll(movieSearches).toBe(1);
  await page.reload();
  await expect(movie.getByText('制作公司 · 自动资料社')).toBeVisible();
  await expect.poll(movieSearches).toBe(1);
  await expect(status).toBeHidden();
  await movie.getByRole('button', { name: /查看详情/ }).click();
  const movieDetail = page.getByRole('dialog', { name: '已核实影片原名 详情', exact: true });
  await expect(movieDetail.getByText('2025-04-18', { exact: true })).toBeVisible();
  await expect(movieDetail.getByRole('button', { name: '查看 核实演员 的影片' })).toBeVisible();
  await expect(movieDetail.getByRole('button', { name: '查看 片源演员 的影片' })).toHaveCount(0);
  await expect(movieDetail.getByRole('group', { name: '片目标签' })).toHaveText('核实标签');
  await movieDetail.getByRole('button', { name: '关闭', exact: true }).click();
  if (process.env.YYTV_H_TEST_OUTPUT) {
    const output = process.env.YYTV_H_TEST_OUTPUT;
    await fs.mkdir(output, { recursive: true });
    await tasks.screenshot({ path: path.join(output, 'metadata-button.png') });
    await page.setViewportSize({ width: 430, height: 680 });
    await tasks.click();
    await expect.poll(() => status.evaluate(node => node.scrollWidth <= node.clientWidth &&
      node.getBoundingClientRect().left >= 0 && node.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await status.screenshot({ path: path.join(output, 'metadata-status-narrow.png') });
    await page.setViewportSize({ width: 1200, height: 900 });
  }
  await page.goto(origin + '/adult?section=anime&rank=catalog');
  const anime = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: '蓝湾动漫 · 蓝湾片库', exact: true }) });
  await expect(page.getByText('这个源暂无待补全片目')).toBeVisible();
  await expect(anime).toHaveCount(0);
  await page.getByRole('button', { name: '查看片库', exact: true }).click();
  await expect(anime.getByText('制作公司 · 自动动画社')).toBeVisible();
  const next = page.locator('.adult-media-card').filter({ hasText: '第二页动画' });
  await expect(next.getByText('制作公司 · 下一页动画社')).toBeVisible();
  await expect(page.getByRole('heading', { name: '已核实影片原名', exact: true })).toHaveCount(0);

  await anime.getByRole('button', { name: /查看详情/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('summary').filter({ hasText: /^资料匹配/ }).click();
  await dialog.getByRole('textbox', { name: '原片名或番號' }).fill('真实原名');
  await dialog.getByRole('button', { name: '搜索资料' }).click();
  await dialog.getByRole('button', { name: /真实原名.*绑定/ }).click();
  await expect(dialog.getByText('已保存匹配')).toBeVisible();
  await expect(dialog.getByText('手动动画社', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  const rebound = page.locator('.adult-media-card').filter({ has: page.getByRole('heading', { name: '真实原名', exact: true }) });
  await expect(rebound.getByText('制作公司 · 手动动画社')).toBeVisible();
  await page.reload();
  await expect(rebound.getByText('制作公司 · 手动动画社')).toBeVisible();
  await rebound.getByRole('button', { name: /查看详情/ }).click();
  await dialog.locator('summary').filter({ hasText: /^资料匹配/ }).click();
  await dialog.getByRole('button', { name: '解除绑定' }).click();
  await expect(dialog.getByText('已解除绑定')).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(rebound).toHaveCount(0);
  await page.getByRole('button', { name: '源库', exact: true }).click();
  await expect(anime.getByRole('heading')).toBeVisible();
  await expect(anime.getByText(/制作公司 · .*动画社/)).toHaveCount(0);
  await expect(next).toHaveCount(0);

}

async function startup(page, button) {
  await expect(button('短剧')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => window.__hStartupRequests.slice().sort())).toEqual([
    'anime', 'movie', 'short:hot', 'short:potential', 'short:recommend',
  ]);
  await page.evaluate(() => window.__allowHStartupCatalogs());
  const tasks = page.locator('.adult-metadata-tasks > summary');
  await expect(tasks).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__metadataRequests), []);
  await page.evaluate(() => window.__completeCatalogMetadata());

  for (const [section, title] of [['影片', '影片补全样例'], ['动漫', '动漫补全样例']]) {
    await button(section).click();
    await openSourceRank(page, button, section === '影片' ? '影片浏览榜' : '动漫浏览榜');
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__metadataRequests)).toContain(title);
    await tasks.hover();
    await expect(page.getByRole('region', { name: '补全任务' })).toContainText('优先补全榜单影片，完成后存入片库。');
    await page.mouse.move(0, 0);
    await button('片库').click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  await page.goto(origin + '/adult');
  await expect.poll(() => page.evaluate(() => window.__hStartupRequests.length)).toBe(5);
  await page.evaluate(() => window.__allowHStartupCatalogs());
  await expect(page.getByText('热榜示例短剧', { exact: true })).toBeVisible();
  await expect(tasks).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__metadataRequests), []);
}

async function personal(page, button) {
  const h = id => page.getByRole('navigation', { name: '片库分类' }).getByRole('button', { name: id, exact: true });
  const card = name => page.locator('.adult-action-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const shortName = '热榜示例短剧', movieName = '蓝湾影片 · ' + sources[0].name;
  await card(shortName).locator('.adult-action-poster').hover();
  await card(shortName).getByRole('button', { name: '加入收藏', exact: true }).click();
  await expect(card(shortName).getByRole('button', { name: '取消收藏', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await h('影片').click();
  await openSourceRank(page, button, '影片浏览榜');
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

async function lanBrowser(app, desktop, mediaOrigin) {
  const source = sources.at(-1);
  const favoriteItem = { vodId: '123456789', name: 'Mac 已收藏短剧', isAdult: true, typeName: 'AI成人漫剧',
    sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, hgMetadata: { tags: [], availableEpisodes: 1 } };
  const favoriteId = JSON.stringify(['short', source.url, favoriteItem.vodId]);
  const catalogSource = { ...sources[0], isAdult: true };
  const catalogEntries = [['movie', '31', '日本无码', 'Mac 补全影片'], ['anime', '32', '里番动漫', 'Mac 补全动漫']].map(
    ([section, typeId, typeName, title]) => {
      const item = { name: title + '片源', vodId: typeId, sourceKey: catalogSource.key, sourceName: catalogSource.name,
        sourceUrl: catalogSource.url, typeId, typeName, hSection: section, isAdult: true };
      return { id: JSON.stringify([section, catalogSource.url, item.vodId]), state: 'bound', method: 'auto', item,
        match: { id: 'javdb:fixture-' + typeId, provider: 'javdb', number: 'TV-' + typeId, title, date: '2026-01-01', tags: ['保留标签'] } };
    });
  const ordinary = [['movie', '本机电影源', '剧情片'], ['tv', '本机剧集源', '国产剧'], ['anime', '本机动漫源', '国产动漫']].map(
    ([kind, name, typeName]) => ({
      kind, typeName, title: '局域网验收' + name,
      source: { key: 'lan-' + kind, name, url: 'https://lan-' + kind + '.example.com/api', detail: 'https://lan-' + kind + '.example.com/detail',
        preferred: kind === 'movie', scope: kind === 'anime' ? 'anime' : undefined },
    }));
  const viewing = { id: favoriteId, section: 'short', item: favoriteItem, origin: favoriteItem, index: 0, episodeLabel: '第1集',
    episodeCount: 1, position: 4, duration: 12, completed: false, watchedAt: 100 };
  await desktop.addInitScript(({ origin, source, catalogSource, catalogEntries, ordinary }) => {
    if (location.origin !== origin || localStorage.getItem('h-lan-settings-seeded')) return;
    sessionStorage.setItem('yytv-h-visible', '1');
    localStorage.setItem('libretv-settings', JSON.stringify({ version: 7, state: {
      selectedKeys: [source.key, catalogSource.key, ...ordinary.map(({ source }) => source.key)], adultAutoMetadata: false,
      vodSourceTags: { names: [], assignments: Object.fromEntries(ordinary.map(({ source, kind }) => [source.url, kind])) },
      sourceChecks: { [catalogSource.key]: {
        fingerprint: JSON.stringify([catalogSource.url, '', null]), status: 'playable', ms: 12, checkedAt: Date.now(), categoryEvidence: 'catalog',
        categories: catalogEntries.map(({ item }) => ({ typeId: item.typeId, name: item.typeName, kind: 'adult', hSection: item.hSection })),
      } }, customAPIs: [source, catalogSource, ...ordinary.map(({ source }) => source), {
        key: 'general-local-fixture', name: '普通片源样例', url: 'https://general.example.com/api',
      }],
    } }));
    localStorage.setItem('h-lan-settings-seeded', '1');
  }, { origin, source, catalogSource, catalogEntries, ordinary });
  await desktop.evaluate(async ({ favoriteItem, favoriteId, catalogEntries, viewing }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('yytv-h-library', 30);
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => {
        for (const [name, index] of [['favorites', 'addedAt'], ['history', 'watchedAt'], ['metadata', 'retryAt']]) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: 'id' }).createIndex(index, index);
        }
      };
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(['favorites', 'metadata', 'history'], 'readwrite');
      transaction.objectStore('favorites').put({ id: favoriteId, section: 'short', item: favoriteItem, addedAt: 1 });
      for (const entry of catalogEntries) transaction.objectStore('metadata').put(entry);
      transaction.objectStore('history').put(viewing);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
  }, { favoriteItem, favoriteId, catalogEntries, viewing });
  await desktop.reload();
  await expect(desktop.getByRole('link', { name: 'H', exact: true })).toBeVisible();
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  await desktop.getByRole('button', { name: '局域网服务器 · 未启用', exact: true }).click();
  const panel = desktop.getByRole('dialog', { name: '局域网服务器', exact: true });
  const share = panel.getByRole('checkbox', { name: 'H', exact: true });
  await expect(share).not.toBeChecked();
  await panel.getByRole('spinbutton', { name: '访问端口', exact: true }).fill(String(port));
  await panel.getByRole('checkbox', { name: /设置访问密码/ }).check();
  await panel.getByLabel('访问密码', { exact: true }).fill('fixture-lan-password');
  await share.check();
  await panel.getByRole('button', { name: '启用服务器' }).click();
  await expect(panel.getByRole('status')).toContainText('服务器运行中');
  const status = await desktop.evaluate(() => window.libreTVDesktop.serverStatus());
  assert.equal(status.showAdultPage, true);
  const base = status.urls[0] || status.localUrl;
  const newWindow = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const browser = new BrowserWindow({ show: false, webPreferences: { partition: 'lan-browser-check', sandbox: true } });
    void browser.loadURL('about:blank');
  });
  const browser = await newWindow;
  await browser.addInitScript(mediaOrigin => {
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, input, ...args) {
      const url = new URL(input, location.href);
      const upstream = url.origin === location.origin && url.pathname === '/api/proxy' ? url.searchParams.get('url') : null;
      return open.call(this, method, upstream?.startsWith(mediaOrigin + '/') ? upstream : input, ...args);
    };
  }, mediaOrigin);
  await browser.addInitScript(base => {
    if (location.origin !== base) return;
    localStorage.setItem('libretv-settings', JSON.stringify({ version: 7, state: {
      adultPageEnabled: false, customAPIs: [], selectedKeys: [], adultHiddenSections: [], adultAutoMetadata: false,
    } }));
  }, base);
  await browser.route('**/api/hg/ranks', route => {
    assert.equal(route.request().postDataJSON().source.key, source.key);
    return route.fulfill({ json: [{ position: 1, item: favoriteItem }] });
  });
  await browser.route('**/api/hg/tags', route => route.fulfill({ json: [] }));
  await browser.route('**/api/adult-rankings**', route => route.fulfill({ json: { entries: [] } }));
  await browser.route('**/api/hg/playback?**', route => route.fulfill({ json: { url: mediaOrigin + '/index.m3u8', isHls: true, headers: {} } }));
  await browser.route('**/api/detail?**', route => {
    const params = new URL(route.request().url()).searchParams;
    const plain = ordinary.find(row => row.kind === params.get('id'));
    if (plain) {
      const source = JSON.parse(params.get('source'));
      assert.equal(source.key, plain.source.key);
      assert.equal(source.detail, plain.source.detail);
      return route.fulfill({ json: { videoInfo: { title: plain.title, typeName: plain.typeName },
        episodes: [mediaOrigin + '/index.m3u8'], episodeLabels: [plain.kind === 'movie' ? '正片' : '第1集'] } });
    }
    const entry = catalogEntries.find(row => row.item.vodId === params.get('id'));
    const item = entry?.item ?? favoriteItem;
    assert.equal(JSON.parse(params.get('source')).key, item.sourceKey);
    return route.fulfill({ json: { videoInfo: { title: item.name, cover: '', typeName: item.typeName, typeId: item.typeId, isAdult: true },
      episodes: [entry ? mediaOrigin + '/index.m3u8' : '/api/hg/playback?src=fixture&id=123456789&ep=1'],
      episodeLabels: ['第1集'] } });
  });
  const pageUrl = base + '/adult';
  assert.equal((await browser.request.get(base + '/api/hg/ranks')).status(), 401);
  assert.equal((await browser.request.get(base + '/api/lan/vod-sources')).status(), 401);
  assert.equal((await browser.goto(pageUrl)).status(), 200);
  const link = browser.getByRole('link', { name: 'H', exact: true });
  const login = browser.getByRole('dialog', { name: '访问验证' });
  await expect(login).toBeVisible();
  await expect(link).toHaveCount(0);
  await login.getByPlaceholder('密码').fill('fixture-lan-password');
  await login.getByRole('button', { name: '进入', exact: true }).click();
  await expect(link).toBeVisible();
  await expect(browser.getByRole('heading', { name: favoriteItem.name, exact: true })).toBeVisible();
  assert.equal(await browser.evaluate(() => !!window.libreTVDesktop), false);
  const shared = await browser.evaluate(() => fetch('/api/lan/h-library').then(response => response.json()));
  assert.deepEqual(shared.sources.map(entry => entry.key), [source.key, catalogSource.key]);
  assert.deepEqual(shared.favorites.map(entry => entry.id), [favoriteId]);
  assert.equal(shared.history[0].position, 4);
  const hNavigation = browser.getByRole('navigation', { name: '片库分类' });
  await hNavigation.getByRole('button', { name: '收藏', exact: true }).click();
  const favorites = browser.getByRole('region', { name: 'H 收藏' });
  await expect(favorites.getByRole('heading', { name: favoriteItem.name })).toBeVisible();
  await favorites.getByRole('button', { name: /查看详情/ }).click();
  const details = browser.getByRole('dialog', { name: favoriteItem.name + ' 详情' });
  await expect(details.getByRole('button', { name: '开始播放', exact: true })).toBeEnabled();
  const desktopRow = (table, id) => desktop.evaluate(({ table, id }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('yytv-h-library');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(table);
      const row = transaction.objectStore(table).get(id);
      row.onsuccess = () => resolve(row.result);
      row.onerror = () => reject(row.error);
      transaction.oncomplete = () => db.close();
    };
  }), { table, id });
  await details.getByRole('button', { name: '取消收藏', exact: true }).click();
  await expect(details.getByRole('button', { name: '加入收藏', exact: true })).toBeEnabled();
  await expect(favorites.getByRole('heading', { name: favoriteItem.name })).toHaveCount(0);
  assert.equal(await desktopRow('favorites', favoriteId), undefined);
  await details.getByRole('button', { name: '加入收藏', exact: true }).click();
  await expect(favorites.getByRole('heading', { name: favoriteItem.name })).toBeVisible();
  assert.ok(await desktopRow('favorites', favoriteId));
  await details.getByRole('button', { name: '关闭', exact: true }).click();
  const history = browser.getByRole('region', { name: 'H 观看历史' });
  await hNavigation.getByRole('button', { name: '观看历史', exact: true }).click();
  await expect(history.getByText('已看 33%')).toBeVisible();
  await history.getByRole('button', { name: /继续观看/ }).click();
  await browser.waitForURL('**/watch?**');
  await browser.waitForFunction(() => document.querySelector('video')?.currentTime >= 4);
  await expect.poll(async () => (await desktopRow('history', favoriteId))?.watchedAt, { timeout: 10000 }).toBeGreaterThan(100);
  await browser.setViewportSize({ width: 390, height: 760 });
  const video = browser.locator('video');
  const readVideo = () => video.evaluate(node => ({ muted: node.muted, volume: node.volume,
    paused: node.paused, time: node.currentTime, fullscreen: !!document.fullscreenElement }));
  assert.equal((await readVideo()).muted, true);
  await video.evaluate(node => node.pause());
  const frame = await video.boundingBox();
  await browser.mouse.move(frame.x + 40, frame.y + frame.height - 20);
  const audio = browser.getByRole('group', { name: '音量控制' });
  const sound = browser.getByRole('button', { name: '取消静音', exact: true }).filter({ visible: true });
  await sound.click();
  await expect(audio).toBeVisible();
  assert.equal((await readVideo()).muted, false);
  const volume = audio.getByRole('slider', { name: '音量', exact: true });
  await volume.focus();
  await volume.press('Home');
  await expect.poll(async () => (await readVideo()).muted).toBe(true);
  await volume.press('ArrowRight');
  await expect.poll(async () => ({ muted: (await readVideo()).muted, volume: (await readVideo()).volume }))
    .toEqual({ muted: false, volume: 0.01 });
  await volume.press('Escape');
  await expect(audio).toBeHidden();
  const at = target => video.evaluate((node, time) => {
    node.currentTime = time;
  }, target);
  await at(3);
  await browser.waitForFunction(() => { const v = document.querySelector('video'); return !v.seeking && v.currentTime === 3; });
  await browser.mouse.dblclick(frame.x + frame.width * 0.8, frame.y + frame.height * 0.4);
  await expect.poll(async () => (await readVideo()).time).toBeCloseTo(8, 1);
  assert.equal((await readVideo()).paused, true);
  assert.equal((await readVideo()).fullscreen, false);
  await browser.mouse.dblclick(frame.x + frame.width * 0.2, frame.y + frame.height * 0.4);
  await expect.poll(async () => (await readVideo()).time).toBeCloseTo(3, 1);
  await browser.mouse.dblclick(frame.x + frame.width * 0.2, frame.y + frame.height * 0.4);
  await expect.poll(async () => (await readVideo()).time).toBeCloseTo(0, 1);
  await browser.setViewportSize({ width: 1000, height: 800 });
  await browser.getByRole('button', { name: '返回 H' }).click();
  await expect(history.getByRole('heading', { name: favoriteItem.name })).toBeVisible();
  await history.locator('.adult-action-poster').hover();
  await history.getByRole('button', { name: '移除记录' }).click();
  await expect(history.getByText('还没有观看记录')).toBeVisible();
  assert.equal(await desktopRow('history', favoriteId), undefined);

  for (const [index, label] of ['影片', '动漫'].entries()) {
    const entry = catalogEntries[index];
    await hNavigation.getByRole('button', { name: label, exact: true }).click();
    await browser.getByRole('button', { name: '片库', exact: true }).click();
    const card = browser.locator('.adult-media-card').filter({ has: browser.getByRole('heading', { name: entry.match.title }) });
    await expect(card.getByText('番号')).toBeVisible();
    await expect(card.getByRole('button', { name: /从片库移除/ })).toHaveCount(0);
    await card.getByRole('button', { name: /查看详情/ }).click();
    const modal = browser.getByRole('dialog', { name: entry.match.title + ' 详情' });
    try {
      await expect(modal.getByRole('button', { name: /^(开始播放|播放正片|播放第 .+ 集)$/ })).toBeEnabled();
      await expect(modal.getByText('保留标签', { exact: true })).toBeVisible();
    } catch (error) {
      console.error('LAN catalog fixture:', await browser.getByRole('dialog').allTextContents());
      throw error;
    }
    await modal.getByRole('button', { name: '关闭', exact: true }).click();
  }
  const browserStatus = route => browser.evaluate(async path => (await fetch(path)).status, route);
  assert.equal(await browserStatus('/watch?kind=adult'), 200);
  assert.equal(await browserStatus('/api/javdb-accounts'), 403);
  await browser.getByRole('button', { name: '设置', exact: true }).click();
  const settings = browser.getByRole('dialog', { name: 'H 设置' });
  await expect(settings.getByRole('tab', { name: '屏蔽设置' })).toBeVisible();
  await expect(settings.getByRole('tab', { name: 'JAVDB账号管理' })).toHaveCount(0);
  await expect(browser.getByRole('button', { name: '下载管理', exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: '停止服务器' }).click();
  await share.uncheck();
  await panel.getByRole('button', { name: '启用服务器' }).click();
  await expect(panel.getByRole('status')).toContainText('服务器运行中');
  await browser.route('**/api/playback/probe', route => route.fulfill({ json: { playable: true, height: 720, latencyMs: 10 } }));
  const vodPath = '/api/lan/vod-sources';
  const catalog = await browser.evaluate(async path => {
    const response = await fetch(path);
    return { status: response.status, data: await response.json() };
  }, vodPath);
  assert.equal(catalog.status, 200, JSON.stringify(catalog.data.error));
  assert.deepEqual(catalog.data.sources.map(({ key, vodKinds }) => [key, vodKinds]), ordinary.map(({ source, kind }) => [source.key, [kind]]));
  assert.equal(catalog.data.sources[0].preferred, true);
  await browser.route('**/api/search/actor**', route => route.fulfill({ json: { items: [] } }));
  await browser.route(url => url.pathname === '/api/search', route => {
    const p = route.request().postDataJSON();
    const row = ordinary.find(({ title }) => title === p.wd);
    if (!row) return route.fulfill({ json: { list: [], failures: [] } });
    assert.deepEqual(p.sources.map(({ key }) => key), [row.source.key]);
    const result = { list: [{ sourceKey: row.source.key, sourceUrl: row.source.url, sourceName: row.source.name,
      vodId: row.kind, name: row.title, typeName: row.typeName }], failures: [] };
    return new URL(route.request().url()).searchParams.has('stream')
      ? route.fulfill({ body: JSON.stringify({ type: 'done', ...result }) + '\n' }) : route.fulfill({ json: result });
  });
  for (const { kind, title } of ordinary) {
    await browser.goto(base + '/?' + new URLSearchParams({ s: title, kind }));
    await expect(link).toHaveCount(0);
    await browser.getByRole('button', { name: new RegExp(title + '.*自动优选播放') }).first().click();
    const modal = browser.getByRole('dialog', { name: title + ' 详情' });
    await modal.getByRole('button', { name: /^(开始播放|播放正片)$/ }).click();
    await browser.waitForURL('**/watch?**');
    assert.equal(new URL(browser.url()).searchParams.get('kind'), kind);
    await browser.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
    if (kind === 'anime') {
      const frame = await browser.locator('video').boundingBox();
      await browser.mouse.move(frame.x + frame.width / 2, frame.y + frame.height - 25);
      await browser.getByRole('button', { name: '换源', exact: true }).first().click();
      const switcher = browser.getByRole('dialog', { name: '换源：' + title });
      await expect(switcher.getByRole('tab', { name: /本机动漫源/ })).toBeVisible();
    }
  }
  await panel.getByRole('button', { name: '停止服务器' }).click();
  const choices = panel.getByRole('group', { name: '网页显示栏目' });
  for (const label of ['电影', '剧集', '图书馆']) await choices.getByRole('checkbox', { name: label, exact: true }).uncheck();
  await choices.getByRole('checkbox', { name: '短片', exact: true }).check();
  await panel.getByRole('button', { name: '启用服务器' }).click();
  await expect(panel.getByRole('status')).toContainText('服务器运行中');
  await browser.goto(base + '/');
  await expect(browser.getByRole('link', { name: '短片', exact: true })).toBeVisible();
  await expect(browser.getByRole('tab', { name: '动漫', exact: true })).toBeVisible();
  for (const label of ['电影', '剧集']) await expect(browser.getByRole('tab', { name: label, exact: true })).toHaveCount(0);
  for (const label of ['图书馆', 'H']) await expect(browser.getByRole('link', { name: label, exact: true })).toHaveCount(0);
  assert.equal(await browserStatus('/library'), 404);
  assert.equal(await browserStatus('/?kind=movie'), 404);
  await browser.close();
  await panel.getByRole('button', { name: '停止服务器' }).click();
  await expect(panel.getByRole('status')).toContainText('服务器未启用');
}

(async () => {
  assert.ok(['navigation', 'cards', 'personal', 'metadata', 'saved-catalog', 'startup', 'short-tags', 'metadata-queue', 'javdb-login-ui', 'javdb-no-account', 'javdb-account-state', 'javdb-anime-scroll', 'favorite-covers', 'global-search', 'cover-binding', 'cover-source-scan', 'movie-source-scan', 'playback-batch', 'cover-storage', 'anime-linked-details', 'lan-browser'].includes(mode), 'Unknown H smoke test mode');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-h-page-'));
  let app, media;
  try {
    let mediaOrigin;
    if (mode === 'personal' || mode === 'lan-browser') {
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
    if (mode !== 'javdb-login-ui') await app.evaluate(({ ipcMain }, hasSession) => {
      ipcMain.removeHandler('libretv:javdb-login');
      ipcMain.handle('libretv:javdb-login', () => ({ hasSession }));
    }, mode !== 'javdb-no-account');
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForURL(origin + '/**');
    await page.waitForFunction(async () => (await fetch('/api/status').then(response => response.json())).verified);
    if (mode === 'lan-browser') {
      await lanBrowser(app, page, mediaOrigin);
      assert.deepEqual(errors, []);
      console.log('PASS H ' + mode);
      return;
    }
    await page.addInitScript(({ origin, sources, mode }) => {
      if (location.origin !== origin || localStorage.getItem('h-smoke-seeded')) return;
      const settings = JSON.parse(localStorage.getItem('libretv-settings') || '{"version":7}');
      const categories = [{ typeId: '31', name: '日本无码', kind: 'adult' }, { typeId: '32', name: '里番动漫', kind: 'adult' }];
      const sourceChecks = Object.fromEntries(sources.filter(source => !source.hg).map(source => [source.key, {
        fingerprint: JSON.stringify([source.url, '', null]), categories, status: 'playable',
        ms: 12, checkedAt: Date.now(), categoryEvidence: 'catalog',
      }]));
      sessionStorage.setItem('yytv-h-visible', '1');
      settings.state = { ...settings.state, customAPIs: sources, sourceChecks, selectedKeys: sources.map(source => source.key),
        adultMetadataChain: ['navigation', 'javdb-no-account', 'javdb-account-state', 'javdb-anime-scroll', 'global-search'].includes(mode) ? 'app' : 'web',
        adultContentFilters: { keywords: ['仅榜单命中屏蔽'], tags: ['母子', '父女', '轮乱', '乱伦'], presetVersion: 2 } };
      if (mode === 'navigation' || mode === 'saved-catalog') settings.state.adultMetadataTaskIntervalSeconds = 1;
      if (['javdb-anime-scroll', 'global-search', 'cover-binding', 'cover-source-scan', 'movie-source-scan', 'playback-batch', 'anime-linked-details'].includes(mode)) settings.state.adultAutoMetadata = false;
      if (['cover-source-scan', 'movie-source-scan', 'playback-batch'].includes(mode)) settings.state.selectedKeys = sources.slice(0, 3).map(source => source.key);
      localStorage.setItem('libretv-settings', JSON.stringify(settings));
      localStorage.setItem('h-smoke-seeded', '1');
    }, { origin, sources, mode });
    await page.addInitScript(({ synopsis, mode, mediaOrigin, expiredHgCover }) => {
      const original = window.fetch.bind(window);
      const metadataGate = new Promise(resolve => { window.__completeCatalogMetadata = resolve; });
      const startupGate = new Promise(resolve => { window.__allowHStartupCatalogs = resolve; });
      const playbackBatchGate = new Promise(resolve => { window.__finishPlaybackBatchFixture = resolve; });
      const tagGate = new Promise(resolve => { window.__completeFilmTags = resolve; });
      const javDbAccounts = [];
      let activeAccountId;
      window.__javDbSignIns = [];
      window.__hStartupRequests = [];
      window.__metadataRequests = [];
      window.__queueStarted = [];
      window.__movieAutoRequests = 0;
      window.__rankMetadataRequests = [];
      window.__rankSourceSearches = [];
      window.__rankSearchIncludedBackups = false;
      window.__queueAborted = [];
      window.__shortTagRequests = 0;
      window.__shortTagPages = [];
      window.__personalCoverRequests = [];
      window.__animeRankPages = [];
      window.__coverScanPages = [];
      window.__coverScanImages = 0;
      window.__coverLookupLog = [];
      window.__filmMatchSources = [];
      if (mode === 'metadata' || mode === 'playback-batch' || mode === 'anime-linked-details') {
        // React can assign an image URL via either the DOM property or its attribute.
        // Electron's app protocol is exercised separately by the cover route tests.
        const fixtureCover = value => String(value).startsWith('/api/adult-metadata?cover=') ? '/icons/icon-48.png' : value;
        const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src,
          set(value) { src.set.call(this, fixtureCover(value)); } });
        const setAttribute = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function (name, value) {
          return setAttribute.call(this, name, this instanceof HTMLImageElement && name === 'src' ? fixtureCover(value) : value);
        };
      }
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (mode === 'javdb-no-account' && ['/api/javdb-app', '/api/javdb-accounts', '/api/adult-rankings'].includes(url.pathname)) {
          return original(input, init);
        }
        if (mode === 'javdb-account-state') {
          if (url.pathname === '/api/javdb-app') {
            if (init?.method === 'POST') {
              activeAccountId = JSON.parse(init.body).accountId;
              window.__javDbSignIns.push(activeAccountId || 'background');
            } else if (init?.method === 'DELETE') {
              activeAccountId = undefined;
              window.__javDbSignIns.push('logout');
            }
            return Promise.resolve(Response.json({ configured: !!activeAccountId, accountId: activeAccountId }));
          }
          if (url.pathname === '/api/javdb-accounts') {
            if (init?.method !== 'POST') return Promise.resolve(Response.json({ accounts: javDbAccounts }));
            const { username } = JSON.parse(init.body);
            javDbAccounts.push({ id: username, username, addedAt: javDbAccounts.length });
            activeAccountId = username;
            window.__javDbSignIns.push('add:' + username);
            return Promise.resolve(Response.json({ accounts: javDbAccounts, configured: true, accountId: activeAccountId }));
          }
          if (url.pathname === '/api/javdb-app/captcha') {
            return Promise.resolve(Response.json({ image: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', captchaKey: 'fixture', captchaType: 'image' }));
          }
          if (url.pathname === '/api/adult-rankings') {
            return Promise.resolve(activeAccountId ? Response.json({ origin: 'JavDB', period: '榜单', entries: [
              { id: 'fixture', title: '已登录榜单样例', position: 1 },
            ] }) : Response.json({ error: '请先登录 JavDB' }, { status: 428 }));
          }
        }
        if (mode === 'anime-linked-details' && url.pathname === '/api/detail') {
          const vodId = url.searchParams.get('id');
          if (['ova-episode-5', 'ova-episode-6'].includes(vodId)) {
            if (vodId === 'ova-episode-5' && window.__hChangedAnimeDirectory) {
              return Promise.resolve(Response.json({ error: '片源暂不可用' }, { status: 503 }));
            }
            const source = JSON.parse(url.searchParams.get('source'));
            return Promise.resolve(Response.json({
              episodes: Array.from({ length: 6 }, (_, index) => 'https://media.example/ova-' + index + '.mp4'),
              episodeLabels: Array.from({ length: 6 }, (_, index) => index === 2 ? '第 3 集：终章' : '第 ' + (index + 1) + ' 集'),
              videoInfo: { title: '姐妹调教饲育者', hSection: 'anime', typeId: '32', typeName: '里番动漫',
                isAdult: true, cover: '/icons/icon-48.png', remarks: '全6集',
                sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
            }));
          }
          if (['linked-series', 'linked-series-episode-2', 'direct-anime', 'bundled-series'].includes(vodId)) {
            const source = JSON.parse(url.searchParams.get('source'));
            const bundled = vodId === 'bundled-series';
            const count = vodId === 'direct-anime' ? 1 : bundled ? 2 : 3;
            return Promise.resolve(Response.json({
              episodes: Array.from({ length: count }, (_, index) => 'https://media.example/' + index + '.mp4'),
              episodeLabels: bundled ? (window.__hChangedAnimeDirectory ? ['#3', '#4'] : ['＃2', '第 1 話'])
                : Array.from({ length: count }, (_, index) => '第 ' + (index + 1) + ' 集'),
              videoInfo: { title: count === 1 ? '直接收藏作品' : bundled ? '目录内两集合' : '源内三集合', hSection: 'anime', typeId: '32', typeName: '里番动漫',
                remarks: bundled ? '全２集' : count === 1 ? '更新至６集' : '更新至3集',
                isAdult: true, cover: '/icons/icon-48.png', cmsMetadata: { alternateTitle: '不用展示的别名', views: 1542 },
                sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
            }));
          }
        }
        if (url.pathname === '/api/javdb-app') return Promise.resolve(Response.json({ configured: true }));
        if (url.pathname === '/api/javdb-accounts') return Promise.resolve(Response.json({ accounts: [{ id: 'fixture', username: 'fixture' }] }));
        if (['cover-binding', 'cover-source-scan', 'movie-source-scan', 'playback-batch', 'javdb-anime-scroll'].includes(mode) && url.pathname === '/api/adult-metadata' && url.searchParams.has('cover')) {
          window.__coverScanImages++;
          window.__coverLookupLog.push((url.searchParams.has('local') ? 'cache:' : 'reference:') + url.searchParams.get('cover'));
          return original(location.origin + '/icons/icon-48.png');
        }
        if (['movie-source-scan', 'playback-batch'].includes(mode) && url.pathname === '/api/detail' && ['film-cover', 'film-name', 'film-name-alt'].includes(url.searchParams.get('id'))) {
          const source = JSON.parse(url.searchParams.get('source'));
          const title = url.searchParams.get('id') === 'film-cover' ? '其他译名' : '海风吹过旧灯楼';
          return Promise.resolve(Response.json({ episodes: ['https://images.example/film.mp4'], episodeLabels: ['正片'],
            videoInfo: { title, cover: '/icons/icon-48.png', desc: '<p>片源自带简介</p>', isAdult: true, typeId: '31', typeName: '日本无码',
              sourceKey: source.key, sourceName: source.name, sourceUrl: source.url } }));
        }
        if (['cover-binding', 'cover-source-scan', 'javdb-anime-scroll'].includes(mode) && url.pathname === '/api/detail') {
          const vodId = url.searchParams.get('id');
          const source = JSON.parse(url.searchParams.get('source'));
          const titles = { 'cover-ep1': '别称动画 第1集', 'cover-series': '中文合集', 'cover-series-alt': '另一家合集', 'anime-number-exact': '番号样例片源' };
          if (titles[vodId]) return Promise.resolve(Response.json({
            episodes: vodId === 'cover-ep1' ? [(mediaOrigin || 'https://media.example') + '/1.mp4'] : [(mediaOrigin || 'https://media.example') + '/1.mp4', (mediaOrigin || 'https://media.example') + '/2.mp4'],
            episodeLabels: vodId === 'cover-ep1' ? ['正片'] : ['第1集', '第2集'],
            videoInfo: { title: titles[vodId], typeId: '32', typeName: '里番动漫', isAdult: true,
              sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
          }));
        }
        if (url.pathname === '/api/adult-metadata' && init?.method === 'POST') {
          if (mode === 'anime-linked-details' && JSON.parse(init.body).mode === 'manual') return Promise.resolve(Response.json({
            candidates: [
              { id: 'javdb:AN-199', provider: 'javdb', title: '错误集数 #1', number: 'AN-199' },
              { id: 'javdb:AN-103', provider: 'javdb', title: '片库作品 #3', number: 'AN-103', series: '片库作品系列', tags: ['已核实标签'] },
            ],
          }));
          const request = JSON.parse(init.body);
          if (request.section === 'movie' && request.mode === 'auto') window.__movieAutoRequests++;
          if (mode === 'metadata-queue') {
            const { section } = JSON.parse(init.body);
            window.__queueStarted.push(section);
            if (window.__queueFail) return Promise.resolve(Response.json({ error: '资料源连接超时' }, { status: 504 }));
            return new Promise((resolve, reject) => {
              if (section === 'movie') window.__finishQueueFilm = () => resolve(Response.json({ candidates: [] }));
              init.signal.addEventListener('abort', () => { window.__queueAborted.push(section); reject(init.signal.reason); }, { once: true });
            });
          }
          if (mode !== 'metadata' && mode !== 'saved-catalog' && mode !== 'startup') return Promise.resolve(Response.json({ candidates: [] }));
          const { section, mode: requestMode, title, number } = JSON.parse(init.body);
          if (requestMode === 'tags') {
            return mode === 'saved-catalog' && number === 'XY-120'
              ? tagGate.then(() => Response.json({ candidates: [], tags: ['fantasy', '悬疑', 'メガネ'], javDbTagKeys: ['censored:c3:3'] }))
              : Promise.resolve(Response.json({ candidates: [], tags: [] }));
          }
          const base = { id: 'javdb:anime123', provider: 'javdb', title: '真实原名', studio: '手动动画社', episodes: 2 };
          if (requestMode !== 'auto') return Promise.resolve(Response.json({ candidates: [base] }));
          window.__metadataRequests.push(title);
          if (title === '蓝湾影片 · 东岸收藏') {
            return (mode === 'metadata' ? metadataGate : Promise.resolve()).then(() => Response.json({ candidates: [] }));
          }
          if (title.startsWith('蓝湾影片 · 西岸频道')) {
            localStorage.setItem('h-meta-failed-count', String(Number(localStorage.getItem('h-meta-failed-count')) + 1));
            return Promise.resolve(Response.json({ error: '资料源暂未响应' }, { status: 502 }));
          }
          const firstMovie = title === '蓝湾影片 · 蓝湾片库';
          if (firstMovie) localStorage.setItem('h-meta-movie-count', String(Number(localStorage.getItem('h-meta-movie-count')) + 1));
          const studio = title === '第二页动画' ? '下一页动画社' : section === 'movie' ? '自动资料社' : '自动动画社';
          const matched = { ...base, id: (section === 'movie' ? 'jav321:' : 'javdb:') + encodeURIComponent(title),
            provider: section === 'movie' ? 'jav321' : 'javdb', title, studio,
            ...(firstMovie && { title: '已核实影片原名', number: 'XY-120', cast: ['核实演员'], tags: mode === 'saved-catalog' ? [] : ['核实标签'],
              date: '2025-04-18', cover: location.origin + '/icons/icon-48.png' }) };
          const result = Response.json({ candidates: [], matched });
          return firstMovie || mode === 'startup' ? metadataGate.then(() => result) : Promise.resolve(result);
        }
        if (url.pathname === '/api/adult-rankings') {
          if (['javdb-anime-scroll', 'global-search'].includes(mode) && url.searchParams.get('rank') === 'javdb-anime' && init?.method !== 'POST') {
            const page = Number(url.searchParams.get('page') || '1');
            window.__animeRankPages.push(page);
            if (mode === 'javdb-anime-scroll' && page === 2 && window.__animeRankPages.filter(n => n === 2).length === 1) {
              return Promise.resolve(Response.json({ error: '临时错误' }, { status: 502 }));
            }
            const first = page === 1 ? 1 : (page - 1) * 48;
            return Promise.resolve(Response.json({ origin: 'JavDB 动漫', period: '最新发布', nextPage: page < (mode === 'javdb-anime-scroll' ? 6 : 5) ? page + 1 : undefined,
              entries: Array.from({ length: 48 }, (_, index) => {
                const id = first + index;
                const title = id === 84 ? 'OVA田舎にはこれくらいしか娯楽がない ＃1'
                  : id === 85 ? '统一搜索动漫' : id === 86 ? 'OVA田舎にはこれくらいしか娯楽がない ＃2' : '动漫样本 ' + id;
                if (mode === 'javdb-anime-scroll' && page === 6 && index < 2) return {
                  id: String(id), appId: String(id), title: index === 0 ? '旧年译名样例 #2' : '旧年番号样例',
                  date: '2023-12-01', ...(index === 0 ? { thumb: 'https://images.example/javdb-old.png', cover: 'https://images.example/javdb-old-full.png' } : { number: 'AN-821' }),
                };
                return { id: String(id), appId: String(id), title, date: (page === 6 ? '2023' : '2026') + '-12-01',
                  ...(mode === 'global-search' && id === 85 ? { number: 'AN-85' } : {}) };
              }) }));
          }
          if (mode === 'javdb-login-ui' && url.searchParams.get('rank') === 'javdb' && init?.method !== 'POST') {
            return Promise.resolve(Response.json({ error: '请登录 JavDB' }, { status: 428 }));
          }
          if (init?.method === 'POST') {
            const id = url.searchParams.get('id');
            window.__rankMetadataRequests.push(id);
            if (mode === 'global-search' && id === '1') return Promise.resolve(Response.json({
              match: { id: 'javdb:1', provider: 'javdb', title: '已单独补全的动漫' },
            }));
            const fixture = {
              ...(mode === 'saved-catalog' && { 'XY-88': { title: '历史补全影片' } }),
              'XY-120': { title: '榜单影片', tags: ['奇幻'] },
              'AN-123': { title: '核实动漫', number: 'AN-123', date: '2026-08-12', studio: '核实片商', series: '核实系列', score: 8.5, duration: '28 分钟' },
              'XY-999': { title: '由番号补齐的榜单片目', tags: ['科幻'] },
              '/v/verified': { title: '补查匹配影片', number: 'XY-998', date: '2026-03-12' },
              'XY-997': { title: '完整封面屏蔽样例', tags: ['乱伦'] },
              'XY-777': { title: '靠后的榜单影片', tags: ['奇幻'] },
            };
            const details = fixture[id];
            const number = details?.number ?? (id.startsWith('XY-') ? id : undefined);
            const match = details && number ? { ...details, number, id: 'javdb:' + number, provider: 'javdb' } : undefined;
            return Promise.resolve(Response.json(details ? { ...details, match } : null));
          }
          const rank = url.searchParams.get('rank');
          if (mode === 'global-search' && rank === 'javdb-daily') return Promise.resolve(Response.json({
            origin: 'JavDB 有码榜', period: '日榜', entries: [{ id: '808', title: '统一搜索影片', number: 'XY-808' }],
          }));
          if (rank === 'javdb' && ['startup', 'metadata-queue'].includes(mode)) {
            return Promise.resolve(Response.json({ origin: 'JavDB 有码榜', period: '周榜 · 高评价', entries: [] }));
          }
          const anime = { id: 'AN-123', number: 'AN-123', title: '榜单动漫', sourcePath: '/v/anime01' };
          const ranks = {
            javdb: { origin: 'JavDB 有码榜', period: '周榜 · 高评价', entries: [
              ...(mode === 'saved-catalog' ? [{ id: 'XY-88', title: '历史补全影片', number: 'XY-88', position: 1 }] : []),
              { id: 'XY-120', title: '榜单影片', number: 'XY-120', position: 3 },
              { id: 'XY-999', title: '无对应片源的影片', number: 'XY-999', position: 5 },
              { id: '/v/verified', title: '补查匹配影片', sourcePath: '/v/verified', position: 9 },
              { id: 'XY-122', title: '仅榜单命中屏蔽', number: 'XY-122', position: 10 },
              { id: 'XY-997', title: '完整封面屏蔽样例', number: 'XY-997', date: '2026-01-01', cover: 'https://fixture.example/poster.jpg', position: 11 },
              ...Array.from({ length: 12 }, (_, i) => ({ id: 'XY-' + (500 + i), title: '榜单待核对样例 ' + i, number: 'XY-' + (500 + i), position: 12 + i })),
              { id: 'XY-777', title: '靠后的榜单影片', number: 'XY-777', position: 30 },
            ] },
            'javdb-daily': { origin: 'JavDB 有码榜', period: '日榜 · 高评价', entries: [] },
            'javdb-monthly': { origin: 'JavDB 有码榜', period: '月榜 · 高评价', entries: [] },
            'javdb-anime': { origin: 'JavDB 动漫', period: '动漫分类', entries: mode === 'navigation' ? [anime] : [] },
          };
          return Promise.resolve(Response.json(ranks[rank]));
        }
        if (url.pathname === '/api/hg/ranks') {
          const { source, kind } = JSON.parse(init.body);
          if (mode === 'favorite-covers' && kind === 'hot') {
            return Promise.resolve(Response.json([
              ['hot', '热榜示例短剧', expiredHgCover], ['missing', '原本没有封面'],
              ['ok', '已有可用封面', location.origin + '/icons/icon-48.png'],
            ].map(([vodId, name, pic], index) => ({
              position: index + 1, item: { vodId, name, pic, typeName: 'AI成人漫剧', isAdult: true,
                sourceKey: source.key, sourceName: source.name, sourceUrl: source.url },
            }))));
          }
          if (mode === 'startup') window.__hStartupRequests.push('short:' + kind);
          return Promise.resolve(Response.json(kind === 'hot' ? [{
            item: { vodId: 'hot', name: '热榜示例短剧', typeName: 'AI成人漫剧', sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, isAdult: true, hgMetadata: { tags: mode === 'navigation' ? ['榜单专用词', '父女'] : ['榜单专用词'], availableEpisodes: 2 } },
            position: 1, metricValue: 80,
          }] : []));
        }
        if (url.pathname === '/api/hg/tags') {
          if (mode !== 'short-tags') return Promise.resolve(Response.json([]));
          if (++window.__shortTagRequests === 1) return Promise.resolve(Response.json({ error: '标签暂不可用' }, { status: 502 }));
          return Promise.resolve(Response.json([
            { name: '题材', tags: ['fantasy', '悬疑'] },
            { name: '其他题材', tags: ['奇幻', '科幻'] },
          ]));
        }
        if (mode === 'favorite-covers' && url.pathname === '/api/detail' && url.searchParams.get('hSection') === 'short') {
          window.__personalCoverRequests.push(url.searchParams.get('id'));
          return Promise.resolve(Response.json({ episodes: [], videoInfo: { cover: location.origin + '/icons/icon-48.png' } }));
        }
        if (['personal', 'metadata', 'saved-catalog'].includes(mode) && url.pathname === '/api/detail' && url.searchParams.get('kind') === 'adult') {
          const section = url.searchParams.get('hSection');
          const source = JSON.parse(url.searchParams.get('source'));
          const count = section === 'short' ? url.searchParams.has('fresh') ? 3 : 2 : 1;
          const titles = { short: '热榜示例短剧', movie: '蓝湾影片 · ' + source.name, anime: '蓝湾动漫 · ' + source.name };
          const types = { short: 'AI成人漫剧', movie: '日本无码', anime: '里番动漫' };
          return Promise.resolve(Response.json({
            episodes: Array.from({ length: count }, (_, i) => (mediaOrigin || 'https://fixture.example') + '/episode-' + (i + 1) + '/index.m3u8'),
            episodeLabels: Array.from({ length: count }, (_, i) => '第 ' + (i + 1) + ' 集'),
            videoInfo: { title: titles[section], typeName: types[section], typeId: section === 'movie' ? '31' : '32',
              sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, isAdult: true },
          }));
        }
        if (url.pathname !== '/api/search') return original(input, init);
        const { hSection, sources = [], browsePage, hgTag, wd, includeBackups, exactMovieNumber, fuzzyMovieTitle } = JSON.parse(init?.body || '{}');
        if (['javdb-anime-scroll', 'global-search'].includes(mode) && wd === '乡下几乎没有娱乐活动') {
          const [source] = sources;
          const item = { vodId: 'localized-1', name: '乡下几乎没有娱乐活动 第1集', hSection: 'anime', isAdult: true,
            typeId: '32', typeName: '里番动漫', sourceKey: source.key, sourceName: source.name, sourceUrl: source.url };
          return Promise.resolve(Response.json({ list: mode === 'global-search' ? [item] : [], failures: [] }));
        }
        if (['javdb-anime-scroll', 'global-search'].includes(mode) && wd === 'これくらいしか娯楽がない') {
          return Promise.resolve(Response.json({ list: [], failures: [] }));
        }
        if (mode === 'short-tags' && hSection === 'short' && browsePage) {
          const [source] = sources;
          const item = (vodId, name, tags) => ({ vodId, name, typeName: 'AI成人漫剧', isAdult: true,
            sourceKey: source.key, sourceName: source.name, sourceUrl: source.url, hgMetadata: { tags } });
          if (!hgTag) return Promise.resolve(Response.json({ list: [item('all', '未筛选短剧', [])], failures: [], hasMore: false }));
          const previousPageTwo = window.__shortTagPages.some(([, page]) => page === 2);
          window.__shortTagPages.push([hgTag, browsePage]);
          if (browsePage === 2 && !previousPageTwo) return Promise.resolve(Response.json({ list: [], failures: [{ sourceKey: source.key }], hasMore: true }));
          const rows = browsePage === 1 ? Array.from({ length: 18 }, (_, index) => item('short-' + index, '单标签样例 ' + (index + 1), []))
            : browsePage === 2 ? [item('solo', '第二页无交集', ['fantasy'])]
            : [item('match', '后续页多标签短剧', ['悬疑']), item('blocked', '已屏蔽的多标签短剧', ['悬疑', '父女'])];
          return Promise.resolve(Response.json({ list: rows, failures: [], hasMore: browsePage < 3 }));
        }
        if (['movie-source-scan', 'playback-batch'].includes(mode) && hSection === 'movie') {
          const [source] = sources;
          if (!source) return Promise.resolve(Response.json({ list: [], failures: [] }));
          const item = (vodId, name, pic) => ({ vodId, name, pic, hSection, isAdult: true, typeId: '31', typeName: '日本无码',
            sourceKey: source.key, sourceName: source.name, sourceUrl: source.url });
          if (!browsePage) {
            window.__filmMatchSources.push(sources.map(source => source.key));
            window.__coverLookupLog.push((exactMovieNumber ? 'number:' : fuzzyMovieTitle ? 'name:' : 'unexpected:') + wd);
            if (mode === 'playback-batch' && wd === 'XY-999') return playbackBatchGate.then(() => Response.json({ list: [], failures: [] }));
            const list = wd === 'XY-998' ? [item('film-exact', 'XY-998 番号命中')]
              : wd === '海风吹过旧灯塔' ? [item('film-name', '海风吹过旧灯楼', '/icons/icon-48.png'),
                ...(mode === 'playback-batch' ? [item('film-name-alt', '海风吹过旧灯塔 · 暮版', '/icons/icon-48.png')] : []),
                item('film-wrong-name', 'XY-887 海风吹过旧灯塔 相同片名异号')] : [];
            return Promise.resolve(Response.json({ list, failures: [] }));
          }
          window.__coverScanPages.push([source.key, browsePage]);
          const active = source.key === 'h-fixture-2';
          const list = active && browsePage === 3 ? [
            item('film-cover', '其他译名', 'https://images.example/film-cover.png'),
            item('film-wrong-cover', 'XY-888 异号同封面', 'https://images.example/film-cover.png'),
          ] : [];
          return Promise.resolve(Response.json({ list, failures: [], hasMore: active && browsePage < 3 }));
        }
        if (mode === 'javdb-anime-scroll' && hSection === 'anime') {
          const [source] = sources;
          if (!source || !['h-fixture-0', 'h-fixture-1'].includes(source.key) || !browsePage) return Promise.resolve(Response.json({ list: [], failures: [] }));
          const item = (vodId, name, pic, cmsMetadata) => ({ vodId, name, pic, cmsMetadata, hSection, isAdult: true, typeId: '32', typeName: '里番动漫',
            sourceKey: source.key, sourceName: source.name, sourceUrl: source.url });
          if (source.key === 'h-fixture-1') return Promise.resolve(Response.json({ list: [
            item('excluded-cover', '排除源的同封面', 'https://images.example/excluded.png'),
          ], failures: [], hasMore: false }));
          return Promise.resolve(Response.json({ list: [
            item('cover-series', '中文合集', 'https://images.example/localized.png'),
            item('cover-ep1', '别称动画 第1集', 'https://images.example/wrong-episode.png'),
            item('anime-number-exact', '番号样例片源', undefined, { catalogNumber: 'AN-821' }),
          ], failures: [], hasMore: false }));
        }
        if (mode === 'cover-source-scan' && hSection === 'anime') {
          if (!browsePage) {
            window.__coverLookupLog.push('name:' + wd);
            const [source] = sources;
            const list = wd === '乡下几乎没有娱乐活动' ? ['1', '2'].map(episode => ({
              vodId: 'name-hit-' + episode, name: '乡下几乎没有娱乐活动 第' + episode + '集', isAdult: true,
              hSection: 'anime', typeId: '32', typeName: '里番动漫', sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
            })) : [];
            return Promise.resolve(Response.json({ list, failures: [] }));
          }
          if (sources.length !== 1) return Promise.resolve(Response.json({ list: [], failures: [], hasMore: false }));
          const [source] = sources;
          window.__coverScanPages.push([source.key, browsePage]);
          const isTarget = source.key === 'h-fixture-2' && browsePage === 3;
          return Promise.resolve(Response.json({ list: isTarget ? [{ vodId: 'cover-series-alt', name: '另一家合集',
            hSection: 'anime', typeId: '32', typeName: '里番动漫', isAdult: true, pic: 'https://images.example/localized.png',
            sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }] : [], failures: [],
            hasMore: source.key === 'h-fixture-2' && browsePage < 3 }));
        }
        if (mode === 'cover-binding' && wd === '动画封面样例') {
          return Promise.resolve(Response.json({ list: [], failures: [] }));
        }
        if (mode === 'cover-binding' && wd === '另一家合集') {
          const [source] = sources;
          return Promise.resolve(Response.json({ list: [{ vodId: 'cover-series-alt', name: '另一家合集', hSection: 'anime',
            typeId: '32', typeName: '里番动漫', isAdult: true, sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }], failures: [] }));
        }
        if (mode === 'global-search' && wd === '统一搜索') {
          const [source] = sources;
          const fixture = hSection === 'short' ? { vodId: 'global-short', name: '统一搜索短剧', typeName: 'AI成人漫剧' }
            : hSection === 'movie' ? { vodId: 'shared', name: '统一搜索影片', typeName: '日本无码', typeId: '31', cmsMetadata: { catalogNumber: 'XY-808' } }
            : { vodId: 'global-anime', name: '统一搜索动漫 · 片源原名', typeName: '里番动漫', typeId: '32', cmsMetadata: { catalogNumber: 'AN-85' } };
          return Promise.resolve(Response.json({ list: fixture ? [{ ...fixture, hSection, isAdult: true,
            sourceKey: source.key, sourceName: source.name, sourceUrl: source.url }] : [], failures: [] }));
        }
        if (hSection !== 'movie' && hSection !== 'anime') return Promise.resolve(Response.json({ list: [], failures: [] }));
        const movie = hSection === 'movie';
        if (mode === 'metadata' && browsePage && sources.length > 1) return Promise.resolve(Response.json({ list: [], failures: [] }));
        if (mode === 'startup' && browsePage === 1 && sources.length) {
          window.__hStartupRequests.push(hSection);
          const source = sources[0];
          const item = { vodId: 'startup', name: movie ? '影片补全样例' : '动漫补全样例', isAdult: true, hSection,
            typeName: movie ? '日本无码' : '里番动漫', typeId: movie ? '31' : '32', sourceKey: source.key, sourceName: source.name,
            sourceUrl: source.url, cmsMetadata: { views: 51, catalogNumber: movie ? 'XY-123' : undefined } };
          return startupGate.then(() => Response.json({ list: [item], failures: [], hasMore: false }));
        }
        const list = sources.map((source, index) => ({
          vodId: 'fixture', name: (movie ? '蓝湾影片' : '蓝湾动漫') + ' · ' + source.name,
          hSection, typeName: movie ? '日本无码' : '里番动漫', typeId: movie ? '31' : '32', isAdult: true,
          desc: synopsis, year: movie ? '2026' : undefined, actor: movie ? '片源演员' : undefined,
          cmsMetadata: { views: 51, ...(movie && { catalogNumber: 'XY-' + (120 + index), releaseDate: '2026-03-12',
            tags: [mode === 'saved-catalog' && source.key === 'h-fixture-0' ? '蓝湾片源标签' : '片源标签'] }) },
          sourceKey: source.key, sourceName: source.name, sourceUrl: source.url,
        }));
        if (mode === 'navigation' && !movie && list[0]) {
          list[0].cmsMetadata.catalogNumber = 'RJ00123456';
          list[0].cmsMetadata.tags = ['奇幻'];
        }
        if (mode === 'navigation' && movie && browsePage && list[0]) list[0].cmsMetadata.tags.push('父女');
        if (mode === 'navigation' && wd === 'XY-777' && list.length) {
          window.__rankSourceSearches.push(wd);
          window.__rankSearchIncludedBackups = includeBackups;
          return Promise.resolve(Response.json({ list: [{ ...list[0], vodId: 'late-rank', cmsMetadata: { catalogNumber: 'XY-777', tags: ['奇幻'] } }], failures: [] }));
        }
        if (mode === 'metadata' && movie && list.length) {
          list.push({ ...list[0], vodId: 'no-number', name: '无番号影片', cmsMetadata: { views: 20 } });
        }
        if (mode === 'navigation' && wd === 'XY-998' && list.length) {
          window.__rankSourceSearches.push(wd);
          return Promise.resolve(Response.json({ list: [{ ...list[0], vodId: 'rank-lookup', cmsMetadata: { catalogNumber: 'XY-998', tags: ['奇幻'] } }], failures: [] }));
        }
        const pagedAnime = mode === 'metadata' && hSection === 'anime' && typeof browsePage === 'number';
        if (pagedAnime && browsePage === 2 && list.length) return Promise.resolve(Response.json({
          list: [{ ...list[0], vodId: 'page-two', name: '第二页动画' }], failures: [], hasMore: false,
        }));
        return Promise.resolve(Response.json({ list, failures: [], hasMore: pagedAnime && browsePage === 1 }));
      };
    }, { synopsis, mode, mediaOrigin, expiredHgCover });
    await page.reload();
    const backgroundLogin = mode === 'javdb-no-account'
      ? page.waitForResponse(response => new URL(response.url()).pathname === '/api/javdb-app' && response.request().method() === 'GET')
      : undefined;
    await page.getByRole('link', { name: 'H', exact: true }).click();
    await page.setViewportSize({ width: 1200, height: 900 });
    const button = name => page.getByRole('button', { name, exact: true });
    if (mode === 'personal') await personal(page, button);
    else if (mode === 'startup') await startup(page, button);
    else if (mode === 'metadata') await metadata(page);
    else if (mode === 'saved-catalog') await savedCatalog(page, button);
    else if (mode === 'short-tags') await shortTags(page, button);
    else if (mode === 'javdb-login-ui') await javDbLoginUi(page);
    else if (mode === 'javdb-no-account') await javDbNoAccount(page, button, backgroundLogin);
    else if (mode === 'javdb-account-state') await javDbAccountState(page, button);
    else if (mode === 'javdb-anime-scroll') await javDbAnimeScroll(page, button);
    else if (mode === 'global-search') await globalSearch(page, button);
    else if (mode === 'cover-binding') await playbackBinding(page, button);
    else if (mode === 'cover-source-scan') await coverSourceScan(page, button);
    else if (mode === 'movie-source-scan') await movieSourceScan(page, button);
    else if (mode === 'playback-batch') await movieSourceScan(page, button, true);
    else if (mode === 'cover-storage') await sourceCoverStorage(page, profile);
    else if (mode === 'favorite-covers') await favoriteCovers(page, button);
    else if (mode === 'anime-linked-details') await animeLinkedDetails(page, button);
    else if (mode === 'metadata-queue') await metadataQueue(page, button);
    else await (mode === 'cards' ? cards : navigation)(page, button);
    assert.deepEqual(errors, []);
    console.log('PASS H ' + mode);
  } finally {
    await app?.close().catch(() => {});
    media?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
