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
