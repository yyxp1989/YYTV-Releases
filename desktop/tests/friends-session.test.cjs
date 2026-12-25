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
      if (action === 'identity' || action === 'password-login') return Response.json({ account, token });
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
  assert.deepEqual(await current.call('identity'), { account });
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
  await client().call('identity');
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
  await client().call('identity');
  const token = randomBytes(32).toString('hex');
  const next = { ...account, id:'account-2' };
  for (const result of [null,{account,setup:true},{account:next,setup:false}]) {
    const current = client({fetch:async url=>{
      if (url.endsWith('/password-login')) return Response.json({account:next,token});
      if (url.endsWith('/logout')) return Response.json({ok:true});
      if (!result) throw Error('offline');
      return Response.json(result);
    }});
    await assert.rejects(current.call('password-login'),/确认|无法连接/);
    if (!result) await assert.rejects(current.call('status'),/无法连接/);
    assert.deepEqual((await client().call('status')).account,account);
  }
});
