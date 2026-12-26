const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const test = require('node:test');

const miniflare = process.env.YYTV_TEST_MINIFLARE;
const worker = process.env.YYTV_TEST_FRIENDS_WORKER;
const root = path.join(__dirname, '../friends-service');
const requestId = () => randomUUID().replaceAll('-', '');
const pass = 'abcdef';
const work = { kind:'movie',title:'搭子联调夹具',year:2026,doubanId:'12345678' };

test('the Cloudflare Worker implements the friendships and circle protocol with D1', { skip:!miniflare || !worker }, async t => {
  const { Miniflare } = require(path.resolve(miniflare));
  const origin = 'https://friends.example.test';
  const messages = new Map();
  const mf = new Miniflare({
    host:'127.0.0.1',port:0,telemetry:{enabled:false},
    workers:[{ config:{
      name:'friends-staging',compatibilityDate:'2026-12-01',
      manifest:{ mainModule:'test.mjs',modules:{
        'worker.mjs':{ type:'esm',contents:await readFile(worker,'utf8') },
        'test.mjs':{ type:'esm',contents:`import worker from './worker.mjs';
          export default { fetch(request, env, ctx) {
            return worker.fetch(request,{
              ...env,
              EMAIL:{ send(message) { return env.MAIL_CAPTURE.fetch('https://mail.test/', {method:'POST',body:JSON.stringify(message)}); } },
            },ctx);
          } };` },
      } },
      env:{ DB:{type:'d1',id:randomUUID()},PUBLIC_ORIGIN:{type:'text',value:origin},MAIL_FROM:{type:'text',value:'test@example.test'},
        MAIL_CAPTURE:{type:'fetcher',handler:async request=>{
          const message = await request.json();
          messages.set(message.to,message);
          return new Response('ok');
        }},
      },
    } }],
  });
  t.after(()=>mf.dispose());
  const database = await mf.getD1Database('DB','friends-staging');
  for (const name of ['src/schema.sql','src/follows.sql','src/achievements.sql','src/achievement-totals.sql','cloudflare/staging.sql']) {
    const sql = await readFile(path.join(root,name),'utf8');
    await database.batch(sql.split(';').map(s=>s.trim()).filter(Boolean).map(s=>database.prepare(s)));
  }

  const call = async (action, input={}, token, status=200)=>{
    const response = await mf.dispatchFetch(origin+'/v1/'+action,{
      method:'POST',body:JSON.stringify(input),headers:{ 'content-type':'application/json',...(token && {authorization:'Bearer '+token}) },
    });
    const data = await response.json();
    assert.equal(response.status,status,action+': '+(data.error||''));
    assert.match(response.headers.get('cache-control'),/no-store/);
    return data;
  };
  const register = async name=>{
    const email = name+'@example.test';
    const account = await call('account-register',{email,password:pass});
    await call('profile-update',{name},account.token);
    assert.equal(messages.has(email),false);
    assert.equal((await call('status',{},account.token)).setup,true);
    return { ...(await call('status',{},account.token)).account, token:account.token,email };
  };
  const stamp = () => database.prepare("SELECT since FROM rate_windows WHERE key='maintenance:cleanup'").first('since');
  await mf.dispatchFetch(origin+'/healthz');
  await call('status',{},null,401);
  assert.equal(await stamp(),null);
  await database.prepare("INSERT INTO rate_windows VALUES('stale',0,1)").run();
  const a = await register('a'), b = await register('b'), c = await register('c');
  for (let i=0; i<50 && !await stamp(); i++) await wait(10);
  const firstCleanup = await stamp();
  assert.ok(firstCleanup > 0);
  assert.equal(await database.prepare("SELECT * FROM rate_windows WHERE key='stale'").first(),null);
  await call('account-register',{email:a.email,password:pass},null,409);
  await call('account-register',{email:'bad@example.test',password:'x'},null,400);
  for (const table of ['accounts','sessions','members','scopes']) {
    assert.equal((await database.prepare('SELECT count(*) n FROM '+table).first()).n,3);
  }
  const setRateWindow = (...values) => database.prepare('INSERT OR REPLACE INTO rate_windows VALUES(?,?,?)').bind(...values).run();
  await require("./friends-follow.cjs")(call,a,b,c,setRateWindow);
  const guest = await call('identity');
  await call('account-begin',{email:a.email,password:pass},guest.token,409);
  assert.deepEqual(await call('retire-temporary',{},a.token),{retired:false});
  assert.deepEqual(await call('retire-temporary',{accountId:a.id},guest.token),{retired:true});
  await call('status',{},guest.token,401);
  for (const table of ['accounts','sessions','members','scopes']) {
    assert.equal((await database.prepare('SELECT count(*) n FROM '+table).first()).n,3);
  }
  await call('account-begin',{email:'other@example.test',password:pass,currentPassword:pass},c.token);
  assert.equal((await call('profile',{},c.token)).email,c.email);
  const binding = messages.get('other@example.test').text.match(/#([0-9a-f]{64})/)[1];
  await call('account-confirm',{token:binding});
  await call('account-confirm',{token:binding},null,400);
  const auth = await call('password-login',{ email:a.email,password:pass });
  assert.equal(auth.account.id,a.id);
  await call('friend-request',{target:b.publicId},a.token);
  assert.equal((await call('home',{},b.token)).friends[0].fan,true);
  await call('friend-request',{target:a.publicId},b.token);
  assert.equal((await call('home',{},b.token)).friends[0].mutual,true);
  const {id:one} = await call('circle-create',{ name:'电影搭子圈',about:'',approval:true },a.token);
  const {id:two} = await call('circle-create',{ name:'短剧搭子圈',about:'',approval:false },a.token);
  const first = await call('circle-invite',{circleId:one},a.token);
  const second = await call('circle-invite',{circleId:two},a.token);
  assert.equal((await call('circle-join',{code:first.code},b.token)).state,'pending');
  await call('circle-info',{circleId:one},b.token,404);
  await call('circle-review',{circleId:one,accountId:b.id,accept:true},a.token);
  assert.equal((await call('circle-join',{code:second.code},c.token)).state,'joined');
  const targets = [{kind:'friend',id:b.id},{kind:'circle',id:one},{kind:'circle',id:two}];
  const payload = { work,status:'watching',text:'测一下入圈后的推荐',targets,requestId:requestId() };
  await call('share',payload,a.token);
  await call('share',payload,a.token);
  assert.equal((await call('status',{},b.token)).unread,2);
  const [privateCard] = (await call('feed',{view:'received'},b.token)).items;
  const [circleCard] = (await call('feed',{view:'circles',circleId:one},b.token)).items;
  const [otherCard] = (await call('feed',{view:'circles'},c.token)).items;
  assert.equal(circleCard.circle,'电影搭子圈');
  assert.equal(circleCard.recommendationCount,1);
  assert.equal(otherCard.circle,'短剧搭子圈');
  assert.equal((await call('feed',{view:'received'},c.token)).items.length,0);
  await call('thread',{threadId:privateCard.id},c.token,404);
  await call('thread',{threadId:circleCard.id},c.token,404);
  const [firstNote] = (await call('thread',{threadId:privateCard.id},b.token)).notes;
  await call('read',{threadId:privateCard.id,through:firstNote.id},b.token);
  await call('note',{threadId:privateCard.id,replyTo:firstNote.id,text:'收到，周末看。',requestId:requestId()},b.token);
  assert.equal((await call('status',{},b.token)).unread,1);
  assert.equal((await call('status',{},a.token)).unreadBy.sent,1);
  assert.equal((await call('thread',{threadId:privateCard.id},auth.token)).notes.length,2);
  assert.equal((await call('thread',{threadId:otherCard.id},a.token)).notes.length,1);
  const counts = await call('react',{threadId:circleCard.id,kind:'want',enabled:true},b.token);
  assert.deepEqual(counts.want,{count:1,mine:true});
  assert.equal((await call('circle-rank',{circleId:one,mode:'recommended'},a.token)).items[0].count,1);

  await call('friend-auto',{friendId:b.id,enabled:true},a.token);
  await call('finished-auto',{work,requestId:requestId(),at:Date.now()},a.token);
  const [finished] = (await call('feed',{view:'finished'},b.token)).items;
  assert.equal(finished.work.title,work.title);
  assert.equal((await call('status',{},b.token)).recent,true);
  await call('recent-read',{through:finished.id},b.token);
  assert.equal((await call('status',{},b.token)).recent,false);
  await call('circle-remove',{circleId:one,accountId:b.id},a.token);
  await call('thread',{threadId:circleCard.id},b.token,404);
  await call('thread',{threadId:privateCard.id},b.token);

  await database.prepare("UPDATE rate_windows SET since=? WHERE key<>'maintenance:cleanup'").bind(Date.now()-65_000).run();
  await call('account-recover',{email:a.email});
  for (let attempt=0; attempt<20 && !messages.get(a.email)?.text.includes('/mail/reset#'); attempt++) await wait(50);
  const reset = messages.get(a.email).text.match(/\/mail\/reset#([0-9a-f]{64})/)[1];
  await call('account-reset',{token:reset,password:pass+'_new@A'});
  await call('status',{},auth.token,401);
  const newSession = await call('password-login',{email:a.email,password:pass+'_new@A'});
  assert.equal(newSession.account.id,a.id);
  await call('logout',{},newSession.token);
  assert.equal((await database.prepare('SELECT count(*) n FROM sessions WHERE account=?').bind(a.id).first()).n,0);
  assert.ok((await call('friend-square',{},b.token)).items.some(row=>row.person.id===a.id));
  const guests = Array.from({length:51},(_,i)=>i.toString(16).padStart(32,'0'));
  await database.batch(guests.map((id,i)=>database.prepare(
    "INSERT INTO accounts(id,public_id,name,email,password) VALUES(?,?,'offline',?,'fixture')"
  ).bind(id,'test'+i,i+'@example.test')));
  const pageOne = await call('friend-square',{},b.token);
  assert.equal(pageOne.items.length,50);
  assert.equal(pageOne.next,pageOne.items[49].person.id);
  const pageTwo = await call('friend-square',{after:pageOne.next},b.token);
  assert.equal(pageTwo.next,null);
  const ids = [...pageOne.items,...pageTwo.items].map(x=>x.person.id);
  assert.equal(ids.length,new Set(ids).size);
  assert.ok(guests.every(id=>ids.includes(id)));
  assert.deepEqual(ids.sort(),[...guests,a.id,c.id].sort());
  const browser = await mf.dispatchFetch(origin+'/mail/app.js');
  assert.match(await browser.text(),/addEventListener/);

  const day = 86_400_000, now = Date.now();
  for (const [suffix, expires, delivered, since] of [
    ['expired', now - day, now - 31 * day, now - 2 * day],
    ['active', now + day, now - day, now - 1_000],
  ]) {
    await database.batch([
      database.prepare("INSERT INTO sessions VALUES(?, ?, ?, 'fixture', ?)").bind('session-' + suffix,c.id,expires,now),
      database.prepare("INSERT INTO account_links VALUES(?, 'reset', ?, ?, NULL, NULL, NULL, ?)").bind('link-' + suffix,c.id,c.email,expires),
      database.prepare("INSERT INTO deliveries VALUES(?, ?, ?, 'share', ?)").bind(c.id,c.id,'delivery-' + suffix,delivered),
      database.prepare('INSERT INTO rate_windows VALUES(?,?,1)').bind('rate-' + suffix,since),
    ]);
  }
  const { cleanupIfDue } = await import('../friends-service/cloudflare/db.mjs');
  await call('status',{},c.token);
  assert.equal(await stamp(),firstCleanup);
  const previous = now - 3 * day;
  await database.prepare("UPDATE rate_windows SET since=? WHERE key='maintenance:cleanup'").bind(previous).run();
  assert.equal(await cleanupIfDue(database,now-1),now);
  assert.equal(await stamp(),previous);
  const revision = () => database.prepare('SELECT revision FROM write_revision WHERE id=1').first('revision');
  const before = await revision();
  await database.prepare("CREATE TRIGGER fail_cleanup BEFORE DELETE ON rate_windows WHEN OLD.key='rate-expired' BEGIN SELECT RAISE(ABORT,'cleanup blocked'); END").run();
  await assert.rejects(cleanupIfDue(database,now),/cleanup blocked/);
  assert.equal(await stamp(),previous);
  assert.ok(await database.prepare("SELECT digest FROM sessions WHERE digest='session-expired'").first());
  await database.prepare('DROP TRIGGER fail_cleanup').run();
  await Promise.all(Array.from({length:6},()=>cleanupIfDue(database,now)));
  assert.equal(await revision(),before+1);
  assert.equal(await stamp(),now);
  await cleanupIfDue(database,now+day);
  assert.equal(await revision(),before+1);
  for (const [table, column, prefix] of [
    ['sessions','digest','session'], ['account_links','digest','link'],
    ['deliveries','request_id','delivery'], ['rate_windows','key','rate'],
  ]) {
    const result = await database.prepare(`SELECT ${column} AS key FROM ${table} WHERE ${column} IN (?,?)`)
      .bind(prefix + '-active',prefix + '-expired').all();
    assert.deepEqual(result.results.map(row=>row.key),[prefix + '-active']);
  }
});
