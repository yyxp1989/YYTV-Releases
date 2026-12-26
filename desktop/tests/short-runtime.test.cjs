const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable, PassThrough } = require('node:stream');
const { ShortStore } = require('../short-store.cjs');
const { ShortDownloads } = require('../short-downloads.cjs');
const { ShortPlayer } = require('../short-player.cjs');
const { ShortPublic, catalog } = require('../short-public.cjs');

const id = '1234567890123456789';
async function fixture(t) {
  const data = await fs.mkdtemp(path.join(os.tmpdir(),'yytv-short-'));
  t.after(() => fs.rm(data,{ recursive:true, force:true }));
  const host = { data, services:new Map(), trackSerial() {}, lvguo:{}, log:assert.fail };
  const series = [{ series_id:id, series_title:'测试', total:2, episodes:[
    { vid_index:1, vid:'1234567' }, { vid_index:2, vid:'1234568', locked:true },
  ] }];
  await fs.writeFile(path.join(data,'data.json'),JSON.stringify({ series, settings:{ root:data }, extra:42 }));
  host.store = await new ShortStore(host).ready();
  return host;
}

test('public data validates routing, coalesces fetches and preserves decimal IDs', async () => {
  const html = page => '<script>window._ROUTER_DATA = '+JSON.stringify({ loaderData:{ page } })+';</script>';
  const page = { seriesDetail:{ series_id:id }, seriesSocialInfo:{reviews:{reviews:[{content:'剧评'}]}} };
  let calls = 0;
  const api = new ShortPublic(async () => { ++calls; return new Response(html(page)); });
  const [a,b] = await Promise.all([api.detail(id),api.detail(id)]);
  assert.equal(calls,1);
  assert.deepEqual(a.reviews,['剧评']);
  assert.equal(b.series_id,id);
  await assert.rejects(api.detail('123456'),/编号/);
  const data = { categoryRoute:{contentType:'comic-drama'}, pagination:{pageNum:1},
    recommendList:[{series_id:id},{series_id:1234567890123456700}] };
  assert.equal(catalog(html(data),{category:'comic-drama',page:1}).results.length,1);
  assert.throws(() => catalog(html(data),{category:'comic-drama',page:2}),/不匹配/);
});

test('serialized saves survive restart, manual undo retains real finishes', async t => {
  const h = await fixture(t);
  await Promise.all([h.store.progress(id,1,60,{duration:60,ended:true}),h.store.completion(id,true),
    h.store.change('data', data => { data.settings = { ...data.settings, cache_next_episode:false }; })]);
  const s = await new ShortStore(h).ready();
  assert.equal(s.data.extra,42);
  assert.equal(s.data.settings.cache_next_episode,false);
  assert.equal(s.history().results[0].currentTime,60);
  assert.equal((await s.completion(id)).markedWatched,true);
  assert.deepEqual((await s.completion(id,false)).episodes,[1]);
  await assert.rejects(s.progress(id,2,1,{}),/无效/);
  const file = path.join(h.data,'data.json');
  await fs.writeFile(file,'{');
  await assert.rejects(new ShortStore(h).change('data',() => {}));
  assert.equal(await fs.readFile(file,'utf8'),'{');
});

test('download skips locked episodes, resumes a short response and reuses the offline file', async t => {
  const h = await fixture(t);
  const queue = h.downloadQueue = new ShortDownloads(h,{});
  const ranges = [];
  h.lvguo.prepare = async () => ({quality:'1080p',size:6});
  h.lvguo.downloadStream = async (_, {headers}) => {
    ranges.push(headers.Range);
    return headers.Range ? { status:206, headers:{'content-range':'bytes 3-5/6'},data:Readable.from([Buffer.from('def')]) }
      : { status:200, data:Readable.from([Buffer.from('abc')]) };
  };
  assert.equal(await queue.enqueue(id),1);
  await Promise.all([...queue.jobs.values()].map(j => j.promise));
  assert.deepEqual(ranges,[undefined,'bytes=3-']);
  assert.equal(await queue.enqueue(id),0);
  assert.equal((await h.store.resolve(id,1)).series_id,id);
  assert.equal(await fs.readFile((await queue.local(id,1)).file,'utf8'),'abcdef');
  await queue.close();
});

