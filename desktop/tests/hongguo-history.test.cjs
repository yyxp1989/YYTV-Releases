const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readLocalShortDramaHistory, readLocalShortDramaWatched } = require('../hongguo-history.cjs');
const { Hongguo } = require('../hongguo.cjs');
const { AccountProgress } = require('../hongguo/account-progress.cjs');
const { ShortPlayer } = require('../short-player.cjs');
const { ShortStore } = require('../short-store.cjs');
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
  } }, { directory: root, AccountProgress, onExpired() {} });
  const host = Object.assign(Object.create(Hongguo.prototype), {
    data: root, lvguo: { directory: root }, coreAccount: core,
    async ensureStarted() { assert.fail('history must not boot the player'); },
  });
  const guest = await host.watchingHistory();
  assert.deepEqual(guest.rows.map(row => row.seriesId), [localId]);
  assert.deepEqual(calls, []);
  await fs.writeFile(path.join(root, 'session.json'), '{}');
  const account = await host.watchingHistory();
  assert.equal(account.accountId, '12');
  assert.deepEqual(account.rows.map(row => [row.seriesId, row.episode, row.seconds, row.timestamp]),
    [['203', 0, 0, now], [cloudId, 4, 12.5, now - 1000]]);
  assert.deepEqual(calls, ['me', 'history.cloud']);
  items = [{ seriesId: cloudId, title: '账号短剧', episodeIndex: 29, positionMs: 15000, time: now + 1000 }];
  assert.deepEqual(await host.watchingHistory(), account);
  assert.deepEqual(calls, ['me', 'history.cloud']);
  const refreshed = await host.watchingHistory(true);
  assert.equal(refreshed.rows[0].episode, 30);
  assert.equal(refreshed.rows[0].seconds, 15);
  assert.deepEqual(await host.watchingHistory(), refreshed);
  assert.deepEqual(calls, ['me', 'history.cloud', 'history.cloud']);
  items = [];
  assert.deepEqual(await host.watchingHistory(true), { accountId: '12', rows: [] });
  core.historyAt = 0;
  failure = Object.assign(new Error('offline'), { mediaStatus: 503 });
  await assert.rejects(host.watchingHistory(), /暂不可用/);
  failure.mediaStatus = 401;
  assert.deepEqual(await host.watchingHistory(), guest);
  loggedIn = false;
  core.statusAt = 0;
  assert.deepEqual(await host.watchingHistory(), guest);
});

test('closing playback saves the exact account position before listing and resuming, even with stale cloud history', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-short-exit-'));
  const seriesId = '7690000000000000001', vid = '7690000000000000002';
  const series = { series_id: seriesId, series_title: '测试短剧', total: 6,
    episodes: [{ vid_index: 5, vid }, { vid_index: 6, vid: '7690000000000000003' }] };
  await fs.writeFile(path.join(root, 'data.json'), JSON.stringify({ series: [series] }));
  const cloud = { seriesId, title: series.series_title, episodeIndex: 4, positionMs: 9000, time: Date.now() - 60000 };
  const uploads = [];
  const account = new LvguoAccount({ async call(action, params) {
    if (action === 'history.cloud') return { data: { items: [cloud] } };
    if (action === 'progress.upload') { uploads.push(params.rows[0].pos); return { data: {} }; }
    assert.fail(action);
  } }, { AccountProgress, directory: path.join(root, 'account') });
  account.setAccount({id:'12'});
  const host = Object.assign(Object.create(Hongguo.prototype), {
    data: root, starting: true, coreAccount: account, services: new Map(), isActivePlayer: () => false,
  });
  host.store = await new ShortStore(host).ready();
  const player = host.player = new ShortPlayer(host, {});
  t.after(async () => {
    await account.finishYYTVProgress();
    await player.cache.close();
    await fs.rm(root, { recursive:true, force:true });
  });
  const starts = [];
  const save = (time, extra) => player.action('progress', { watch: player.watch, time, duration:90, ...extra });
  player.wc = { isDestroyed: () => false, send(name, data) { if (name === 'short:play') starts.push(data.start); },
    executeJavaScript: async () => save(35.625, {paused:true}) };
  await player.play({ seriesId, vidIndex:5 });
  await save(0, {start:true});
  await save(35);
  assert.equal((await host.watchingHistory()).rows[0].seconds,35);
  const closing = host.navigate();
  const history = await host.watchingHistory();
  await closing;
  assert.equal(player.watch,null);
  assert.deepEqual(history.rows.map(r => [r.episode,r.seconds]),[[5,35.625]]);
  assert.equal((await readLocalShortDramaHistory(root))[0].seconds,35.625);
  await host.services.get('play-account-history')(seriesId);
  assert.deepEqual(starts,[0,35.625]);
  await account.progress.flush();
  assert.deepEqual(uploads,[35625]);
  assert.equal((await account.history({refresh:true})).results[0].currentTime,35.625);
  cloud.time = Date.now() + 1000;
  cloud.positionMs = 4000;
  assert.equal((await account.history({refresh:true})).results[0].currentTime,35.625);
  account.setAccount({id:'13'});
  assert.equal(account.progress.checkpoints().length,0);
});

