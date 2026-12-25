const test = require('node:test');
const assert = require('node:assert/strict');
const { hongguoBridge } = require('../hongguo-bridge.cjs');

test('feed routes each filter, applies recent exclusions and restores the matching board on failure', async () => {
  const host = { invoke() {}, lvguo: {}, publicCatalog: async ({ category }) => {
    assert.equal(category, 'new-ai-drama');
    return { success:true, page:1, results:[{ series_id:'1234567', series_title:'新剧' }] };
  } };
  for (const [group, type] of Object.entries({ all:'all', real:'human', comic:'comic_series_rank', ai:'ai_playlet' })) {
    for (const playlist of ['recommend','new','hot']) {
      let sent;
      host.lvguo.call = async (action, params) => {
        sent = { action, ...params };
        return { data: { items: [{ id:'1234567', title:'作品', episodes:10 }] } };
      };
      const result = await hongguoBridge(host, 'feed', { group, playlist, recent:['456789'] });
      assert.equal(sent.action, 'feed.page');
      assert.deepEqual([sent.type, sent.playlist, sent.avoidIds, sent.cooledIds], [type, playlist, ['456789'], ['456789']]);
      assert.equal(result.rows[0].total, 10);
    }
  }
  host.lvguo.call = async () => { throw Error(); };
  assert.equal((await hongguoBridge(host, 'feed', { group:'ai', playlist:'new' })).rows[0].title, '新剧');
});

test('serial tracking uses the Core when public data fails and never completes on conflicting counts or states', () => {
  const { serialInfo } = require('../hongguo-serials.cjs');
  const id = '1234567';
  const core = { id, count:165, serialStatus:'ongoing', title:'完结篇' };
  const pub = { success:true, series_id:id, series_status:1, aired_episode_count:145 };
  assert.equal(serialInfo(id, null, core).series_status, 0);
  assert.equal(serialInfo(id, pub, null).series_status, 1);
  assert.equal(serialInfo(id, pub, core).series_status, undefined);
  assert.equal(serialInfo(id, pub, { ...core, serialStatus:'unknown' }).series_status, undefined);
  core.serialStatus = 'finished';
  assert.equal(serialInfo(id, pub, core).series_status, undefined);
  assert.equal(serialInfo(id, { ...pub, aired_episode_count:165 }, core).series_status, 1);
});

test('IP versions exclude current album, upcoming seasons and duplicated versions from older sources', () => {
  const { dramaVersions } = require('../hongguo-recommendations.cjs');
  const current = { seriesId:'101', albumId:'201', title:'同一作品' };
  const work = (id, albumId, seasonIndex) => ({ id, albumId, title:current.title, seasonIndex, episodes:10 });
  const ip = [work('102','201',2), work('104','202',2), work('103','202',1), { ...work('105','203',1), upcoming:true }];
  const legacy = ip.map(row => ({ seriesId:row.id, title:row.title, total:10, playable:true }));
  const rows = dramaVersions(current, legacy, [], title => ({base:title}), ip);
  assert.deepEqual(rows.map(row => row.seriesId), ['103']);
});

test('actor works use official identity, cursor pagination and no name search', async () => {
  const member = { name:'演员甲', encryptedId:'actor-one', userId:'987654' };
  const calls = [];
  const host = { invoke(){}, lvguo: { directoryFor:async () => ({ cast:[member] }), call:async (action, params) => {
    calls.push([action,params]);
    return { data:action === 'creator.works' ? { items:[] } :
      { items:[{ id:'123456',title:'作品' }], hasMore:true, cursor:'after' } };
  } } };
  const query = { id:'123456', name:member.name };
  const first = await hongguoBridge(host, 'creator-works', query);
  assert.deepEqual(first.next, { page:2, cursor:'after' });
  const second = await hongguoBridge(host, 'creator-works', { ...query,...first.next });
  assert.equal(second.next, undefined);
  assert.deepEqual(calls[0], ['creator.works',{ encryptedId:'actor-one', page:1 }]);
  assert.deepEqual(calls[2], ['user.works',{ userId:'987654', cursor:'after' }]);
  await assert.rejects(hongguoBridge(host,'creator-works',{ ...query, name:'同名误匹配' }));
});

