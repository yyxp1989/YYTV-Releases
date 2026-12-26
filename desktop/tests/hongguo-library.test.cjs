const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { HongguoLibrary, POLL_MS, parseLibrary } = require('../hongguo-library.cjs');
const { hongguoBridge } = require('../hongguo-bridge.cjs');
const { isReservationSessionExpired } = require('../lvguo-account.cjs');

const reply = (key, rows) => ({ code: 0, data: { [key]: rows } });
const reservation = (item, series, online) => ({ item_id: item, name: '测试短剧', series_id: series, is_online: online });

test('account lists preserve large IDs and distinguish valid empty lists from errors', () => {
  const key = '18446744073709551615';
  const [favorite] = parseLibrary(reply('video_shelf_info', [
    { book_id: key, book_name: '测试短剧', collect_time: 1700000000 },
  ]), 'favorites');
  assert.equal(favorite.seriesId, key);
  assert.equal(favorite.date, 1700000000000);
  const [pending] = parseLibrary(reply('subscribe_items', [reservation('27', undefined, false)]), 'pending');
  assert.equal(pending.id, 'reservation:27');
  assert.equal(pending.seriesId, '');
  const [dated] = parseLibrary(reply('subscribe_items', [
    { ...reservation('27', key, true), schedule_publish_time: 1700000000,
      subscribe_data: { series_id: key, first_visible_time: 1700000900 } },
  ]), 'online');
  assert.equal(dated.date, 1700000900000);
  assert.deepEqual(parseLibrary(reply('subscribe_items', null), 'online'), []);
  assert.throws(() => parseLibrary({ code: 4, data: { subscribe_items: [] } }, 'online'));
  assert.throws(() => parseLibrary(reply('subscribe_items', [reservation('27', key, false)]), 'online'));
  assert.throws(() => parseLibrary({ code: 0, data: {} }, 'favorites'));
});

test('reservation changes are confirmed by ID once across restarts and survive a failed refresh', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-library-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const notices = [];
  let account = '101', pending = [reservation('27', undefined, false)], online = [reservation('29', '1023', true)];
  let fail = false;
  const open = async () => {
    const value = new HongguoLibrary({ directory, publish() {}, readLegacy: async () => [],
      notify(rows, accountId) { assert.equal(accountId, account); notices.push(...rows); },
      async invoke(channel, kind, accountId) {
        if (channel === 'get-account-status') return { success: true, signedIn: !!account, account: { id: account } };
        assert.equal(accountId, account);
        if (fail) return { success: false };
        return { success: true, accountId, payload: reply('subscribe_items', kind === 'online' ? online : pending) };
      },
    });
    return value;
  };
  let library = await open();
  await library.data('pending', true);
  assert.deepEqual(notices, []);
  pending = [];
  online = [reservation('27', '1021', true), ...online];
  fail = true;
  assert.equal((await library.data('online', true)).rows.length, 1);
  fail = false;
  await library.close();
  library = await open();
  const changed = await library.data('online', true);
  assert.deepEqual(changed.newIds, ['1021']);
  assert.deepEqual(notices.map(row => row.seriesId), ['1021']);
  await library.markSeen('1021');
  assert.deepEqual((await library.data('reservations')).newIds, []);
  await library.close();
  library = await open();
  await library.data('online', true);
  assert.deepEqual((await library.data('reservations')).newIds, []);
  account = '202';
  assert.deepEqual((await library.data('online', true)).newIds, []);
  assert.equal(notices.length, 1);
  account = '';
  assert.equal((await library.data('online', true)).signedIn, false);
  await library.close();
});

