const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { once } = require('node:events');
const { LvguoCore, isLvguoDenied } = require('../lvguo-core.cjs');
const { LvguoAccount } = require('../lvguo-account.cjs');
const { AccountProgress } = require('../hongguo/account-progress.cjs');
const { parseLibrary } = require('../hongguo-library.cjs');
const { parseCoreEpisodeDirectory } = require('../hongguo/episode-directory.cjs');

test('Core directory preserves long IDs and does not accept incomplete or ambiguous episodes', () => {
  const id = '7697459724635098174';
  const episode = { vid: '7697459724635098179', index: 3, locked: true };
  const detail = { id, title: '短剧', episodes: [episode], count: 1 };
  const [actual] = parseCoreEpisodeDirectory(detail, id).episodes;
  assert.deepEqual([actual.vid, actual.vid_index, actual.locked], [episode.vid, 3, true]);
  assert.throws(() => parseCoreEpisodeDirectory({ ...detail, count: 2 }, id), /不完整/);
  assert.throws(() => parseCoreEpisodeDirectory(detail, '19'), /不完整/);
  assert.throws(() => parseCoreEpisodeDirectory({ ...detail, episodes: [episode, episode] }, id), /重复或无效/);
});

test('Core search keeps page boundaries and filters duplicate or stale suggestions', async () => {
  const core = new LvguoCore('', '');
  const calls = [];
  core.call = async (action, params) => {
    calls.push([action, params]);
    return { data: action === 'suggest' ? { items: ['全球死考', ' 全球死考第一季 ', '全球死考第一季'],
      series: [{ title: '全球终考第二季' }, { title: '全球死考第一季' }] }
      : { items: [], page: params.page, more: false } };
  };
  assert.deepEqual(await core.searchCatalog(' 全球死考 ', 2), { items: [], page: 2, more: false });
  assert.deepEqual(await core.suggestCatalog('全球死考'), ['全球死考第一季', '全球终考第二季']);
  await assert.rejects(core.searchCatalog('全球死考', 51), /页码/);
  await assert.rejects(core.suggestCatalog(' '), /剧名/);
  assert.deepEqual(calls, [['search', { q: '全球死考', page: 2 }], ['suggest', { q: '全球死考' }]]);
});

test('concurrent detail readers share the Core request while retaining their own deadlines', async () => {
  const core = new LvguoCore('', '');
  const id = '7697459724635098174';
  const detail = { id, count: 1, episodes: [{ vid: '7697459724635098179', index: 1 }] };
  let release, calls = 0;
  core.call = () => {
    calls++;
    return new Promise(resolve => { release = resolve; });
  };
  const limited = core.directoryFor(id, { limit: 5 });
  const metadata = core.directoryFor(id);
  await assert.rejects(limited, { name: 'TimeoutError' });
  release({ data: detail });
  assert.equal(await metadata, detail);
  assert.equal(await core.directoryFor(id), detail);
  assert.equal(calls, 1);
});

test('Core comments preserve IDs and pagination and expose only the expected fields', async () => {
  const core = new LvguoCore('', '');
  const seriesId = '7697459724635098174', episodeId = '7697459724635098179';
  const calls = [];
  core.call = async (action, params) => {
    calls.push([action, params]);
    return { data: { items: [{ id: episodeId, text: '评论', avatar: 'not passed to renderer' }],
      cursor: 'next', has_more: true, total: 31 } };
  };
  const first = await core.episodeComments({ seriesId, episodeId });
  assert.deepEqual(first, { success: true, series_id: seriesId, episode_id: episodeId,
    items: [{ id: episodeId, content: '评论' }], next_cursor: 'next', has_more: true, total: 31 });
  const repeated = await core.episodeComments({ seriesId, episodeId, cursor: first.next_cursor });
  assert.equal(repeated.has_more, false);
  assert.equal((await core.episodeComments({ seriesId, episodeId, cursor: '中'.repeat(1400) })).success, false);
  assert.deepEqual(calls, [
    ['comments', { id: seriesId, vid: episodeId, cursor: '' }],
    ['comments', { id: seriesId, vid: episodeId, cursor: 'next' }],
  ]);
});

