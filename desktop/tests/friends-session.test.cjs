const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { FriendsClient, friendsEndpoint } = require('../friends-client.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-friends-session-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'YYTV-local', 'Friends');
  const legacyFile = path.join(root, 'Friends', 'session.json');
  const origin = 'https://example.test';
  const token = randomBytes(32).toString('hex');
  const account = { id: 'account-1', name: '测试好友', publicId: 'TEST2345' };
  const calls = [];
  const client = (override = {}) => new FriendsClient({
    origin, directory, legacyFile,
    fetch: async (url, request) => {
      const action = new URL(url).pathname.split('/').at(-1);
      const auth = request.headers.authorization;
      calls.push({ action, auth });
      if (action === 'account-register' || action === 'password-login') return Response.json({ account, token });
      assert.ok(auth === 'Bearer ' + token, 'only the stored session authorizes private requests');
      return Response.json(action === 'status' ? { account, setup:true, unread: 0 } : { ok: true });
    },
    ...override,
  });
  return { directory, legacyFile, token, account, client, calls };
}

test('the local key and session stay private and restore login without an Electron dependency', async t => {
  const { directory, token, client, calls, account } = await fixture(t);
  const current = client();
  assert.equal((await current.call('status')).account, null);
  assert.deepEqual(await current.call('account-register', {email:'fixture@example.test',password:'fixture1'}), { account });
  assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
  for (const name of ['session.json', 'session.key']) {
    assert.equal((await fs.stat(path.join(directory, name))).mode & 0o777, 0o600);
  }
  const record = await fs.readFile(path.join(directory, 'session.json'), 'utf8');
  assert.equal(record.includes(token), false);
  assert.deepEqual((await client().call('status')).account, account);

  calls.length = 0;
  assert.equal((await client({ origin: 'https://other.example.test' }).call('status')).account, null);
  assert.equal(calls.length, 0);
  await current.call('logout');
  assert.deepEqual(await client().call('status'), { configured: true, account: null, unread: 0, signedOut: true });
  assert.equal(JSON.parse(await fs.readFile(path.join(directory, 'session.json'), 'utf8')).sealed, null);
});

test('an old Keychain record leads to sign-in and stays intact', async t => {
  const { legacyFile, client, calls, account } = await fixture(t);
  await fs.mkdir(path.dirname(legacyFile));
  const legacy = JSON.stringify({ origin: 'https://example.test', cipher: 'old-encrypted-record' });
  await fs.writeFile(legacyFile, legacy, { mode: 0o600 });
  const current = client();
  assert.deepEqual(await current.call('status'), { configured: true, account: null, unread: 0, signedOut: true });
  assert.equal(calls.length, 0);
  assert.deepEqual(await current.call('password-login', { email: 'fixture@example.test', password: 'fixture-passphrase' }), { account });
  assert.deepEqual((await client().call('status')).account, account);
  assert.equal(await fs.readFile(legacyFile, 'utf8'), legacy);
});

test('refuses aliased session keys and can retry once the file is repaired', async t => {
  const { directory, client, calls, account } = await fixture(t);
  await client().call('password-login');
  const keyFile = path.join(directory, 'session.key');
  const moved = path.join(directory, 'original.key');
  await fs.rename(keyFile, moved);
  await fs.symlink(moved, keyFile);
  const current = client();
  calls.length = 0;
  await assert.rejects(current.call('status'), /无法读取本机好友登录状态/);
  assert.equal(calls.length, 0);
  await fs.unlink(keyFile);
  await fs.rename(moved, keyFile);
  assert.deepEqual((await current.call('status')).account, account);
});

test('packaged clients pin the public service and development endpoints are explicit', () => {
  for (const override of [undefined,'','http://127.0.0.1:18489','https://other.example.test']) {
    assert.equal(friendsEndpoint(true, override), 'https://connect.aicgart.win');
  }
  assert.equal(friendsEndpoint(false),null);
  assert.equal(friendsEndpoint(false,'http://127.0.0.1:18489'),'http://127.0.0.1:18489');
});

