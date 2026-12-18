const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readLocalShortDramaHistory, readLocalShortDramaWatched } = require('../hongguo-history.cjs');
const { Hongguo } = require('../hongguo.cjs');
const { LvguoAccount } = require('../lvguo-account.cjs');

test('local history projects episode four and later without changing the module files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-local-short-history-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataFile = path.join(root, 'data.json'), playbackFile = path.join(root, 'data.playback.json');
  const first = '7130123456789012345', third = '7130123456789012346', fourth = '7130123456789012347';
  const legacy = '7130123456789012348', accountOnly = '7130123456789012349', forgotten = '7130123456789012350';
  const entry = (vid_index, updatedAt, currentTime = 6) => ({ vid_index, updatedAt, currentTime, watched: true });
  const now = Date.now();
  const data = {
    series: [first, third, fourth, legacy, accountOnly, forgotten].map(series_id => ({
      series_id, series_title: series_id, total: 12, forgotten: series_id === forgotten,
    })),
    playback: { [fourth]: entry(3, now - 800), [legacy]: entry(5, now - 100) },
    accountHistory: { [accountOnly]: entry(20, now) },
  };
  const playback = {
    [first]: entry(1, now), [third]: entry(3, now), [fourth]: entry(4, now - 200, 9),
    [legacy]: entry(3, now - 300), [forgotten]: entry(9, now),
  };
  assert.deepEqual(await readLocalShortDramaHistory(root), []);
  await fs.writeFile(dataFile, JSON.stringify(data));
  await fs.writeFile(playbackFile, JSON.stringify(playback));
  const result = await readLocalShortDramaHistory(root);
  assert.deepEqual(result.map(({ seriesId, episode, seconds }) => ({ seriesId, episode, seconds })), [
    { seriesId: legacy, episode: 5, seconds: 6 }, { seriesId: fourth, episode: 4, seconds: 9 },
  ]);
  assert.equal(await fs.readFile(dataFile, 'utf8'), JSON.stringify(data));
  assert.equal(await fs.readFile(playbackFile, 'utf8'), JSON.stringify(playback));
});

test('projects both manual marks and recorded finales using the current episode total', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-local-short-watched-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataFile = path.join(root, 'data.json'), playbackFile = path.join(root, 'data.playback.json');
  const watched = '7130123456789012345', partial = '7130123456789012346', forgotten = '7130123456789012347';
  const removed = '7130123456789012348', unwatched = '7130123456789012349';
  const finished = '7130123456789012350', expanded = '7130123456789012351';
  const data = { series: [watched, partial, forgotten, removed, unwatched, finished, expanded].map(series_id => ({
    series_id, series_title: series_id, forgotten: series_id === forgotten,
    episode_count: series_id === expanded ? 3 : 2,
    episodes: [{ vid_index: 1, vid: '101' }, { vid_index: 2, vid: '102' }],
  })), playback: { [removed]: { yytvManualCompletedEpisodes: [1, 2] } } };
  const playback = {
    [watched]: { yytvManualCompletedEpisodes: [1, 2] },
    [partial]: { yytvManualCompletedEpisodes: [1] },
    [forgotten]: { yytvManualCompletedEpisodes: [1, 2] },
    [removed]: { vid_index: 1, currentTime: 23 },
    [unwatched]: { vid_index: 2, currentTime: 23, updatedAt: 100 },
    [finished]: { vid_index: 2, completedEpisode: 2, watched: true, updatedAt: 100 },
    [expanded]: { vid_index: 2, completedEpisode: 2, watched: true, updatedAt: 100 },
  };
  await fs.writeFile(dataFile, JSON.stringify(data));
  await fs.writeFile(playbackFile, JSON.stringify(playback));
  const rows = await readLocalShortDramaWatched(root);
  assert.deepEqual(rows.map(row => [row.seriesId, row.total]), [[watched, 2], [finished, 2]]);
  assert.equal(await fs.readFile(playbackFile, 'utf8'), JSON.stringify(playback));
});

test('cinema history uses signed-in records exclusively, including empty cloud history, and falls back when signed out', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-short-history-source-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const localId = '101', cloudId = '202';
  const now = Date.now();
  await fs.writeFile(path.join(root, 'data.json'), JSON.stringify({ series: [
    { series_id: localId, series_title: '本机短剧', total: 60 },
  ] }));
  await fs.writeFile(path.join(root, 'data.playback.json'), JSON.stringify({
    [localId]: { vid_index: 4, currentTime: 12, updatedAt: now, watched: true },
  }));
  const calls = [];
  let loggedIn = true;
  let failure;
  let items = [
    { seriesId: cloudId, title: '账号短剧', episodeIndex: 3, positionMs: 12500, time: now - 1000 },
    { seriesId: cloudId, title: '账号短剧', episodeIndex: 2, positionMs: 99000, time: now - 2000 },
    { seriesId: '203', title: '较新的账号短剧', vid: '333', time: now },
  ];
  const core = new LvguoAccount({ async call(action) {
    calls.push(action);
    if (action === 'me') return { data: loggedIn ? { loggedIn, profile: { uid: '12' } } : { loggedIn } };
    if (action === 'history.cloud') {
      if (failure) throw failure;
      return { data: { items } };
    }
    if (action === 'logout') return { data: {} };
    assert.fail(action);
  } }, { directory: root, AccountProgress: class { setAccount() {} }, onExpired() {} });
  const host = Object.assign(Object.create(Hongguo.prototype), {
    data: root, lvguo: { directory: root }, coreAccount: core,
    async ensureStarted() { calls.push('start'); this.starting = Promise.resolve(); },
  });
  const guest = await host.watchingHistory();
  assert.deepEqual(guest.rows.map(row => row.seriesId), [localId]);
  assert.deepEqual(calls, []);
  await fs.writeFile(path.join(root, 'session.json'), '{}');
  const account = await host.watchingHistory();
  assert.equal(account.accountId, '12');
  assert.deepEqual(account.rows.map(row => [row.seriesId, row.episode, row.seconds, row.timestamp]),
    [['203', 0, 0, now], [cloudId, 3, 12.5, now - 1000]]);
  assert.deepEqual(calls, ['start', 'me', 'history.cloud']);
  items = [];
  core.historyAt = 0;
  assert.deepEqual(await host.watchingHistory(), { accountId: '12', rows: [] });
  core.historyAt = 0;
  failure = Object.assign(new Error('offline'), { mediaStatus: 503 });
  await assert.rejects(host.watchingHistory(), /暂不可用/);
  failure.mediaStatus = 401;
  assert.deepEqual(await host.watchingHistory(), guest);
  loggedIn = false;
  core.statusAt = 0;
  assert.deepEqual(await host.watchingHistory(), guest);
});