test('closing a detached mini player saves before stop and notifies the cinema list', async () => {
  const view = { addChildView() {}, removeChildView() {}, getBounds: () => ({ width:360, height:580 }) };
  class Mini extends require('node:events').EventEmitter {
    contentView = view;
    show() {}
    close() { this.emit('close'); }
  }
  const calls = [];
  const host = Object.assign(Object.create(Hongguo.prototype), {
    data:os.tmpdir(), services:new Map(), store:{data:{settings:{}}}, view:{setBounds() {}}, root:view,
    layout() {}, leavePlayerFullscreen() {}, setStageCrop() {}, onDetachedProgress:e=>calls.push(e.kind),
  });
  const player = host.player = new ShortPlayer(host, {BaseWindow:Mini});
  player.watch = 'watch';
  player.wc = {
    isDestroyed: () => false,
    executeJavaScript: async () => { await Promise.resolve(); assert.equal(player.watch,'watch'); host.send({kind:'progress'}); },
    send: name => { if (name === 'short:stop') calls.push('stop'); },
  };
  player.mini(true);
  player.mini(false);
  await host.savingProgress;
  assert.deepEqual(calls,['progress','stop']);
});

test('Core uses zero-based history, but cached rows and legacy pending uploads prefer a matching video ID', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-history-index-'));
  const seriesId = '7690000000000000001', vid = '7690000000000000002';
  const row = { seriesId, title:'测试', vid, episodeIndex:0, positionMs:12345, time: Date.now()-5000 };
  const series = { series_id:seriesId, series_title:row.title, total:2,
    episodes:[{vid:'7690000000000000003',vid_index:1},{vid,vid_index:2}] };
  let catalog;
  const sent = [];
  const account = new LvguoAccount({async call(action, params) {
    if (action === 'history.cloud') return {data:{items:[row]}};
    if (action === 'progress.upload') { sent.push(...params.rows); return {data:{}}; }
    assert.fail(action);
  }}, {AccountProgress, directory:root, getCatalog:()=>catalog});
  account.setAccount({id:'12'});
  t.after(async()=>{ await account.finishYYTVProgress(); await fs.rm(root,{recursive:true,force:true}); });
  const cached = (await account.history()).results[0];
  assert.equal(cached.vid_index,1);
  const host = {data:root, services:new Map(), coreAccount:account, send() {},
    store:{ready:async()=>{}, series:()=>undefined, resolve:async()=>series, data:{settings:{}}}};
  const player = new ShortPlayer(host,{});
  const starts = [];
  player.wc = {send:(name,value)=>{ if(name==='short:play') starts.push([value.episode,value.start]); }};
  await host.services.get('play-account-history')(seriesId);
  assert.deepEqual(starts,[[2,12.345]]);
  catalog = {series:key=>key===seriesId ? series : undefined};
  assert.equal((await account.history()).results[0].vid_index,2);
  assert.equal(cached.vid_index,1);
  const pending = {seriesId,vid,index:1,at:Date.now(),positionMs:21345};
  const sync = account.progress;
  sync.save(sync.active,new Map([[seriesId,pending]]));
  assert.equal((await account.history()).results[0].vid_index,2);
  await sync.flush();
  assert.deepEqual(sent.map(r=>[r.vid,r.index,r.pos]),[[vid,1,21345]]);
  assert.equal(pending.index,1);
  assert.equal((await account.history()).results[0].vid_index,2);
  await player.cache.close();
});

