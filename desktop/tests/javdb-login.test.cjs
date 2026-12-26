const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readJavDbCookieFile, readJavDbPrefill, readJavDbAccountPrefill } = require('../javdb-login.cjs');

test('imports only well-formed JavDB sign-in cookies from the selected file', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-javdb-import-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'fixture.json');
  const item = { name: '_jdb_session', domain: '.javdb.com', value: 'fixture-session', path: '/', httpOnly: true };
  await fs.writeFile(file, JSON.stringify([
    item, { ...item, domain: 'other.example' }, { ...item, name: 'cf_clearance' },
    { ...item, value: 'fixture; target=other' },
  ]));
  assert.deepEqual(await readJavDbCookieFile(file), [{
    ...item, domain: 'javdb.com', secure: true, sameSite: undefined, session: true,
  }]);
  await fs.writeFile(file, JSON.stringify([{ ...item, domain: 'not-javdb.com' }]));
  await assert.rejects(readJavDbCookieFile(file), /没有可用/);
});

const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { JavDbLoginWindow } = require('../javdb-login.cjs');

function windowFixture(save, readPrefill) {
  const commands = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(),
    kill() { this.emit('close', 0); },
  });
  child.stdin.on('data', line => commands.push(JSON.parse(line)));
  const runner = new JavDbLoginWindow({
    executable: '/fixture/YYTV JavDB Login',
    read: async () => ({ cookies: [] }),
    readPrefill,
    save,
    spawnHelper: () => child,
  });
  const emit = message => child.stdout.write(JSON.stringify(message) + '\n');
  const turn = () => new Promise(resolve => setImmediate(resolve));
  return { runner, child, emit, turn, commands };
}

test('reads a private local preset and passes it only on the login helper pipe', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-javdb-prefill-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'login.json');
  const example = { username: 'fixture-user', password: 'fixture-password' };
  await fs.writeFile(file, JSON.stringify(example), { mode: 0o600 });
  const { runner, commands, turn } = windowFixture(() => {}, () => readJavDbPrefill(file));
  const run = runner.open();
  while (!commands.length) await turn();
  assert.deepEqual(commands[0], { type: 'open', cookies: [], prefill: example });
  await runner.cancel();
  assert.deepEqual(await run, { hasSession: false, cancelled: true });
  await fs.chmod(file, 0o644);
  assert.equal(await readJavDbPrefill(file), undefined);
});

test('prefills from the first account in the multi-account store', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-javdb-accounts-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'javdb-accounts.json');
  const accounts = [{ id: '1', username: 'fixture-user', password: 'fixture-password', addedAt: 0 }];
  await fs.writeFile(file, JSON.stringify({ version: 1, accounts }), { mode: 0o600 });
  assert.deepEqual(await readJavDbAccountPrefill(file), { username: 'fixture-user', password: 'fixture-password' });
  await fs.chmod(file, 0o644);
  assert.equal(await readJavDbAccountPrefill(file), undefined);
  await fs.writeFile(file, JSON.stringify({ version: 1, accounts: [] }), { mode: 0o600 });
  assert.equal(await readJavDbAccountPrefill(file), undefined);
});

test('keeps the native window active for an unverified session and returns only status after saving', async () => {
  const saved = [];
  const cookies = [{ name: '_jdb_session', value: 'test-session' }];
  const { runner, child, commands, emit, turn } = windowFixture(async value => {
    saved.push(value);
    return saved.length === 1 ? { hasSession: false } : { hasSession: true, expiresAt: 5000, cookieValue: 'secret-value' };
  });
  const run = runner.open();
  assert.equal(runner.open(), run);
  await turn();
  assert.deepEqual(commands[0], { type: 'open', cookies: [] });
  emit({ type: 'opened' });
  emit({ type: 'save', cookies });
  await turn();
  assert.deepEqual(commands[1], { type: 'save-result', saved: false });
  emit({ type: 'save', cookies });
  await turn();
  assert.deepEqual(commands[2], { type: 'save-result', saved: true });
  child.emit('close', 0);
  assert.deepEqual(await run, { hasSession: true, cancelled: false, expiresAt: 5000 });
  assert.deepEqual(saved, [cookies, cookies]);
});

test('cancels an in-flight save and closes the native helper when the settings close', async () => {
  let abort;
  const { runner, emit, turn } = windowFixture((_cookies, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { abort = signal.aborted; resolve({ hasSession: false }); }, { once: true });
  }));
  const run = runner.open();
  await turn();
  emit({ type: 'opened' });
  emit({ type: 'save', cookies: [] });
  await turn();
  await runner.cancel();
  assert.equal(abort, true);
  assert.deepEqual(await run, { hasSession: false, cancelled: true });
  assert.equal(runner.current, undefined);
});

test('prefills the official login form and selects remember without submitting or changing the CAPTCHA', async () => {
  const source = await fs.readFile(path.join(__dirname, '../javdb-login.swift'), 'utf8');
  const script = source.match(/browser\.callAsyncJavaScript\("""([\s\S]+?)""", arguments:/)?.[1];
  assert.ok(script);
  const { runInNewContext } = require('node:vm');
  const fields = {
    'input[name="email"]': { value: '' },
    'input[name="password"][type="password"]': { value: '' },
    'input[name="remember"][type="checkbox"]': { checked: false },
  };
  const location = { origin: 'https://not-javdb.example', pathname: '/login' };
  const document = { querySelector(selector) {
    assert.equal(selector, 'form[action="/auth/signin"]');
    return { querySelector: name => fields[name] };
  } };
  const sandbox = { location, document, username: 'fixture-user', password: 'fixture-secret' };
  assert.equal(runInNewContext('(function () {' + script + '})()', sandbox), false);
  assert.deepEqual(Object.values(fields).map(field => Object.values(field)[0]), ['', '', false]);
  location.origin = 'https://javdb.com';
  assert.equal(runInNewContext('(function () {' + script + '})()', sandbox), true);
  assert.deepEqual(Object.values(fields).map(field => Object.values(field)[0]), ['fixture-user', 'fixture-secret', true]);
});