test('account writes require readback and the auto reservation never replays a write', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-auto-reserve-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let favorites = [], pending = [], account = '101', writes = 0, confirm = true;
  const library = new HongguoLibrary({ directory, publish() {}, notify() {}, async invoke(channel, kind, accountId, seriesId, enabled) {
    if (channel === 'get-account-status') return { success: true, signedIn: !!account, account: { id: account } };
    assert.equal(accountId, account);
    if (channel === 'yytv-account-library-write') {
      writes++;
      if (confirm && kind === 'reserve') pending = [reservation(seriesId, undefined, false)];
      if (confirm && kind === 'favorites') favorites = enabled ? [{ book_id: seriesId, book_name: '测试短剧' }] : [];
      return { success: true, accountId };
    }
    return { success: true, accountId, payload: kind === 'favorites' ? reply('video_shelf_info', favorites)
      : reply('subscribe_items', kind === 'pending' ? pending : []) };
  } });
  const candidate = { seriesId: '103', itemId: '104' };
  assert.deepEqual(await library.setFavorite('103', true, account), { favorite: true, cloud: true });
  await library.setFavorite('103', true, account);
  assert.equal(writes, 1);
  const { favoriteGeneration } = await library.data('favorites');
  assert.ok(Number.isSafeInteger(favoriteGeneration));
  await assert.rejects(library.removeFavorite('103', undefined), /无效/);
  await assert.rejects(library.removeFavorite('bad', favoriteGeneration), /无效/);
  account = '102';
  await assert.rejects(library.removeFavorite('103', favoriteGeneration), /账号已变化/);
  account = '101';
  const current = await library.data('favorites');
  await assert.rejects(library.removeFavorite('103', favoriteGeneration), /账号已变化/);
  assert.equal(writes, 1);
  assert.deepEqual(await library.removeFavorite('103', current.favoriteGeneration), { favorite: false, cloud: true });
  await library.removeFavorite('103', current.favoriteGeneration);
  assert.equal(writes, 2);
  assert.deepEqual(await Promise.all([library.reserve(candidate, account, () => true), library.reserve(candidate, account, () => true)]), [true, false]);
  assert.equal((await library.data('reservations')).pending[0].itemId, candidate.itemId);
  confirm = false;
  await assert.rejects(library.setFavorite('103', true, account), /暂未同步/);
  assert.equal(await library.reserve({ seriesId: '105', itemId: '106' }, account, () => true), false);
  assert.equal(await library.reserve({ seriesId: '105', itemId: '106' }, account, () => true), false);
  account = '202';
  assert.equal(await library.reserve(candidate, '101', () => true), false);
  assert.equal(writes, 5);
  await library.close();
});

test('manual reservation shares the auto queue and deduplicates against the account list', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-manual-reserve-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let writes = 0, pending = [];
  const notified = [];
  const candidate = { seriesId: '103', itemId: '104' };
  const library = new HongguoLibrary({
    directory, publish() {}, notify() {}, reserved: row => notified.push(row.itemId),
    async invoke(channel, kind, accountId, itemId) {
      if (channel === 'get-account-status') return { success: true, signedIn: true, account: { id: '101' } };
      if (channel === 'yytv-account-library-write') {
        assert.equal(itemId, candidate.itemId);
        writes++;
        pending = [reservation(itemId, candidate.seriesId, false)];
        return { success: true, accountId };
      }
      return { success: true, accountId, payload: reply('subscribe_items', kind === 'pending' ? pending : []) };
    },
  });
  assert.equal(await library.reservationState(candidate), 'available');
  assert.equal(await library.submitReservation(candidate, '101', () => false), 'unavailable');
  assert.deepEqual(await Promise.all([
    library.submitReservation(candidate, '101', () => true),
    library.reserve(candidate, '101', () => true),
  ]), ['reserved', false]);
  assert.equal(await library.reservationState(candidate), 'reserved');
  assert.equal(await library.submitReservation(candidate, '101', () => true), 'already-reserved');
  assert.equal(writes, 1);
  assert.deepEqual(notified, [candidate.itemId]);
  await library.close();
});

test('reservation expiry requires an authentication response', () => {
  for (const expired of [
    { status: 401 }, { status: 403, code: 'COOKIE_EXPIRED' },
    { code: 700, data: { error_msg: '登录凭证已失效，请重新登录' } },
    { code: 700, message: 'invalid session cookie' },
    { error_code: 'session_expired' },
    new Error('红果网页登录请求失败（HTTP 401）'),
  ]) assert.equal(isReservationSessionExpired(expired), true);
  for (const temporary of [
    { status: 403 }, { status: 429 }, { status: 502 }, { code: 700, message: '预约未开放' },
    { status: 200, code: 'EMPTY_RESPONSE' }, { code: 0, data: { message: '会话已过期' } },
    Object.assign(new Error('App 片源请求超时'), { code: 'ETIMEDOUT' }),
  ]) assert.equal(isReservationSessionExpired(temporary), false);
});

