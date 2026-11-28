const test = require('node:test');
const assert = require('node:assert/strict');
const { HGHub } = require('../hghub.cjs');

const RELEASE_URL = 'https://api.github.com/repos/zxsos/HGhubX/releases/latest';

function setup(t) {
  const hub = new HGHub({});
  hub.start = async () => {
    hub.live = { module: { version: '1.2.3' }, child: { stdin: { end() {} } } };
    return hub.viewURL();
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => hub.stop());
  return hub;
}

async function dwell(t, milliseconds = 5_000) {
  t.mock.timers.tick(milliseconds);
  await new Promise(resolve => setImmediate(resolve));
}

test('HGhub checks only after a continuous five-second user visit and does not recheck a current version', async t => {
  const hub = setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, RELEASE_URL);
    return Response.json({ tag_name: 'v1.2.3' });
  });
  await assert.rejects(hub.open(true));
  hub.hidden = false;
  await hub.open();
  await dwell(t);
  assert.equal(fetch.mock.callCount(), 0);

  hub.close();
  await hub.open(true);
  await dwell(t, 4_999);
  assert.equal(fetch.mock.callCount(), 0);
  hub.close();
  await dwell(t);
  assert.equal(fetch.mock.callCount(), 0);

  await hub.open(true);
  await hub.open(); // A repeated renderer open preserves the first timer.
  await dwell(t, 4_999);
  assert.equal(fetch.mock.callCount(), 0);
  await dwell(t, 1);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(hub.checkedThisSession, true);

  hub.close();
  await hub.open(true);
  await dwell(t, 10 * 60 * 60_000);
  assert.equal(fetch.mock.callCount(), 1);
});

test('leaving HGhub aborts a pending check and the next user visit can retry', async t => {
  const hub = setup(t);
  hub.hidden = false;
  let pending;
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    if (pending) return Response.json({ tag_name: 'v1.2.3' });
    pending = signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  await hub.open(true);
  await dwell(t);
  assert.equal(fetch.mock.callCount(), 1);
  hub.close();
  assert.equal(pending.aborted, true);
  await hub.open(true);
  await dwell(t);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(hub.checkedThisSession, true);
});