test('stop and retry do not publish partial downloads', async t => {
  const h = await fixture(t);
  const q = new ShortDownloads(h,{});
  const ready = Promise.withResolvers();
  h.lvguo.prepare = async () => ({quality:'720p',size:3});
  h.lvguo.downloadStream = async () => { ready.resolve(); return {status:200,data:new PassThrough()}; };
  await q.enqueue(id);
  await ready.promise;
  const task = h.store.data.tasks[0];
  await q.action(task.id,'stop');
  await Promise.all([...q.jobs.values()].map(j=>j.promise));
  assert.equal(await q.local(id,1),null);
  assert.equal(h.store.data.tasks[0].status,'stopped');
  h.lvguo.downloadStream = async () => ({status:200,data:Readable.from([Buffer.from('abc')])});
  await q.action(task.id,'retry');
  await Promise.all([...q.jobs.values()].map(j=>j.promise));
  assert.equal(h.store.data.tasks[0].status,'completed');
  await q.close();
});

test('automatic playback reuses a matching 720p file while fixed 1080p requests a stream', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(() => p.cache.close());
  p.series = h.store.series(id);
  h.playerTarget = {id,episode:1};
  const dir = p.cache.directory;
  await fs.mkdir(dir);
  const file = path.join(dir, id + '_1_1234567_720p_' + p.codec + '.mp4');
  await fs.writeFile(file,'abc');
  await fs.symlink(file,file.replace('_720p_', '_1080p_'));
  const calls = [];
  h.preparePlayerMedia = async (vid,quality) => { calls.push([vid,quality]); return {quality}; };
  assert.equal((await p.source({quality:'1080p'})).quality,'720p');
  assert.equal(p.media.file,file);
  assert.equal(calls.length,0);
  assert.equal((await p.source({quality:'1080p',exact1080:true})).quality,'1080p');
  assert.deepEqual(calls,[['1234567','1080p']]);
});

test('cache protects playing files and fresh 720p refuses mismatched media', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(() => p.cache.close());
  p.series = h.store.series(id);
  h.playerTarget = {id,episode:2};
  h.lvguo.downloadStream = async () => ({data:Readable.from([Buffer.from('abc')])});
  p.cache.schedule(id,p.series.episodes[0],{quality:'1080p',size:3});
  await Promise.all([...p.cache.transfers.values()].map(job => job.job));
  h.playerTarget.episode = 1;
  await p.cache.summary(true,new Map());
  assert.equal(p.cache.file(id,1,'1234567','1080p').size,3);
  h.preparePlayerMedia = async () => ({quality:'1080p'});
  assert.equal((await p.source({quality:'720p',fresh:true,exact720:true})).failed,true);
  h.playerTarget = null;
  await p.cache.summary(true,new Map());
  assert.equal(p.cache.files.size,0);
});

test('export follows distinct comment cursors and keeps series reviews separate', async t => {
  const h = await fixture(t);
  const filePath = path.join(h.data,'out.txt');
  const p = new ShortPlayer(h,{dialog:{showSaveDialog:async()=>({filePath})}});
  t.after(() => p.cache.close());
  p.series = h.store.series(id);
  h.lvguo.episodeComments = async ({cursor}) => ({items:[{content:cursor || '第一条'}],has_more:true,next_cursor:'第二条'});
  h.lvguo.episodeDanmaku = async () => ({items:[{time:1,text:'测试弹幕'}]});
  h.public = { detail:async () => ({series_title:'剧名',reviews:['测试剧评']}) };
  await p.exportText({id,episode:1});
  assert.match(await fs.readFile(filePath,'utf8'),/第一条\n第二条\n\n弹幕\n\[1s\] 测试弹幕/);
  await p.exportText({id,episode:1},true);
  assert.equal(await fs.readFile(filePath,'utf8'),'剧名\n\n测试剧评');
});

