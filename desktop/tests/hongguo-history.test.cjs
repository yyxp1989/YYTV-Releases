const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readLocalShortDramaHistory, readLocalShortDramaWatched } = require('../hongguo-history.cjs');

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

test('projects manual short-drama completions even without a viewing-history timestamp', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-local-short-watched-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataFile = path.join(root, 'data.json'), playbackFile = path.join(root, 'data.playback.json');
  const watched = '7130123456789012345', partial = '7130123456789012346', forgotten = '7130123456789012347';
  const removed = '7130123456789012348', unwatched = '7130123456789012349';
  const data = { series: [watched, partial, forgotten, removed, unwatched].map(series_id => ({
    series_id, series_title: series_id, forgotten: series_id === forgotten,
    episodes: [{ vid_index: 1, vid: '101' }, { vid_index: 2, vid: '102' }],
  })), playback: { [removed]: { yytvManualCompletedEpisodes: [1, 2] } } };
  const playback = {
    [watched]: { yytvManualCompletedEpisodes: [1, 2] },
    [partial]: { yytvManualCompletedEpisodes: [1] },
    [forgotten]: { yytvManualCompletedEpisodes: [1, 2] },
    [removed]: { vid_index: 1, currentTime: 23 },
  };
  await fs.writeFile(dataFile, JSON.stringify(data));
  await fs.writeFile(playbackFile, JSON.stringify(playback));
  const rows = await readLocalShortDramaWatched(root);
  assert.deepEqual(rows.map(row => [row.seriesId, row.total]), [[watched, 2]]);
  assert.equal(await fs.readFile(playbackFile, 'utf8'), JSON.stringify(playback));
});
