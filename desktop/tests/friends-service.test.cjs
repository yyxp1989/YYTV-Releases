const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');

const requestId = () => randomUUID().replaceAll('-', '');
const digest = value => createHash('sha256').update(value).digest('hex');
const binary = process.env.YYTV_TEST_FRIENDS_SERVICE;
const work = { kind: 'tv', title: '星海回响', year: 2026, doubanId: '12345678', cover: 'https://img3.doubanio.com/test.jpg?private=sample' };
const password = '123456';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-friends-test-'));
  const filename = path.join(directory, 'friends.sqlite');
  let child;
  const stop = async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  };
  t.after(async () => {
    await stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const start = async () => {
    const env = { ...process.env, YYTV_FRIENDS_BIND: '127.0.0.1:0', YYTV_FRIENDS_DATA: directory, YYTV_FRIENDS_PREVIEW: '1' };
    delete env.YYTV_FRIENDS_PUBLIC_ORIGIN;
    delete env.YYTV_FRIENDS_TRUST_PROXY;
    child = spawn(binary, [], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const lines = readline.createInterface({ input: child.stdout });
    const [ready] = await once(lines, 'line', { signal: AbortSignal.timeout(10_000) });
    const origin = 'http://' + /127\.0\.0\.1:\d+$/.exec(ready)[0];
    lines.close();
    const call = async (action, body = {}, token, expected = 200) => {
      const response = await fetch(origin + '/v1/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      const data = await response.json();
      assert.equal(response.status, expected, action + ': ' + (data.error || ''));
      return data;
    };
    const mail = async (email, kind) => {
      const file = path.join(directory, 'mail-preview', `${email}.${kind}.link`);
      const link = new URL((await fs.readFile(file, 'utf8')).trim());
      assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
      assert.equal(link.origin, origin);
      return link;
    };
    const register = async name => {
      const email = `${name.toLowerCase()}@example.test`;
      const identity = await call('account-register', {email, password});
      assert.match(identity.account.publicId, /^[2-9A-HJ-NP-Z]{8}$/);
      await call('profile-update', { name }, identity.token);
      await assert.rejects(mail(email, 'bind'), { code: 'ENOENT' });
      assert.equal((await call('status', {}, identity.token)).setup, true);
      const { account } = await call('status', {}, identity.token);
      return { email, token: identity.token, account };
    };
    return { call, mail, register, origin };
  };
  return { start, stop, filename, directory };
}

test('an ID is automatically assigned and the owner can confirm email, add friends and recover on another device', { skip: !binary }, async t => {
  const { start, filename } = await fixture(t);
  const { call, mail, register, origin } = await start();
  const a = await register('A');
  await call('account-register',{email:a.email,password},null,409);
  await call('account-register',{email:'bad@example.test',password:'x'},null,400);
  const check = new DatabaseSync(filename,{readOnly:true});
  try {
    assert.equal(check.prepare('SELECT count(*) n FROM accounts').get().n,1);
    assert.equal(check.prepare('SELECT count(*) n FROM sessions').get().n,1);
  } finally { check.close(); }
  const none = await call('identity');
  await call('friend-request', { target: a.account.publicId }, none.token, 403);
  await call('circle-create', { name: '不应创建', about: '', approval: true }, none.token, 403);
  const duplicate = await call('account-begin', { email: ' A@EXAMPLE.TEST ', password }, none.token, 409);
  assert.match(duplicate.error, /已被使用/);
  assert.deepEqual(await call('retire-temporary',{},a.token),{retired:false});
  assert.deepEqual(await call('retire-temporary',{accountId:a.account.id},none.token),{retired:true});
  await call('status',{},none.token,401);
  await call('password-login', { email: a.email, password: 'wrong' }, null, 401);
  await call('password-login', { email: 'wrong@example.test', password }, null, 401);
  const b = await register('B');
  assert.notEqual(a.account.publicId, b.account.publicId);
  assert.deepEqual((await call('friend-lookup', { target: b.account.publicId.toLowerCase() }, a.token)).person, b.account);
  await call('friend-request', { target: a.account.publicId }, a.token, 400);
  await call('friend-request', { target: b.email.toUpperCase() }, a.token);
  await call('friend-request', { target: b.email }, a.token);
  const home = await call('home', {}, b.token);
  assert.equal(home.friends.length, 1);
  assert.equal(home.friends[0].fan,true);
  assert.ok(!JSON.stringify(home).includes(a.email));
  await call('friend-request',{target:a.account.publicId},b.token);
  assert.equal((await call('home',{},b.token)).friends[0].mutual,true);
  await call('friend-alias', { friendId: b.account.id, alias: '昵称仅自己看到' }, a.token);
  assert.equal((await call('home', {}, a.token)).friends[0].alias,'昵称仅自己看到');
  assert.equal((await call('home', {}, b.token)).friends[0].alias,null);

  const second = await call('password-login', { email: a.email, password, device: '第二台 Mac' });
  assert.equal(second.account.id, a.account.id);
  const { devices } = await call('devices', {}, a.token);
  assert.equal(devices.length, 2);
  await call('device-remove', { id: devices.find(row => !row.current).id }, a.token);
  await call('status', {}, second.token, 401);
  const stale = await call('password-login', { email: a.email, password });
  const db = new DatabaseSync(filename);
  db.prepare('UPDATE rate_windows SET since=?').run(Date.now() - 180_000);
  db.close();
  await call('account-recover', { email: a.email });
  const reset = await mail(a.email, 'reset');
  assert.equal(new URL(reset).pathname, '/mail/reset');
  await call('account-confirm', { token: reset.hash.slice(1) }, null, 400);
  await call('account-reset', { token: reset.hash.slice(1), password: password + '_new@A' });
  await call('account-reset', { token: reset.hash.slice(1), password }, null, 400);
  for (const session of [a, stale]) await call('status', {}, session.token, 401);
  await call('password-login', { email: a.email, password }, null, 401);
  const recovered = await call('password-login', { email: a.email, password: password + '_new@A' });
  assert.equal(recovered.account.publicId, a.account.publicId);
  assert.equal((await call('home', {}, recovered.token)).friends.length, 1);
  await call('friend-block', { friendId: b.account.id }, recovered.token);
  await call('friend-request', { target: a.account.publicId }, b.token, 404);
  await call('friend-unblock', { friendId: b.account.id }, recovered.token);
  await call('friend-request', { target: a.account.publicId }, b.token);
  const forbidden = await fetch(origin + '/v1/identity', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.1' }, body: '{}',
  });
  assert.equal(forbidden.status, 403);
});

test('private recommendations and two circles share work matching without sharing participants, messages or unread', { skip: !binary }, async t => {
  const { start, stop } = await fixture(t);
  let { call, register } = await start();
  const a = await register('A');
  const b = await register('B');
  const c = await register('C');
  await call('friend-request', { target: b.account.publicId }, a.token);
  await call('friend-request', {target:a.account.publicId}, b.token);

  const { id: one } = await call('circle-create', { name: '追番小队', about: '这里讨论动漫', approval: true }, a.token);
  const { id: two } = await call('circle-create', { name: '电影搭子', about: '', approval: false }, a.token);
  const firstInvite = await call('circle-invite', { circleId: one }, a.token);
  const secondInvite = await call('circle-invite', { circleId: two }, a.token);
  assert.equal((await call('circle-preview', { code: firstInvite.code }, b.token)).name, '追番小队');
  await call('circle-info', { circleId: one }, b.token, 404);
  await call('circle-invite-friend', { circleId: one, friendId: b.account.id }, a.token);
  assert.equal((await call('home', {}, b.token)).circleInvitations.length, 1);
  assert.equal((await call('circle-offer-respond', { circleId: one, accept: true }, b.token)).state, 'pending');
  await call('circle-info', { circleId: one }, b.token, 404);
  await call('circle-review', { circleId: one, accountId: b.account.id, accept: true }, a.token);
  assert.equal((await call('circle-join', { code: secondInvite.code }, c.token)).state, 'joined');
  await call('circle-revoke-invite', { circleId: two }, a.token);
  await call('circle-preview', { code: secondInvite.code }, a.token, 400);
  await call('circle-role', { circleId: one, accountId: a.account.id, admin: true }, b.token, 403);
  const { pending } = await call('circle-info', { circleId: one }, a.token);
  assert.equal(pending.length, 0);

  const targets = [{ kind: 'friend', id: b.account.id }, { kind: 'circle', id: one }, { kind: 'circle', id: two }];
  const send = { work, status: 'following', text: '一起追更吗？', requestId: requestId(), targets };
  const deniedTarget = { kind: 'friend', id: c.account.id };
  const { results } = await call('share', { ...send, targets: [...targets, deniedTarget] }, a.token);
  assert.equal(results.filter(row => row.error).length, 1);
  await call('share', send, a.token);
  const { items: [direct] } = await call('feed', { view: 'received' }, b.token);
  const { items: [firstCircle] } = await call('feed', { view: 'circles' }, b.token);
  const { items: [secondCircle] } = await call('feed', { view: 'circles' }, c.token);
  assert.equal(direct.work.cover, 'https://img3.doubanio.com/test.jpg');
  assert.equal(firstCircle.circle, '追番小队');
  assert.equal(secondCircle.circle, '电影搭子');
  assert.equal((await call('status', {}, b.token)).unread, 2);
  assert.equal((await call('status', {}, c.token)).unread, 1);
  assert.equal((await call('feed', { view: 'received' }, c.token)).items.length, 0);
  await call('thread', { threadId: direct.id }, c.token, 404);
  await call('thread', { threadId: firstCircle.id }, c.token, 404);
  await call('thread', { threadId: secondCircle.id }, b.token, 404);
  await call('circle-rank', { circleId: two, mode: 'week' }, b.token, 404);
  const { notes: [first] } = await call('thread', { threadId: direct.id }, b.token);
  const reply = { threadId: direct.id, text: '片尾有剧透', spoiler: true, requestId: requestId() };
  await call('note', reply, b.token);
  await call('note', reply, b.token);
  await call('note', { threadId: direct.id, text: '周末再聊。', requestId: requestId() }, a.token);
  await call('read', { threadId: direct.id, through: first.id }, b.token);
  assert.equal((await call('status', {}, b.token)).unreadBy.received, 1);
  assert.equal((await call('status', {}, a.token)).unreadBy.sent, 1);
  const { notes } = await call('thread', { threadId: direct.id }, a.token);
  assert.deepEqual(notes.map(note => note.author.name), ['A','B','A']);
  assert.equal(notes[1].spoiler, true);
  await call('note-delete', { threadId: direct.id, noteId: notes[1].id }, a.token, 404);
  await call('note-delete', { threadId: direct.id, noteId: notes[1].id }, b.token);

  const { notes: [circleNote] } = await call('thread', { threadId: firstCircle.id }, b.token);
  await call('note', { threadId: firstCircle.id, text: '圈内回复', replyTo: circleNote.id, requestId: requestId() }, b.token);
  assert.equal((await call('status', {}, a.token)).unreadBy.circles, 1);
  await call('circle-preference', { circleId: one, preference: 'muted', enabled: true }, a.token);
  assert.equal((await call('status', {}, a.token)).unreadBy.circles, 0);
  await call('share', { ...send, work: { ...work, doubanId: undefined, cover: undefined }, targets: [targets[1]], requestId: requestId() }, b.token);
  const { items: [aggregated] } = await call('feed', { view: 'circles', circleId: one }, a.token);
  assert.equal(aggregated.id, firstCircle.id);
  assert.equal(aggregated.recommendationCount, 2);
  assert.equal(aggregated.work.doubanId, work.doubanId);
  const ranked = await call('circle-rank', { circleId: one, mode: 'recommended' }, a.token);
  assert.equal(ranked.items[0].count, 2);
  const reaction = { threadId: firstCircle.id, kind: 'want', enabled: true };
  await call('react', reaction, b.token);
  assert.deepEqual((await call('react', reaction, b.token)).want, { count: 1, mine: true });
  await call('react', reaction, c.token, 404);

  await call('finished-auto', { work, requestId: requestId(), at: Date.now() }, a.token);
  assert.deepEqual((await call('feed', { view: 'finished' }, b.token)).items, []);
  const past = Date.now() - 10_000;
  await call('circle-preference', { circleId: one, preference: 'finished', enabled: true }, a.token);
  await call('finished-auto', { work, requestId: requestId(), at: past }, a.token);
  assert.deepEqual((await call('feed', { view: 'finished' }, b.token)).items, []);
  await call('finished-auto', { work, requestId: requestId(), at: Date.now() }, a.token);
  // Paused circles never receive automatic completions, even with a legacy preference.
  assert.deepEqual((await call('feed', { view: 'finished' }, b.token)).items, []);
  assert.equal((await call('status', {}, b.token)).recent, false);
  assert.deepEqual((await call('feed', { view: 'finished' }, c.token)).items, []);
  await call('circle-preference', { circleId: one, preference: 'tracking', enabled: true }, a.token);
  const other = { ...work, title: '另一部剧', doubanId: '99887766' };
  await call('share', { ...send, work: other, targets: [targets[1]], requestId: requestId() }, a.token);
  const findOther = async () => (await call('feed', { view: 'circles', circleId: one }, b.token)).items.find(item => item.work.title === other.title);
  assert.equal((await findOther()).reactions.tracking.count, 1);
  await call('circle-preference', { circleId: one, preference: 'tracking', enabled: false }, a.token);
  assert.equal((await findOther()).reactions.tracking.count, 0);

  const finishedMovie = { kind: 'movie', title: '只共享看完', year: 2025 };
  await call('finished', { work: finishedMovie, targets: [targets[0]], requestId: requestId() }, a.token);
  const shared = (await call('feed', { view: 'finished' }, b.token)).items.find(item => item.work.title === finishedMovie.title);
  await call('note', { threadId: shared.threadId, text: '正想找这部片', requestId: requestId() }, b.token);
  const discussion = (await call('feed', { view: 'received' }, a.token)).items.find(item => item.id === shared.threadId);
  assert.equal(discussion.status, null);
  assert.equal(discussion.text, '正想找这部片');

  await call('finished-remove', { threadId: firstCircle.id }, a.token);
  assert.equal((await call('status', {}, b.token)).recent, true);
  await call('recent-read',{ through: shared.id }, b.token);
  assert.equal((await call('status', {}, b.token)).recent, false);

  await stop();
  ({ call } = await start());
  assert.equal((await call('thread', { threadId: firstCircle.id }, b.token)).notes.length, 3);
  await call('circle-role', { circleId: one, accountId: b.account.id, admin: true }, a.token);
  await call('circle-delete', { circleId: one }, b.token, 403);
  await call('circle-transfer', { circleId: one, accountId: b.account.id }, a.token);
  await call('circle-leave', { circleId: one }, a.token);
  await call('thread', { threadId: firstCircle.id }, a.token, 404);
  await call('circle-delete', { circleId: one }, b.token);
  await call('thread', { threadId: firstCircle.id }, b.token, 404);
  await call('thread', { threadId: direct.id }, b.token);
  await call('friend-remove', { friendId: b.account.id }, a.token);
  await call('thread', { threadId: direct.id }, b.token, 404);
  await call('thread', { threadId: secondCircle.id }, c.token);
});

test('migration preserves local preview IDs, sessions, recommendations and read cursors', { skip: !binary }, async t => {
  const { filename, start } = await fixture(t);
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL);
    CREATE TABLE login_codes(id TEXT PRIMARY KEY);
    CREATE TABLE mail_budget(id INTEGER PRIMARY KEY);
    CREATE TABLE invites(id TEXT PRIMARY KEY);
    CREATE TABLE sessions(digest TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES accounts(id),expires INTEGER NOT NULL);
    CREATE TABLE friends(lo TEXT NOT NULL REFERENCES accounts(id),hi TEXT NOT NULL REFERENCES accounts(id),
      lo_since INTEGER,hi_since INTEGER,PRIMARY KEY(lo,hi));
    CREATE TABLE threads(id TEXT PRIMARY KEY,lo TEXT NOT NULL,hi TEXT NOT NULL,media_key TEXT NOT NULL,media TEXT NOT NULL,
      FOREIGN KEY(lo,hi) REFERENCES friends(lo,hi));
    CREATE TABLE notes(seq INTEGER PRIMARY KEY AUTOINCREMENT,thread TEXT NOT NULL REFERENCES threads(id),
      author TEXT NOT NULL REFERENCES accounts(id),text TEXT NOT NULL,status TEXT,at INTEGER NOT NULL,request_id TEXT NOT NULL);
    CREATE INDEX notes_thread ON notes(thread,seq DESC);
    CREATE TABLE reads(thread TEXT NOT NULL REFERENCES threads(id),reader TEXT NOT NULL REFERENCES accounts(id),seq INTEGER NOT NULL);
    CREATE TABLE finished(lo TEXT NOT NULL,hi TEXT NOT NULL,viewer TEXT NOT NULL REFERENCES accounts(id),
      media_key TEXT NOT NULL,media TEXT NOT NULL,at INTEGER NOT NULL,FOREIGN KEY(lo,hi) REFERENCES friends(lo,hi));
  `);
  const token = 'a'.repeat(64);
  const lo = '1'.repeat(32), hi = '2'.repeat(32), thread = '3'.repeat(32);
  db.prepare("INSERT INTO accounts VALUES(?,'old-a@example.test','旧甲'),(?,'old-b@example.test','旧乙')").run(lo, hi);
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),lo,Date.now() + 50_000);
  db.prepare('INSERT INTO friends VALUES(?,?,?,NULL)').run(lo,hi,1);
  db.prepare("INSERT INTO threads VALUES(?,?,?,'fixture',?)").run(thread,lo,hi,JSON.stringify(work));
  db.prepare("INSERT INTO notes VALUES(21,?,?,'保留旧留言','following',?,?)").run(thread,hi,Date.now(),requestId());
  db.prepare('INSERT INTO reads VALUES(?,?,21)').run(thread,lo);
  db.prepare("INSERT INTO finished VALUES(?,?,?,'fixture',?,?)").run(lo,hi,hi,JSON.stringify(work),Date.now());
  db.close();

  const { call, mail } = await start();
  const { account, setup, unread } = await call('status', {}, token);
  assert.equal(account.id, lo);
  assert.deepEqual(await call('retire-temporary',{},token),{retired:false});
  assert.match(account.publicId, /^[2-9A-HJ-NP-Z]{8}$/);
  assert.equal(setup, false);
  assert.equal(unread, 0);
  assert.equal((await call('profile', {}, token)).email, null);
  await call('account-begin', { email: 'old-a@example.test', password }, token);
  assert.equal((await call('status', {}, token)).setup, true);
  await call('account-begin', { email: 'new-a@example.test', password, currentPassword: password }, token);
  assert.equal((await call('profile', {}, token)).email, 'old-a@example.test');
  const link = await mail('new-a@example.test', 'bind');
  await call('account-confirm', { token: link.hash.slice(1) });
  assert.equal((await call('home', {}, token)).friends[0].person.id, hi);
  assert.equal((await call('thread', { threadId: thread }, token)).notes[0].text, '保留旧留言');
  assert.equal((await call('feed', { view: 'finished' }, token)).items[0].threadId, thread);
});

test('follow, followers, public recommendations and privacy', { skip: !binary }, async t => {
  const { start, filename } = await fixture(t);
  const { call,register } = await start();
  const users = [];
  for (const name of ['A','B','C']) {
    const {account,token} = await register(name);
    users.push({...account, token});
  }
  const setRateWindow = (...values) => {
    const db = new DatabaseSync(filename);
    try {
      db.prepare('INSERT OR REPLACE INTO rate_windows VALUES(?,?,?)').run(...values);
    } finally { db.close(); }
  };
  await require('./friends-follow.cjs')(call,...users,setRateWindow);
  await call('logout',{},users[0].token);
  const square = await call('friend-square',{},users[1].token);
  assert.ok(square.items.some(row=>row.person.id===users[0].id));
});