test('3.8.6 player preferences survive upgrade without adding codec options to resolution', () => {
  const { shortPlayerPreferences } = require('../short-player/preferences.js');
  const values = new Map([
    ['hongguo:playback-preferences','{"rate":2,"volume":0.4,"muted":true}'],
    ['hongguo:video-enhancement','{"mode":"anime4k"}'],
    ['hongguo:online-quality','compat'],
    ['hongguo:comment-danmaku:v1','{"enabled":true,"fontSize":18,"opacity":80}'],
  ]);
  const read = () => shortPlayerPreferences({ getItem:key=>values.get(key) });
  assert.deepEqual(read(),{ vol:.4, rate:2, muted:true, quality:'auto', enhance:'anime', fit:'contain', danmaku:true, feedDanmaku:false, font:18, opacity:.8 });
  values.set('yytv-player-prefs','{"rate":1.75,"quality":"720p","muted":false}');
  assert.equal(read().rate,1.75);
  assert.equal(read().quality,'720p');
  assert.equal(read().muted,false);
  values.set('yytv-player-prefs','{"rate":"2","font":"18","vol":"0.6"}');
  assert.equal(read().rate,2);
  assert.equal(read().font,18);
  assert.equal(read().vol,.6);
  values.clear();
  values.set('yytv-player-prefs','{');
  assert.equal(read().vol,.5);
});

test('recommendation danmaku starts off independently and remembers an explicit choice', () => {
  const { shortPlayerPreferences } = require('../short-player/preferences.js');
  const read = prefs => shortPlayerPreferences({getItem:key=>key === 'yytv-player-prefs' ? JSON.stringify(prefs) : null});
  assert.equal(read({}).feedDanmaku, false);
  assert.equal(read({danmaku:true}).feedDanmaku, false);
  assert.equal(read({feedDanmaku:true}).feedDanmaku, true);
  assert.equal(read({feedDanmaku:true}).danmaku, false);
});

test('picture enhancement defaults to original and drops retired sharpening preferences', async () => {
  const { shortPlayerPreferences } = require('../short-player/preferences.js');
  const values = new Map();
  const mode = () => shortPlayerPreferences({ getItem:key=>values.get(key) }).enhance;
  assert.equal(mode(),'off');
  values.set('hongguo:video-enhancement','{"mode":"sharpen"}');
  assert.equal(mode(),'off');
  values.set('hongguo:video-enhancement','{"mode":"anime4k"}');
  for (const [saved,expected] of [['sharp','off'],['off','off'],['anime','anime']]) {
    values.set('yytv-player-prefs',JSON.stringify({ enhance:saved }));
    assert.equal(mode(),expected);
  }
  const html = await fs.readFile(path.join(__dirname,'../short-player/index.html'),'utf8');
  const menu = html.match(/<select id="enhance">(.*?)<\/select>/)[1];
  assert.deepEqual(Array.from(menu.matchAll(/<option value="([^"]+)">([^<]+)/g), m=>m.slice(1)),
    [['off','原画'],['anime','Anime4K 2×']]);
});

test('retired Anime4K options are dropped without resetting enhancement or per-series fit', () => {
  const { shortPlayerPreferences } = require('../short-player/preferences.js');
  const saved = {enhance:'anime', animeLevel:'L', animeMode:'soft', 'fit:123':'width'};
  const prefs = shortPlayerPreferences({getItem:key=>key==='yytv-player-prefs' ? JSON.stringify(saved) : null});
  assert.equal(prefs.enhance,'anime');
  assert.equal(prefs['fit:123'],'width');
  assert.ok(!('animeLevel' in prefs || 'animeMode' in prefs));
});

test('picture-in-picture defaults to system mode and remembers an explicit YYTV window', async t => {
  const h = await fixture(t);
  h.store.register(h.services);
  const prefs = h.services.get('yytv-playback-prefs');
  assert.equal(h.store.data.settings.picture_in_picture_mode,'native');
  await prefs({picture_in_picture_mode:'custom'});
  const restored = await new ShortStore(h).ready();
  assert.equal(restored.data.settings.picture_in_picture_mode,'custom');
});