test('reservation polling uses two hours and skips guests', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-reservation-poll-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let signedIn = false, reads = 0, now = 1700000000000;
  const library = new HongguoLibrary({ directory, now: () => now, publish() {}, notify() {},
    async invoke(channel, _kind, accountId) {
      if (channel === 'get-account-status') return { success: true, signedIn, account: signedIn ? { id: '101' } : null };
      reads++;
      return { success: true, accountId, payload: reply('subscribe_items', []) };
    },
  });
  assert.equal(POLL_MS, 7200000);
  await library.poll();
  assert.equal(reads, 0);
  signedIn = true;
  await Promise.all([library.poll(), library.poll()]);
  assert.equal(reads, 2);
  now += POLL_MS - 1;
  await library.poll();
  assert.equal(reads, 2);
  now++;
  await library.poll();
  assert.equal(reads, 4);
  await library.close();
});

test('a rejected expired reservation can be submitted after signing in again', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-reservation-expiry-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const candidate = { itemId: '41', seriesId: '321' };
  let signedIn = true, writes = 0;
  const library = new HongguoLibrary({ directory, publish() {}, notify() {},
    async invoke(channel, kind, accountId) {
      if (channel === 'get-account-status') return { success: true, signedIn, account: signedIn ? { id: '101' } : null };
      if (channel === 'yytv-account-library-write') {
        if (++writes === 1) {
          signedIn = false;
          library.accountChanged();
          return { success: false, accountId, sessionExpired: true };
        }
        return { success: true, accountId };
      }
      return { success: true, accountId, payload: reply('subscribe_items',
        kind === 'pending' && writes === 2 ? [reservation(candidate.itemId, candidate.seriesId, false)] : []) };
    },
  });
  assert.equal(await library.submitReservation(candidate, '101', () => true), 'login');
  assert.equal(await library.submitReservation(candidate, '101', () => true), 'unavailable');
  assert.equal(writes, 1);
  signedIn = true;
  assert.equal(await library.submitReservation(candidate, '101', () => true), 'reserved');
  assert.equal(writes, 2);
  await library.close();
});

test('the host adapts catalog and native player calls without forwarding arbitrary IPC', async () => {
  const calls = [];
  const host = {
    async setLegacy() {},
    async invoke(channel, value) { calls.push([channel, value]); return { success: true }; },
    async publicCatalog(options) {
      calls.push(['catalog', options]);
      return { success: true, page: options.page, totalPages: 5, results: [{ series_id: '12345', series_title: '测试短剧', rank: 1,
        ...(options.category === 'subscribe-drama' && { upcoming: true, expected: '预计12月18日上线' }) }] };
    },
  };
  const result = await hongguoBridge(host, 'discover', { group: 'real', board: 'must-watch', page: 1 });
  assert.equal(result.rows[0].id, '12345');
  assert.equal(result.rows[0].rank, 1);
  assert.equal(result.hasMore, true);
  assert.deepEqual(calls[0], ['catalog', { category: 'must-watch-real-drama', page: 1 }]);
  await hongguoBridge(host, 'play', { id: '12345', episode: 3 });
  assert.deepEqual(calls[1], ['play-series', { seriesId: '12345', vidIndex: 3, resume: false, recommendation: false }]);
  const pending = (await hongguoBridge(host, 'discover', { group: 'all', board: 'subscribe', page: 1 })).rows[0];
  assert.deepEqual([pending.seriesId, pending.upcoming, pending.expected], ['', true, '预计12月18日上线']);
  await assert.rejects(hongguoBridge(host, 'discover', { group: 'comic', board: 'must-watch', page: 1 }));
  await assert.rejects(hongguoBridge(host, 'discover', { group: '__proto__', board: 'hot', page: 1 }));
  await assert.rejects(hongguoBridge(host, 'play', { id: 'file:///private', episode: 3 }));
  await assert.rejects(hongguoBridge(host, 'yytv-account-library-read', {}));
  await assert.rejects(hongguoBridge(host, 'login'), /扫码/);
});

test('the short drama progress bridge only reads the lightweight progress index', async () => {
  const index = { '131': { episode: 3, total: 8, completed: false } };
  const host = { invoke(channel) {
    assert.equal(channel, 'yytv-progress-index');
    return index;
  } };
  assert.deepEqual(await hongguoBridge(host, 'progress'), index);
});