test('phone at 30 beats a newer desktop replay at 3 across list, normal resume, upload and restart', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-conflict-'));
  const seriesId = '7690000000000000001';
  const series = { series_id: seriesId, series_title: '跨设备', total: 40,
    episodes: Array.from({ length: 40 }, (_, i) => ({ vid_index: i + 1, vid: String(200 + i + 1) })) };
  await fs.writeFile(path.join(root, 'data.json'), JSON.stringify({ series: [series] }));
  const now = Date.now();
  const phone = { seriesId, vid: '230', index: 2, positionMs: 60000, time: now - 20000 };
  const recent = { seriesId, vid: '203', title: '跨设备', episodeIndex: 2, positionMs: 80000, time: now };
  const uploads = [], starts = [];
  let offline = false;
  const core = { async call(action, params) {
    if (action === 'history.cloud') {
      if (offline) throw Error('offline');
      return { data: { items: [recent], progress: [phone] } };
    }
    if (action === 'progress.upload') { uploads.push(...params.rows); return { data: { ok: true } }; }
    assert.fail(action);
  }};
  const host = { data:root, services:new Map(), send() {}, isActivePlayer:()=>false };
  host.store = await new ShortStore(host).ready();
  const open = () => {
    const account = new LvguoAccount(core, { directory:path.join(root,'account'), AccountProgress, getCatalog:()=>host.store });
    account.setAccount({id:'12'});
    host.coreAccount = account;
    return account;
  };
  let account = open();
  const player = new ShortPlayer(host, {});
  player.wc = { isDestroyed:()=>false, executeJavaScript:async()=>{}, send(name, data) { if (name==='short:play') starts.push([data.episode,data.start]); } };
  t.after(async () => { await host.coreAccount.finishYYTVProgress(); await player.cache.close(); await fs.rm(root,{recursive:true,force:true}); });
  const watch = async (index,time) => {
    await player.play({seriesId,vidIndex:index});
    await player.action('progress',{watch:player.watch,time,start:true,duration:100});
  };
  const flush = async () => { account.progress.active.nextAt = 0; await account.progress.flush(); };
  await watch(3,40);
  assert.equal((await account.history()).results[0].vid_index,30);
  await flush();
  assert.deepEqual(uploads,[]);
  await host.services.get('play-series')({seriesId, resume:true});
  await watch(3,50);
  assert.equal(host.store.playback[seriesId].vid_index,3);
  await watch(30,20);
  await flush();
  assert.deepEqual(uploads,[]);
  assert.deepEqual(starts,[[3,0],[30,60],[3,0],[30,0]]);
  await account.finishYYTVProgress();
  account = open();
  offline = true;
  await host.services.get('play-account-history')(seriesId);
  assert.deepEqual(starts.at(-1),[30,60]);
  await watch(30,65);
  await watch(3,75);
  await flush();
  assert.equal(account.progress.checkpoints()[0].positionMs,65000);
  assert.deepEqual(uploads,[]);
  await account.finishYYTVProgress();
  account = open();
  offline = false;
  await flush();
  assert.deepEqual(uploads.map(r=>[r.index,r.pos]),[[29,65000]]);
  await watch(31,10);
  phone.vid = '232';
  phone.time = now - 1000;
  await flush();
  assert.equal(uploads.length,1);
  await host.services.get('play-account-history')(seriesId);
  assert.deepEqual(starts.at(-1),[32,60]);
  await watch(33,12);
  await flush();
  assert.deepEqual(uploads.map(r=>[r.index,r.pos]),[[29,65000],[32,12000]]);
  account.setAccount({id:'13'});
  assert.equal(account.progress.best(seriesId),undefined);
});