test('short drama tabs default to hidden and persist independently', async t => {
  const h = await fixture(t);
  h.store.register(h.services);
  const prefs = h.services.get('yytv-playback-prefs');
  assert.equal((await prefs({show_history_tab:true})).show_reservations_tab,false);
  await prefs({show_reservations_tab:true});
  await prefs({show_history_tab:false});
  const restored = await new ShortStore(h).ready();
  assert.equal(restored.data.settings.show_history_tab,false);
  assert.equal(restored.data.settings.show_reservations_tab,true);
});

test('decoder preference persists separately and cached episodes cannot override it', async t => {
  const h = await fixture(t);
  h.store.register(h.services);
  const prefs = h.services.get('yytv-playback-prefs');
  assert.deepEqual(await prefs(),{playback_codec:'h265',cache_next_episode:false,auto_delete_watched:true,picture_in_picture_mode:'native',show_history_tab:false,show_reservations_tab:false});
  const p = new ShortPlayer(h,{});
  t.after(()=>p.cache.close());
  p.series = h.store.series(id);
  h.playerTarget = {id,episode:2};
  h.lvguo.downloadStream = async () => ({data:Readable.from([Buffer.from('abc')])});
  p.cache.schedule(id,p.series.episodes[0],{quality:'1080p',size:3},p.codec);
  await Promise.all([...p.cache.transfers.values()].map(job=>job.job));
  h.playerTarget.episode = 1;
  assert.equal(p.cache.file(id,1,'1234567','1080p',p.codec).size,3);
  await prefs({playback_codec:'h264'});
  assert.equal((await new ShortStore(h).ready()).data.settings.playback_codec,'h264');
  const calls = [];
  h.preparePlayerMedia = async (_,quality,signal,options) => {
    calls.push([quality,options.codec]);
    return {quality:'720p',codec:'h264'};
  };
  assert.equal((await p.source({quality:'1080p',exact1080:true})).failed,true);
  assert.equal((await p.source({quality:'720p',exact720:true})).quality,'720p');
  assert.deepEqual(calls,[['1080p','h264'],['720p','h264']]);
});

test('ranked cards split actor tags, catalog limits tags to four', () => {
  const html = p => '<script>window._ROUTER_DATA='+JSON.stringify({loaderData:{p}})+'</script>';
  const pagination = {pageNum:1};
  const row = {series_id:id,series_name:'示例',episode_cnt:9,series_intro:'介绍',tags:['一','二','三','四','五']};
  const item = catalog(html({pagination,categoryRoute:{contentType:'real-drama'},recommendList:[row]}),{category:'real-drama',page:1}).results[0];
  assert.equal(item.tags.length,4);
  assert.equal(item.description,'');
  const ranked = { ...row,tags:['真人剧','悬疑','甲 · 乙'],episodeCount:12 };
  const result = catalog(html({canonicalUrl:'/rank/hot-drama',content:{pagination,rankList:[ranked]}}),{category:'hot-drama',page:1});
  assert.deepEqual(result.results[0].tags,['真人剧','悬疑','甲','乙']);
  assert.equal(result.results[0].episode_count,0);
});

test('standalone short player scripts compile as browser scripts', async () => {
  const { Script } = require('node:vm');
  const root = path.join(__dirname, '../short-player');
  const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  const scripts = Array.from(html.matchAll(/<script src="([^"]+)"/g), match => match[1]);
  assert.ok(scripts.includes('player.js'));
  for (const filename of scripts) {
    new Script(await fs.readFile(path.join(root, filename), 'utf8'), { filename });
  }
});

test('leaving playback clears the episode and next two playable caches only when enabled', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(() => p.cache.close());
  p.series = h.store.series(id);
  p.series.episodes.push(...[3,4,5].map(vid_index => ({vid_index,vid:String(1234566+vid_index)})));
  await fs.mkdir(p.cache.directory);
  const file = (key,index) => path.join(p.cache.directory,key+'_'+index+'_1234567_1080p_h265.mp4');
  for (const index of [1,2,3,4,5]) await fs.writeFile(file(id,index),'abc');
  await fs.writeFile(file('999999',3),'abc');
  h.playerTarget = {id,episode:1};
  h.store.data.settings.auto_delete_watched = false;
  p.stop();
  assert.equal((await fs.readdir(p.cache.directory)).length,6);
  h.store.data.settings.auto_delete_watched = true;
  h.playerTarget = {id,episode:1};
  p.releaseEpisode();
  await fs.access(file(id,3));
  p.stop();
  for (const index of [1,3,4]) await assert.rejects(fs.access(file(id,index)),{code:'ENOENT'});
  await Promise.all([file(id,2),file(id,5),file('999999',3)].map(name=>fs.access(name)));
});