test('only a verified login replaces the existing session and network errors preserve it', async t => {
  const { client, account } = await fixture(t);
  await client().call('password-login');
  const token = randomBytes(32).toString('hex');
  const next = { ...account, id:'account-2' };
  for (const result of [null,{account,setup:true},{account:next,setup:false}]) {
    const current = client({fetch:async url=>{
      if (url.endsWith('/password-login')) return Response.json({account:next,token});
      if (url.endsWith('/logout')) return Response.json({ok:true});
      if (!result) throw Error('offline');
      return Response.json(result);
    }});
    await assert.rejects(current.call('password-login'),/确认|网络或服务连接异常/);
    if (!result) await assert.rejects(current.call('status'),/网络或服务连接异常/);
    assert.deepEqual((await client().call('status')).account,account);
  }
});

test('guest status never creates an identity and registration reports interrupted connections', async t => {
  const { client, calls, account, token } = await fixture(t);
  const guest = client();
  assert.equal((await guest.call('status')).account,null);
  await assert.rejects(guest.call('identity'),/无效/);
  assert.equal(calls.length,0);
  const details = {email:'user@example.test',password:'example1'};
  const failures = [
    () => { throw Error('network'); },
    () => { throw new DOMException('timeout', 'TimeoutError'); },
    () => new Response('<html>gateway</html>', {status:502}),
    ...[408, 500, 503].map(status => () => Response.json({error:'internal'}, {status})),
  ];
  for (const action of ['account-register', 'password-login']) {
    for (const submitted of [false, true]) {
      for (const fail of failures) {
        const offline = client({fetch:async url => {
          if (submitted && url.endsWith('/' + action)) return Response.json({account, token});
          return fail();
        }});
        await assert.rejects(offline.call(action, details), {message:'网络或服务连接异常，请稍后再试或联系开发者'});
        assert.equal((await client().call('status')).account, null);
      }
    }
  }
  const invalid = client({fetch:async()=>Response.json({error:'邮箱或密码错误'}, {status:401})});
  await assert.rejects(invalid.call('password-login', details), {message:'邮箱或密码错误'});
  const conflict = client({fetch:async()=>Response.json({error:'conflict'},{status:409})});
  await assert.rejects(conflict.call('account-register',details),/直接登录/);
  await guest.call('account-register',details);
  assert.deepEqual(calls.map(row=>row.action),['account-register','status']);
});

test('expired login stays distinguishable from deliberate logout on restart',async t=>{
  const { client } = await fixture(t);
  await client().call('password-login');
  const expired = client({fetch:async()=>Response.json({error:'expired'},{status:401})});
  assert.equal((await expired.call('status')).expired,true);
  assert.equal((await client().call('status')).expired,true);
  await client().call('logout');
  assert.ok(!(await client().call('status')).expired);
});

test('legacy social data is preserved when registration binds an existing ID',async t=>{
  const { client,account } = await fixture(t);
  await client().call('password-login');
  let setup=false;
  const legacy=client({fetch:async url=>{
    if(url.endsWith('/retire-temporary')) return Response.json({retired:false});
    if(url.endsWith('/account-begin')) setup=true;
    else assert.ok(url.endsWith('/status'));
    return Response.json({account,setup});
  }});
  assert.deepEqual(await legacy.call('account-register',{email:'old@example.test',password:'example1'}),{account});
  assert.equal(setup,true);
});

test('upgrade retires only an authenticated empty placeholder and a fresh registration gets a new ID',async t=>{
  const { client,account,token }=await fixture(t);
  await client().call('password-login');
  const next={...account,id:'new',publicId:'NEW23456'};
  const calls=[];
  let offline=true;
  const upgraded=client({fetch:async (url,options)=>{
    const action=url.split('/').pop();
    calls.push(action);
    const old=options.headers.authorization==='Bearer '+token;
    if(action==='status')return Response.json({account:old?account:next,setup:!old,unread:0});
    if(action==='retire-temporary'){
      assert.ok(old);
      if(offline)throw Error('connection lost');
      return Response.json({retired:true});
    }
    assert.equal(action,'account-register');
    return Response.json({account:next,token:randomBytes(32).toString('hex')});
  }});
  await assert.rejects(upgraded.call('status'),/网络或服务连接异常/);
  assert.deepEqual((await client().call('status')).account,account);
  offline=false;
  assert.equal((await upgraded.call('status')).account,null);
  assert.equal((await client().call('status')).account,null);
  assert.deepEqual(calls,['status','retire-temporary','status','retire-temporary']);
  assert.deepEqual(await upgraded.call('account-register',{email:'new@example.test',password:'example1'}),{account:next});
  assert.deepEqual(calls.slice(-2),['account-register','status']);
});
