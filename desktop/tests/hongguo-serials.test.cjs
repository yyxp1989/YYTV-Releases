const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { ShortDramaSerials } = require('../hongguo-serials.cjs');

const card = { seriesId: '7718365126574754878', title: '第六季', total: 50, cover: '' };

async function fixture(t, watched = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-serials-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const notices = [];
  const info = { success: true, series_title: card.title, series_id: card.seriesId, series_status: 0, aired_episode_count: 50 };
  let reads = 0;
  const create = () => new ShortDramaSerials({
    file: path.join(root, 'serials.json'), watched: async () => watched,
    lookup: async () => { reads++; return info; },
    notify: row => notices.push(row.total), publish: () => {},
  });
  const serials = create();
  return { serials, info, notices, create, reads: () => reads };
}

test('reaching the current last episode follows it, but only finishing the finale retires it', async t => {
  const { serials, info, notices, reads } = await fixture(t);
  await serials.track(card, 50, false);
  assert.equal((await serials.snapshot())[0].status, 'ongoing');
  await serials.poll();
  assert.equal(reads(), 1);
  info.aired_episode_count = 100;
  info.series_status = 1;
  await Promise.all([serials.poll(true), serials.poll(true)]);
  assert.deepEqual(notices, [100]);
  assert.equal((await serials.snapshot())[0].unread, true);
  await serials.update(card.seriesId, false);
  await serials.track(card, 100, false);
  assert.equal((await serials.snapshot())[0].unread, false);
  await serials.track(card, 100, true);
  assert.deepEqual(await serials.snapshot(), []);
  await serials.poll(true);
  assert.equal(reads(), 2);
});

test('past manual marks follow ongoing seasons, without covering later episodes', async t => {
  const { serials, info, notices, create } = await fixture(t, [card]);
  await serials.poll();
  info.aired_episode_count = 100;
  await serials.poll(true);
  await serials.poll(true);
  assert.deepEqual(notices, [100]);
  const restarted = create();
  assert.equal((await restarted.snapshot())[0].total, 100);
  await restarted.track(card, 100, true);
  assert.equal((await restarted.snapshot())[0].unread, false);
  info.series_status = 1;
  await restarted.poll(true);
  assert.deepEqual(await restarted.snapshot(), []);
});

test('removal survives a late result, a restart and another manual mark', async t => {
  const { serials, create, notices } = await fixture(t, [card]);
  await serials.poll();
  let resolve;
  const waiting = new Promise(done => { resolve = done; });
  serials.lookup = () => waiting;
  const pending = serials.check(card.seriesId, true);
  await serials.update(card.seriesId, true);
  resolve({ success: true, series_id: card.seriesId, series_status: 0, aired_episode_count: 100 });
  await pending;
  const restarted = create();
  await restarted.track(card, 100, true);
  await restarted.poll(true);
  assert.deepEqual(await restarted.snapshot(), []);
  assert.deepEqual(notices, []);
});

test('unavailable or inconsistent responses retry without false alerts or premature removal', async t => {
  const { serials, info, notices } = await fixture(t);
  info.series_status = null;
  await serials.track(card, 50, true);
  assert.deepEqual(await serials.snapshot(), []);
  info.series_status = 0;
  await serials.poll(true);
  info.series_status = 1;
  info.aired_episode_count = 40;
  await serials.poll(true);
  info.series_id = '777';
  info.aired_episode_count = 90;
  await serials.poll(true);
  assert.equal((await serials.snapshot())[0].total, 50);
  assert.deepEqual(notices, []);
});

test('manual following starts at the current release without claiming a watch and can override removal', async t => {
  const { serials, info, notices, create } = await fixture(t);
  await serials.follow(card.seriesId);
  const [row] = await serials.snapshot();
  assert.equal(row.through, 0);
  assert.equal(row.total, 50);
  await serials.update(card.seriesId, true);
  const restarted = create();
  info.aired_episode_count = 100;
  await restarted.follow(card.seriesId);
  assert.deepEqual(notices, []);
  info.aired_episode_count = 110;
  await restarted.poll(true);
  await restarted.follow(card.seriesId);
  assert.deepEqual(notices, [110]);
  assert.equal((await restarted.snapshot())[0].unread, true);
});

test('manual following requires an ongoing response for exactly the requested season', async t => {
  const { serials, info } = await fixture(t);
  for (const status of [1, null, undefined]) {
    info.series_status = status;
    await assert.rejects(serials.follow(card.seriesId));
  }
  info.series_status = 0;
  await assert.rejects(serials.follow('999'));
  assert.deepEqual(await serials.snapshot(), []);
});

test('existing follows still receive higher episode counts during a status conflict, without retiring', async t => {
  const { serials, info, notices } = await fixture(t);
  await serials.track(card,50,true);
  info.series_status = undefined;
  info.aired_episode_count = 60;
  await serials.poll(true);
  await serials.poll(true);
  assert.deepEqual(notices,[60]);
  assert.equal((await serials.snapshot())[0].status,'ongoing');
  info.series_status = 1;
  await serials.track(card,60,true);
  assert.deepEqual(await serials.snapshot(),[]);
});

test('a missed initial lookup still notifies when the season ends with new episodes', async t => {
  const { serials, info, notices, create } = await fixture(t);
  info.success = false;
  await serials.track(card, 50, true);
  const restarted = create();
  Object.assign(info, { success:true, aired_episode_count:55, series_status:1 });
  await restarted.poll(true);
  await restarted.poll(true);
  assert.deepEqual(notices, [55]);
  assert.equal((await restarted.snapshot())[0].unread, true);
  await restarted.track(card, 55, true);
  assert.deepEqual(await restarted.snapshot(), []);
});