test('Core danmaku shares an in-flight timeline, preserves millisecond timing and retries partial results', async () => {
  const core = new LvguoCore('', '');
  const seriesId = '7697459724635098174', vid = '7697459724635098179';
  let calls = 0;
  core.call = async (action, params) => {
    assert.equal(action, 'danmaku');
    assert.deepEqual(params, { id: seriesId, vid });
    calls++;
    return { data: { items: [
      { text: '第一条', offsetMs: 1234, color: '#123ABC', mode: 'top' },
      { text: '第二条', offsetMs: 5678, color: 'bad', mode: 'other' },
    ], total: 2, partial: calls === 2 } };
  };
  const [sample, complete] = await Promise.all([
    core.episodeDanmaku({ seriesId, vid, limit: 1 }), core.episodeDanmaku({ seriesId, vid }),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(sample.items, [{ text: '第一条', time: 1.234, color: '#123ABC', mode: 'top' }]);
  assert.equal(sample.truncated, true);
  assert.deepEqual(complete.items[1], { text: '第二条', time: 5.678, color: '#FFFFFF', mode: 'scroll' });
  await core.episodeDanmaku({ seriesId, vid });
  assert.equal(calls, 1);
  const partial = await core.episodeDanmaku({ seriesId, vid, fresh: true });
  assert.deepEqual([partial.success, partial.partial, partial.items.length], [false, true, 2]);
  assert.equal((await core.episodeDanmaku({ seriesId, vid })).success, true);
  assert.equal(calls, 3);
});

test('interactive Core media stays behind the private Range bridge and retains denial status', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-lvguo-test-'));
  const helper = path.join(directory, 'core');
  await fs.writeFile(helper, `#!/usr/bin/env node
const http = require('node:http');
const { createInterface } = require('node:readline');
const bytes = Buffer.from('test-media');
const server = http.createServer((req, res) => {
  if (req.headers['x-yytv-media-token'] !== process.env.YYTV_LVGUO_MEDIA_TOKEN) {
    res.writeHead(403).end(); return;
  }
  if (req.headers['x-yytv-prefetched']) {
    res.writeHead(400).end(); return;
  }
  const [, start, end] = /bytes=(\\d+)-(\\d+)/.exec(req.headers.range);
  const chunk = bytes.subarray(+start, +end + 1);
  res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes.length,
    'Content-Type': 'video/mp4', 'Content-Length': chunk.length });
  res.end(req.method === 'HEAD' ? undefined : chunk);
});
server.listen(0, '127.0.0.1', () => {
  const origin = 'http://127.0.0.1:' + server.address().port;
  console.log(JSON.stringify({ ready: true, abi: 1, media: origin }));
  const calls = createInterface({input: process.stdin});
  calls.on('close', () => server.close());
  calls.on('line', line => {
    const { requestId, params } = JSON.parse(line);
    const id = params.id;
    const result = id === '3' ? { ok: false, status: 429 } : { ok: true, data: {
      url: origin + '/media/' + (id === '2' ? '1' : id) + '.mp4', codec: 'h265',
      shortSide: id === '5' ? 1080 : id === '6' ? 900 : 720,
    } };
    console.log(JSON.stringify({ requestId, ...result }));
  });
});
`, { mode: 0o700 });
  const core = new LvguoCore(helper, directory);
  t.after(async () => {
    await core.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const media = await core.prepare('1', '1080p', AbortSignal.timeout(2500));
  assert.equal(media.quality, '720p');
  const direct = await fetch(media.url, { signal: AbortSignal.timeout(2500) });
  assert.equal(direct.status, 403);
  const response = await core.stream(media, 'GET', 'bytes=2-5', AbortSignal.timeout(2500), () => {});
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 2-5/10');
  assert.equal(await response.text(), 'st-m');
  const prefetched = await core.prepare('4', 'auto', AbortSignal.timeout(2500), { prefetch: true });
  const firstRange = await core.stream(prefetched, 'GET', 'bytes=0-3', AbortSignal.timeout(2500), () => {});
  assert.equal(firstRange.status, 206);
  assert.equal(await firstRange.text(), 'test');
  const intermediate = await core.prepare('6', 'auto', AbortSignal.timeout(2500));
  assert.equal(intermediate.quality,'auto');
  const exact720 = await core.prepare('1', '720p', AbortSignal.timeout(2500), { exact720: true, fresh: true });
  assert.equal(exact720.quality, '720p');
  for (const id of ['5', '6']) {
    await assert.rejects(core.prepare(id, '720p', AbortSignal.timeout(2500), { exact720: true, fresh: true }), /所选清晰度暂无可用片源/);
  }
  await assert.rejects(core.prepare('2', 'auto', AbortSignal.timeout(2500)), /媒体暂不可用/);
  await assert.rejects(core.prepare('3', 'auto', AbortSignal.timeout(2500)), isLvguoDenied);
  const canceled = AbortSignal.abort(new Error('取消播放'));
  await assert.rejects(core.prepare('1', 'auto', canceled), /取消播放/);
  const exited = once(core.child.process, 'exit');
  await core.stop();
  assert.deepEqual(await exited, [0, null]);
});

test('Core account routes cloud changes and protects the existing per-account progress outbox', async t => {
  const accountId = '7697459724635098170';
  const seriesId = '7697459724635098174';
  const vid = '7697459724635098179';
  const row = { seriesId, title: '短剧', vid, episodeIndex: 3, positionMs: 4300, time: 1700000000000 };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-lvguo-cloud-'));
  const actions = [];
  let loggedIn = false, expired = false, uploads = 0;
  const core = { async call(action, params) {
    actions.push(action);
    if (action === 'me') return { data: { loggedIn, profile: { uid: accountId, name: '测试账户' } } };
    if (action === 'login.qr.start') return { data: { qr: 'data:image/png;base64,YWJj', token: 'mock-token' } };
    if (action === 'login.qr.poll') { loggedIn = true; return { data: { state: 'confirmed' } }; }
    if (action === 'logout') { loggedIn = false; return { data: {} }; }
    if (action === 'history.cloud') {
      const items = [row, { ...row, seriesId: '7697459724635098175' }];
      if (actions.filter(name => name === action).length % 2) items.reverse();
      return { data: { items } };
    }
    if (action === 'favorites.list') return { data: { items: [row] } };
    if (action === 'reservations.list') return { data: { items: [{ ...row,
      itemId: vid, actualSeriesId: seriesId, online: false, publishText: '待上线' }] } };
    if (action === 'reservation.set') assert.deepEqual(params, { seriesId: vid, add: actions.filter(name => name === 'reservation.set').length === 1, itemType: 3, expectedUid: accountId });
    if (action === 'progress.upload') {
      assert.equal(params.expectedUid, accountId);
      assert.equal(params.rows[0].index, 2);
      assert.equal(params.rows[0].pos, 8900);
      assert.equal(params.rows[0].vid, vid);
      uploads++;
    }
    if (action === 'favorite.set' && expired) throw Object.assign(new Error('expired'), { mediaStatus: 401 });
    return { data: { ok: true } };
  } };
  let expirationNotified = false;
  const account = new LvguoAccount(core, { AccountProgress, directory, onExpired: () => { expirationNotified = true; } });
  t.after(async () => { await account.finishYYTVProgress(); await fs.rm(directory, { recursive: true, force: true }); });
  assert.equal((await account.status()).signedIn, false);
  const login = await account.startLogin();
  assert.equal((await account.pollLogin(login.loginId)).status, 'signed-in');
  const first = (await account.history()).results;
  assert.equal(first[0].currentTime, 4.3);
  assert.deepEqual((await account.history({ refresh: true })).results, first);
  assert.equal(parseLibrary((await account.readYYTVLibrary('favorites', accountId)).payload, 'favorites')[0].id, seriesId);
  const [reservation] = parseLibrary((await account.readYYTVLibrary('pending', accountId)).payload, 'pending');
  assert.deepEqual([reservation.seriesId, reservation.itemId], [seriesId, vid]);
  await account.writeYYTVLibrary('reserve', accountId, vid, true);
  await account.writeYYTVLibrary('reserve', accountId, vid, false);
  assert.equal(actions.filter(name => name === 'reservation.set').length, 2);
  account.saveYYTVProgress({}, { series_id: seriesId, episodes: [{ vid, vid_index: 3 }] }, 3, 8.9,
    { yytvWatchStart: true, yytvWatchId: '00000000-0000-4000-8000-000000000001', duration: 90 });
  await account.progress.flush();
  assert.equal(uploads, 1);
  await assert.rejects(account.writeYYTVLibrary('favorites', '1', seriesId, true), /已变化/);
  assert.equal(actions.includes('favorite.set'), false);
  expired = true;
  await assert.rejects(account.writeYYTVLibrary('favorites', accountId, seriesId, true), /已过期/);
  assert.equal(expirationNotified, true);
  assert.equal((await account.status()).signedIn, false);
});