test('the autoplay playlist persists order and preferences and deduplicates concurrent changes', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-playlist-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const open = () => new HongguoLibrary({ directory });
  const library = open();
  await Promise.all([
    library.playlist({ add: { id: '123' } }),
    library.playlist({ add: { id: '456' } }),
    library.playlist({ add: { id: '123' }, enabled: false }),
  ]);
  assert.deepEqual(await open().playlist(), { enabled: false, rows: [{ id: '123' }, { id: '456' }] });
  assert.deepEqual(await library.playlist({ remove: ['123'] }), { enabled: false, rows: [{ id: '456' }] });
});

test('manual watched updates accept only a valid series and explicit boolean', async () => {
  const host = { invoke() {}, setWatched: (id, watched) => ({ id, watched }) };
  assert.deepEqual(await hongguoBridge(host, 'set-watched', { id: '7630123456789012345', watched: true }),
    { id: '7630123456789012345', watched: true });
  await assert.rejects(hongguoBridge(host, 'set-watched', { id: '7630123456789012345', watched: 'true' }));
  await assert.rejects(hongguoBridge(host, 'set-watched', { id: 'not-a-series', watched: true }));
});

test('play bridge forwards recommendation origin and preserves account resume for ordinary viewing', async () => {
  const calls = [];
  const host = { invoke(...args) { calls.push(args); return { success: true }; } };
  const id = '7690000000000000001';
  await hongguoBridge(host, 'play', { id, episode: 12, recommendation: true, account: true });
  await hongguoBridge(host, 'play', { id, account: true });
  await hongguoBridge(host, 'play', { id, episode: 1 });
  assert.deepEqual(calls, [
    ['play-series', { seriesId: id, vidIndex: 12, resume: false, recommendation: true }],
    ['play-account-history', id],
    ['play-series', { seriesId: id, vidIndex: 1, resume: false, recommendation: false }],
  ]);
});

test('cancel pending by item ID, confirm remotely and allow only explicit rebooking', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-cancel-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const candidate = { itemId: '7706079553461963800', seriesId: '103' };
  const other = reservation('222', undefined, false);
  const writes = [], notices = [];
  let account = '101', pending = [reservation(candidate.itemId, undefined, false), other], online = [];
  let applied = false;
  const library = new HongguoLibrary({
    directory, publish() {}, notify(rows) { notices.push(...rows); },
    async invoke(channel, kind, accountId, itemId, add) {
      if (channel === 'get-account-status') return { success: true, signedIn: true, account: { id: account } };
      if (channel === 'yytv-account-library-write') {
        writes.push([kind, accountId, itemId, add]);
        if (applied) pending = add ? [reservation(itemId, candidate.seriesId, false), other] : [other];
        return { success: true, accountId };
      }
      return { success: true, accountId, payload: reply('subscribe_items', kind === 'pending' ? pending : online) };
    },
  });
  t.after(() => library.close());
  const row = (await library.data('pending')).rows[0];
  const input = { itemId: row.itemId, generation: row.reservationGeneration };
  const cancel = () => library.cancelReservation(input.itemId, input.generation);
  await assert.rejects(library.cancelReservation('', input.generation), /无效/);
  await assert.rejects(library.cancelReservation('103', input.generation), /待上线/);
  await assert.rejects(cancel(), /暂未确认/);
  assert.equal((await library.data('reservations')).pending.length, 2);
  applied = true;
  assert.equal(await cancel(), true);
  assert.deepEqual(writes, Array(2).fill(['reserve', '101', candidate.itemId, false]));
  assert.deepEqual((await library.data('pending')).rows.map(r => r.itemId), ['222']);
  await assert.rejects(cancel(), /待上线/);
  assert.equal(await library.reserve(candidate, account, () => true), false);
  assert.equal(writes.length, 2);
  online = [reservation(candidate.itemId, candidate.seriesId, true)];
  await library.data('reservations', true);
  assert.deepEqual(notices, []);
  online = [];
  assert.equal(await library.submitReservation(candidate, account, () => true), 'reserved');
  account = '202';
  await assert.rejects(cancel(), /账号已变化/);
  assert.equal(writes.length, 3);
});
