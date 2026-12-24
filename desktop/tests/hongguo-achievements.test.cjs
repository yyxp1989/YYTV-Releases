const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ShortAchievementDetails, achievementDetails } = require('../hongguo-achievements.cjs');

test('requires identity, specific theme evidence, and a verified finale with no later season', () => {
  const detail = { success: true, series_id: '201', tags: ['高能生存', '无限流'], description: '神秘考试突然降临。' };
  const plan = { key: 'group:10', rows: [
    { id: '101', season: 1, title: '某短剧' }, { id: '201', season: 2, title: '某短剧第二季完结篇' },
  ], partial: false };
  assert.deepEqual(achievementDetails('201', detail, plan), {
    seriesId: '201', tags: ['高能生存', '无限流', '考试闯关'], shortSeason: { key: 'group:10', index: 2, finale: true },
  });
  for (const title of ['某短剧完结篇', '某短剧第二季完结']) {
    const rows = [plan.rows[0], { ...plan.rows[1], title }];
    assert.equal(achievementDetails('201', detail, { ...plan, rows }).shortSeason.finale, true);
  }
  assert.deepEqual(achievementDetails('999', detail, plan).tags, []);
  assert.deepEqual(achievementDetails('201', { ...detail, description: '他终于从学校毕业了' }).tags, detail.tags);
  assert.ok(achievementDetails('201', { ...detail, description: '玩家被迫参与游戏，她解构规则救回队友。' }).tags.includes('规则逃生'));
  assert.ok(!achievementDetails('201', { ...detail, description: '她在比赛里遵守规则。' }).tags.includes('规则逃生'));
  assert.equal(achievementDetails('201', detail, { ...plan, partial: true }).shortSeason.finale, false);
  assert.equal(achievementDetails('201', detail, { ...plan, rows: [...plan.rows, { id: '202', season: 2 }] }).shortSeason, undefined);
  assert.equal(achievementDetails('201', detail, { ...plan, rows: [...plan.rows, { id: '301', season: 3 }] }).shortSeason.finale, false);
});

test('revalidates previous season metadata even before the old cache expires', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-short-achievement-upgrade-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'details.json');
  const id = '7710172121787272217';
  await fs.writeFile(file, JSON.stringify([[id, { expires: Date.now() + 60_000, value: {
    seriesId: id, tags: [], shortSeason: { key: 'group:7697178304834440216', index: 1, finale: false },
  } }]]));
  const plan = { key: 'album:7697178304834440216', partial: false, rows: [
    { id: '7709356655997111320', season: 9, title: '毒帝无双3D版第九季' },
    { id, season: 10, title: '毒帝无双3D版第十季完结' },
  ] };
  const metadata = new ShortAchievementDetails(file, async () => ({ plan }), () => false);
  assert.deepEqual((await metadata.read([id]))[0].shortSeason, { key: plan.key, index: 10, finale: true });
});

test('reuses persisted details and bounds concurrent metadata lookups across batches', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-short-achievement-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'details.json');
  const requested = [];
  let active = 0, maximum = 0;
  const lookup = async seriesId => {
    requested.push(seriesId);
    maximum = Math.max(maximum, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return { detail: { series_id: seriesId, success: true, tags: ['漫剧'] }, plan: { rows: [], partial: false } };
  };
  const metadata = new ShortAchievementDetails(file, lookup, () => false);
  const [first, second] = await Promise.all([metadata.read(['1', '2', '3']), metadata.read(['2', '4'])]);
  assert.deepEqual(first.map(row => row.seriesId), ['1', '2', '3']);
  assert.deepEqual(second.map(row => row.seriesId), ['2', '4']);
  assert.deepEqual(requested, ['1', '2', '3', '4']);
  assert.equal(maximum, 2);
  const reopened = new ShortAchievementDetails(file, lookup, () => false);
  assert.deepEqual(await reopened.read(['2', '4']), second);
  assert.deepEqual(requested, ['1', '2', '3', '4']);
  assert.throws(() => reopened.read(['not-id']), /无效/);
  assert.throws(() => reopened.read(Array(13).fill('1')), /无效/);
});

test('uses the matching directory format and falls back to verified public labels', () => {
  const detail = { success: true, series_id: '201', yytv_format: '漫剧', tags: ['奇幻脑洞', '漫剧'] };
  const tags = (contentType, videoCategoryType, id = '201') =>
    achievementDetails('201', detail, null, { id, contentType, videoCategoryType }).tags;
  assert.deepEqual(tags(1, ''), ['真人剧', '奇幻脑洞']);
  assert.deepEqual(tags(1004, ''), ['漫剧', '奇幻脑洞']);
  assert.deepEqual(tags(1004, 'ai_video'), ['AI剧', '奇幻脑洞']);
  assert.deepEqual(tags(1004, 'ai_video', '202'), ['漫剧', '奇幻脑洞']);
  for (const core of [{ contentType: 1004 }, { contentType: 1004, videoCategoryType: 'unknown' },
    { contentType: 999, videoCategoryType: '' }]) {
    assert.deepEqual(achievementDetails('201', null, null, { id: '201', ...core }).tags, []);
  }
});

test('backfills formats in the previous cache without losing seasons or offline evidence', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-format-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'details.json');
  const shortSeason = { key: 'album:123', index: 3, finale: true };
  const expires = Date.now() + 86400000;
  await fs.writeFile(file, JSON.stringify(['101', '102'].map(seriesId => [seriesId, {
    version: 2, expires, value: { seriesId, tags: ['', '奇幻脑洞'], shortSeason },
  }])));
  const calls = [];
  const metadata = new ShortAchievementDetails(file, async (id, formatOnly) => {
    calls.push([id, formatOnly]);
    if (id === '102') throw Error('offline');
    return { core: { id, contentType: 1004, videoCategoryType: 'ai_video' } };
  }, () => false);
  const result = await metadata.read(['101', '102']);
  assert.deepEqual(result, [
    { seriesId: '101', tags: ['AI剧', '奇幻脑洞'], shortSeason },
    { seriesId: '102', tags: ['奇幻脑洞'], shortSeason },
  ]);
  assert.deepEqual(await metadata.read(['101', '102']), result);
  assert.deepEqual(calls, [['101', true], ['102', true]]);
  const saved = new Map(JSON.parse(await fs.readFile(file, 'utf8')));
  assert.equal(saved.get('101').expires, expires);
  assert.ok(saved.get('102').expires < expires);
});