test('unchanged directories skip the catalog write and progress has its own queue', { timeout: 5000 }, async t => {
  const h = await fixture(t);
  h.lvguo.directoryFor = async () => ({ id, title:'测试', episodes:[{vid:'1234567',index:1}] });
  const initial = await h.store.resolve(id);
  assert.equal(await h.store.resolve(id),initial);
  const block = Promise.withResolvers();
  h.store.writes.data = block.promise;
  try {
    await h.store.progress(id,1,7,{duration:90});
    assert.equal((await new ShortStore(h).ready()).playback[id].currentTime,7);
  } finally { block.resolve(); }
});

test('late account-history and progress replies cannot replace or release a newer episode', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(()=>p.cache.close());
  const pending = Promise.withResolvers();
  h.coreAccount = {history:()=>pending.promise, saveYYTVProgress:assert.fail};
  const play = h.services.get('play-account-history')(id);
  p.stop();
  pending.resolve({signedIn:true});
  assert.equal((await play).success,false);
  h.playerTarget = {id,episode:1};
  p.watch = 'old';
  p.series = h.store.series(id);
  const saving = p.action('progress',{watch:'old',time:10,duration:10,ended:true});
  p.watch = 'new';
  h.playerTarget = {id,episode:2};
  assert.equal(await saving,true);
  assert.equal(h.store.playback[id].completedEpisode,1);
});

test('fixed quality skips mismatched compatibility files and falls back to an online source', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(()=>p.cache.close());
  h.downloadQueue = new ShortDownloads(h,{});
  p.series = h.store.series(id);
  h.playerTarget = {id,episode:1};
  await fs.mkdir(path.join(h.data,'compat-cache'));
  await fs.writeFile(path.join(h.data,'compat-cache',id+'_001_1080p.mp4'),'1080');
  assert.equal((await h.downloadQueue.local(id,1)).quality,'1080p');
  h.preparePlayerMedia = async () => ({quality:'720p'});
  assert.equal((await p.source({quality:'720p',exact720:true})).quality,'720p');
  assert.ok(!p.media.file);
});

test('a removed cache can be prefetched again and a late response cannot re-cache a skipped episode', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(()=>p.cache.close());
  p.series = h.store.series(id);
  const ep = {vid_index:3,vid:'1234569'};
  p.series.episodes.push(ep);
  h.playerTarget = {id,episode:1};
  const entry = {quality:'1080p',size:3};
  h.lvguo.downloadStream = async () => ({data:Readable.from([Buffer.from('abc')])});
  const cache = async () => {
    p.cache.schedule(id,ep,entry,p.codec);
    await Promise.all([...p.cache.transfers.values()].map(t=>t.job));
    return p.cache.file(id,3,ep.vid,'1080p',p.codec);
  };
  await fs.unlink((await cache()).file);
  assert.equal((await cache()).size,3);
  await p.cache.summary(true,new Map());
  const ready = Promise.withResolvers();
  h.lvguo.prepare = () => ready.promise;
  p.prefetch();
  h.playerTarget = {id,episode:4};
  ready.resolve(entry);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(p.cache.transfers.size,0);
  assert.equal(p.cache.files.size,0);
});

test('a queued download cannot start while its stop is being persisted', async t => {
  const h = await fixture(t);
  const q = new ShortDownloads(h,{});
  h.store.data.tasks = [{id:'queued',status:'pending',hongguoInfo:{series_id:id,vid_index:1}}];
  const stop = q.action('queued','stop');
  q.pump();
  assert.equal(q.jobs.size,0);
  await stop;
  assert.equal(h.store.data.tasks[0].status,'stopped');
  await q.close();
});

