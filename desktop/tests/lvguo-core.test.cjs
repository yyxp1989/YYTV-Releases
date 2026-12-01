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
  const expectCachedHead = req.method === 'GET' && req.url === '/media/4.mp4';
  if ((req.headers['x-yytv-prefetched'] === '1') !== expectCachedHead) {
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
  createInterface({input: process.stdin}).on('line', line => {
    const { requestId, params } = JSON.parse(line);
    const id = params.id;
    const result = id === '3' ? { ok: false, status: 429 } : { ok: true, data: {
      url: origin + '/media/' + (id === '2' ? '1' : id) + '.mp4', codec: 'h265', shortSide: 720,
    } };
    console.log(JSON.stringify({ requestId, ...result }));
  });
});
`, { mode: 0o700 });
  const core = new LvguoCore(helper, directory);
  t.after(async () => {
    const closed = core.child ? once(core.child.process, 'exit') : null;
    core.stop();
    await closed;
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
  await assert.rejects(core.prepare('2', 'auto', AbortSignal.timeout(2500)), /媒体暂不可用/);
  await assert.rejects(core.prepare('3', 'auto', AbortSignal.timeout(2500)), isLvguoDenied);
  const canceled = AbortSignal.abort(new Error('取消播放'));
  await assert.rejects(core.prepare('1', 'auto', canceled), /取消播放/);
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
    if (action === 'history.cloud') return { data: { items: [row] } };
    if (action === 'favorites.list') return { data: { items: [row] } };
    if (action === 'reservations.list') return { data: { items: [{ ...row,
      itemId: vid, actualSeriesId: seriesId, online: false, publishText: '待上线' }] } };
    if (action === 'reservation.set') assert.deepEqual(params, { seriesId: vid, add: true, itemType: 3 });
    if (action === 'progress.upload') {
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
  assert.equal((await account.history()).results[0].currentTime, 4.3);
  assert.equal(parseLibrary((await account.readYYTVLibrary('favorites', accountId)).payload, 'favorites')[0].id, seriesId);
  const [reservation] = parseLibrary((await account.readYYTVLibrary('pending', accountId)).payload, 'pending');
  assert.deepEqual([reservation.seriesId, reservation.itemId], [seriesId, vid]);
  await account.writeYYTVLibrary('reserve', accountId, vid, true);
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