test('download merge refuses gaps and prevents adjacent tasks from overwriting the active job', async t => {
  const { ShortDownloads } = require('../short-downloads.cjs');
  const tasks = [3,1].map(vid_index => ({ status:'completed', hongguoInfo:{series_id:'123',vid_index} }));
  const host = { services:new Map(), store:{data:{tasks},ready:async()=>{}}, lvguo:{binary:''} };
  const queue = new ShortDownloads(host, {});
  t.after(() => queue.close());
  await queue.merge('123');
  await queue.merges.get('123').promise;
  assert.match(queue.mergeState('123').error, /补齐/);
  tasks[0].hongguoInfo.vid_index = 2;
  const starting = queue.merge('123');
  await assert.rejects(queue.merge('123'), /已有合并任务/);
  await starting;
  await queue.merges.get('123').promise;
  assert.match(queue.mergeState('123').error, /缺失/);
  assert.equal(tasks.length, 2);
});

test('creator groups include the producer and cast missing from light details, excluding hot actors', async () => {
  const { LvguoCore } = require('../lvguo-core.cjs');
  const core = new LvguoCore('', '');
  const seriesId = '7713885542915525694';
  const names = ['秦澜', '苏晓月', '七猫漫剧'];
  const roles = ['主演','配角','出品方'];
  const host = { invoke(){}, lvguo: core };
  core.directoryFor = async () => ({ id:seriesId, cast:[] });
  core.call = async (action, params) => {
    if (action === 'cast.groups') return { data: { seriesId, listType:'creators', items:[{ name:'其他热门演员' }],
      groups: roles.map((role,i) => ({ role, members:[{ name:names[i], userId:String(i+1), description:'介绍' }] })) } };
    assert.equal(action, 'user.works');
    assert.equal(params.userId, '3');
    return { data:{ items:[{ id:seriesId, title:'无限回档！', episodes:334 }] } };
  };
  const rows = await hongguoBridge(host, 'credits', { id:seriesId });
  assert.deepEqual(rows.map(row => row.group), roles);
  assert.deepEqual(rows.map(row => row.name), names);
  assert(rows.every(row => row.hasWorks && !row.userId));
  const works = await hongguoBridge(host, 'creator-works', { id:seriesId, name:names[2], group:roles[2] });
  assert.equal(works.rows[0].total, 334);
  assert.deepEqual(await hongguoBridge(host, 'credits', { id:'7706181600454642713' }), []);
});

test('a repeated page advances using the same feed session, with duplicate IDs removed', async () => {
  const session = 'd9700a36-b963-412c-a8e1-ed9d9cf7ba76';
  let calls = 0;
  const host = { invoke(){}, lvguo:{ async call(action, params) {
    assert.equal(params.session, session);
    const item = { id: ++calls === 1 ? '123456' : '234567', title:'作品' };
    return { data:{ items:[item,item], more:true,session } };
  } } };
  const result = await hongguoBridge(host,'feed',{session,recent:['123456']});
  assert.deepEqual(result.rows.map(row => row.id), ['234567']);
  assert.equal(calls,2);
});

test('verified seasons fill a missing middle season only from the official album', async () => {
  const { Hongguo } = require('../hongguo.cjs');
  const { seasonTitle } = require('../short-services.cjs');
  const make = n => ({ id:'55555'+n,title:'测试剧第'+n+'季',episodes:8,number:n,seasonIndex:n,albumId:'777' });
  const host = Object.assign(Object.create(Hongguo.prototype), { seasonTitle,
    relatedPlan:async()=>({code:0,data:[]}),
    lvguo:{ directoryFor:async()=>({...make(1),multiSeason:true,relatedAlbumId:'777'}),
      seriesSeasons:async()=>[make(1),make(3)],
      call:async()=>({data:{requestedId:make(1).id,series:[make(2),{...make(4),albumId:'888'},{...make(5),upcoming:true}]}}) } });
  const result = await host.loadVerifiedSeasons(make(1).id);
  assert.deepEqual(result.rows.map(x=>x.season),[1,2,3]);
});