test('reconnect picks up a newly finished cache and skips failed files for the current watch', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(() => p.cache.close());
  p.series = h.store.series(id);
  h.playerTarget = {id,episode:1};
  const ep = p.series.episodes[0];
  const file = path.join(p.cache.directory,id+'_1_'+ep.vid+'_1080p_h265.mp4');
  const calls = [];
  h.preparePlayerMedia = async (vid,quality) => { calls.push(quality); return {quality}; };
  await p.source({quality:'1080p'});
  await fs.writeFile(file,'abc');
  p.cache.init();
  p.cache.files.set(path.basename(file),{filePath:file,size:3,quality:'1080p'});
  const retry = {quality:'1080p',fresh:true,retry:'reconnect'};
  await p.source(retry);
  assert.equal(p.media.file,file);
  await p.source(retry);
  assert.equal(p.media.file,undefined);
  assert.deepEqual(calls,['1080p','1080p']);
  assert.equal((await p.source({quality:'720p',exact720:true,fresh:true,retry:'downgraded'})).quality,'720p');
  assert.equal(await fs.readFile(file,'utf8'),'abc');
});

test('prefetch retries preparation and truncated transfers once, respects cancellation and denial', async t => {
  const h = await fixture(t);
  const p = new ShortPlayer(h,{});
  t.after(() => p.cache.close());
  p.series = h.store.series(id);
  const rows = ['3','4','5','6','7'].map(n => ({vid_index:+n,vid:'765432'+n}));
  p.series.episodes.push(...rows);
  h.playerTarget = {id,episode:1};
  const calls = [];
  h.lvguo.prepare = async (vid,q,signal,opts) => {
    calls.push([vid,opts.fresh]);
    if (vid === rows[0].vid && !opts.fresh) throw Error('network');
    if (vid === rows[2].vid) throw Object.assign(Error('denied'),{mediaStatus:403});
    return {vid,quality:q,size:3,fresh:opts.fresh};
  };
  h.lvguo.downloadStream = async entry => ({
    data:Readable.from([Buffer.from(entry.fresh ? 'abc' : 'a')]),
  });
  p.prefetch();
  await new Promise(resolve=>setTimeout(resolve,1100));
  for (const ep of rows.slice(0,2)) {
    assert.equal(p.cache.file(id,ep.vid_index,ep.vid,'1080p',p.codec)?.size,3);
    assert.deepEqual(calls.filter(([vid])=>vid===ep.vid).map(c=>c[1]),[false,true]);
  }
  h.playerTarget.episode = 4;
  p.prefetch();
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(p.warm.has(rows[2].vid+':1080p:h265'),false);
  p.warm.clear();
  await p.cache.cancel();
  await new Promise(resolve=>setTimeout(resolve,850));
  assert.equal(calls.length,6);
});

test('ordinary playback never seeds a new account from device history; guests retain legacy progress', async t => {
  const h = await fixture(t);
  h.send = () => {};
  h.isActivePlayer = () => false;
  h.store.series(id).episodes[1].locked = false;
  await h.store.progress(id,2,29,{duration:90});
  const p = new ShortPlayer(h,{});
  t.after(()=>p.cache.close());
  let last;
  p.wc = {send:(name,data)=>{if(name==='short:play')last=data;}};
  h.coreAccount = {generation:1,account:{id:'222'},history:async()=>({signedIn:true,results:[]}),saveYYTVProgress:assert.fail};
  const play = async (episode, seconds, recommendation=false) => {
    p.stop();
    assert.ok((await p.play({seriesId:id,resume:true,recommendation})).success);
    assert.deepEqual([last.episode,last.start],[episode,seconds]);
  };
  await play(1,0);
  await play(1,0,true);
  h.coreAccount.history = async()=>{throw Error('offline');};
  await play(1,0);
  h.coreAccount.history = async()=>({signedIn:false});
  h.coreAccount.account = null;
  await play(2,29);
  h.coreAccount.generation++;
  await p.action('progress',{watch:last.watch,start:true,time:32,duration:90});
});
