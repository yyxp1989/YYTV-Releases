const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { AccountProgress, progressPayloads } = require('../hongguo/account-progress.cjs');

const series = { series_id: '7690000000000000001', episodes: [
  { vid: '7690000000000000002', vid_index: 1 },
  { vid: '7690000000000000003', vid_index: 2 },
] };
const watchA = 'cf76fa8d-146d-4368-afce-88636446fcab';
const watchB = '976e8df8-ac5c-4ea1-949c-c9523d8934d7';

async function fixture(t, override = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-account-progress-'));
  const sender = {};
  const sent = [];
  let now = 1_800_000_000_000;
  const options = {
    directory, now: () => now, readCloud: async () => new Map(),
    upload: async (account, records) => sent.push([account, records]), ...override,
  };
  const sync = new AccountProgress(options);
  t.after(async () => { await sync.close(); await fs.rm(directory, { recursive: true, force: true }); });
  return {
    sync, sent, options, advance: (ms = 15_000) => { now += ms; },
    play: (position, start = false, watch = watchA, index = 1) =>
      sync.capture(sender, series, index, position, { yytvWatchId: watch, yytvWatchStart: start }),
  };
}

test('uploads a verified episode and latest position on the current account using full precision IDs', async t => {
  const f = await fixture(t);
  f.sync.setAccount('11', 1);
  f.play(0, true);
  f.play(8.2);
  f.play(16.5);
  await f.sync.flush();
  const [[account, rows]] = f.sent;
  assert.equal(account, '11');
  assert.deepEqual(rows.map(row => [row.vid, row.index, row.positionMs]), [['7690000000000000002', 1, 16500]]);
  const payload = progressPayloads(rows);
  assert.equal(payload.progress.books[0].check_timestamp, true);
  assert.match(JSON.stringify(payload.history), /"book_id":7690000000000000001.*"vid":7690000000000000002/);
  f.advance();
  f.play(16.5);
  await f.sync.flush();
  assert.equal(f.sent.length, 1, 'a pause at the same position should not create another update');
});

test('guest playback and media started under a different account stay out of the active account', async t => {
  const f = await fixture(t);
  f.play(0, true);
  f.sync.setAccount('11', 1);
  f.play(22);
  await f.sync.flush();
  assert.equal(f.sent.length, 0);
  f.play(0, true, watchB);
  f.play(24, false, watchB);
  f.sync.setAccount('22', 2);
  f.play(30, false, watchB);
  await f.sync.flush();
  assert.equal(f.sent.length, 0);
  f.sync.setAccount('11', 3);
  await f.sync.flush();
  assert.equal(f.sent[0][1][0].positionMs, 24000);
  assert.equal(f.sent[0][0], '11');
});

test('pending progress survives an offline failure and a restart, and older records do not replace cloud progress', async t => {
  let online = false;
  let cloud = new Map();
  const sent = [];
  const f = await fixture(t, {
    readCloud: async () => { if (!online) throw new Error('offline'); return cloud; },
    upload: async (account, rows) => sent.push([account, rows]),
  });
  f.sync.setAccount('11', 1);
  f.play(10, true);
  await f.sync.flush();
  await f.sync.close();
  f.advance();
  online = true;
  const restored = new AccountProgress(f.options);
  try {
    restored.setAccount('11', 1);
    await restored.flush();
    assert.equal(sent[0][1][0].positionMs, 10000);
    cloud = new Map([[series.series_id, { index: 2, vid: series.episodes[1].vid, positionMs: 12000, at: 1_799_999_000_000 }]]);
    f.advance();
    restored.capture({}, series, 2, 4, { yytvWatchId: watchB, yytvWatchStart: true });
    await restored.flush();
    assert.equal(sent.length, 1);
  } finally { await restored.close(); }
});

test('a newer local checkpoint stays queued while the previous upload is in flight', async t => {
  const sent = [];
  const { promise: entered, resolve: begin } = Promise.withResolvers();
  const { promise: upload, resolve: release } = Promise.withResolvers();
  const f = await fixture(t, {
    upload: async (_account, rows) => { sent.push(rows[0].positionMs); begin(); await upload; },
  });
  f.sync.setAccount('11', 1);
  f.play(7, true);
  const flight = f.sync.flush();
  await entered;
  f.advance(1000);
  f.play(11);
  release();
  await flight;
  f.advance();
  await f.sync.flush();
  assert.deepEqual(sent, [7000, 11000]);
});

test('switching accounts aborts an old read and rate limiting postpones another request', async t => {
  const { promise: entered, resolve: begin } = Promise.withResolvers();
  let reads = 0;
  const f = await fixture(t, {
    readCloud: async (account, signal) => {
      reads++;
      if (account === '22') throw Object.assign(new Error('limited'), { status: 429 });
      begin();
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  f.sync.setAccount('11', 1);
  f.play(5, true);
  const flight = f.sync.flush();
  await entered;
  f.sync.setAccount('22', 2);
  await flight;
  assert.equal(f.sent.length, 0);
  f.play(12, true, watchB);
  await f.sync.flush();
  f.advance(60_000);
  await f.sync.flush();
  assert.equal(reads, 2);
});

test('recommendations only report after five actually watched distinct episodes of the same series', async t => {
  const { sync, sent, options } = await fixture(t);
  sync.setAccount('11', 1);
  const sender = {};
  const show = {
    ...series, episodes: [15, 21, 27, 32, 39, 42].map(index => ({ vid: String(100 + index), vid_index: index })),
  };
  const watch = (target, index, played = 4) => sync.capture(sender, target, index, 28, {
    yytvWatchId: watchA, yytvWatchStart: true, yytvPlayedSeconds: played,
  }, 'recommendation');
  for (const index of [15, 21, 27, 32, 15, 21]) watch(show, index);
  watch({ ...show, series_id: '123' }, 39);
  watch(show, 39, 0); // Resuming at 28 seconds is not new viewing.
  watch(show, 42, 2.99);
  await sync.flush();
  assert.equal(sent.length, 0);
  assert.deepEqual(await fs.readdir(options.directory), [], 'no pending upload below the threshold');

  sync.capture(sender, show, 42, 29, { yytvWatchId: watchA, yytvPlayedSeconds: 4 }, 'regular');
  await sync.flush();
  assert.equal(sent.length, 1, 'an existing watch keeps its recommendation origin');
  assert.deepEqual(sent[0][1].map(({ seriesId, index, positionMs }) => [seriesId, index, positionMs]), [[show.series_id, 42, 29000]]);
});

test('recommendation viewing does not carry across accounts and does not gate ordinary playback', async t => {
  const { sync, sent } = await fixture(t);
  const sender = {};
  const show = { ...series, episodes: [1, 2, 3, 4, 5].map(index => ({ vid: String(100 + index), vid_index: index })) };
  const watch = (index, origin = 'recommendation') => sync.capture(sender, show, index, 20, {
    yytvWatchId: watchB, yytvWatchStart: true, yytvPlayedSeconds: 8,
  }, origin);
  sync.setAccount('11', 1);
  for (const index of [1, 2, 3, 4]) watch(index);
  sync.setAccount('22', 2);
  watch(5);
  await sync.flush();
  assert.equal(sent.length, 0);
  watch(1, 'regular');
  await sync.flush();
  assert.deepEqual(sent.map(([account, rows]) => [account, rows[0].index]), [['22', 1]]);
});
