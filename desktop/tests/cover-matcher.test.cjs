const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { CoverMatcher } = require('../cover-matcher.cjs');

async function setup(t, timeouts) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-cover-task-'));
  const file = path.join(dir, 'cover-tool');
  await fs.writeFile(file, `#!${process.execPath}
const indexes = new Set();
let pending = Buffer.alloc(0), request;
process.stdin.on('data', chunk => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    if (!request) {
      const end = pending.indexOf(10);
      if (end < 0) return;
      request = JSON.parse(pending.subarray(0, end));
      pending = pending.subarray(end + 1);
    }
    const { id, action, index, bytes = 0 } = request;
    if (pending.length < bytes) return;
    pending = pending.subarray(bytes);
    request = undefined;
    if (action === 'append') indexes.add(index);
    if (action === 'drop') indexes.delete(index);
    const result = action === 'match' ? [...indexes].sort() : process.pid;
    console.log(JSON.stringify({ id, result }));
  }
});
`, { mode: 0o700 });
  const matcher = new CoverMatcher(file, timeouts);
  t.after(async () => {
    matcher.reset();
    await fs.rm(dir, { force: true, recursive: true });
  });
  return matcher;
}

function request(matcher, action, index, taskId) {
  if (action === 'hashPixels') {
    const frame = Buffer.alloc(5 + 8 + 20 * 9 * 8 * 4);
    frame[0] = 3;
    frame.writeDoubleLE(1, 5);
    return matcher.request(frame);
  }
  const frame = Buffer.alloc(5 + (action === 'append' ? 2 : 42), 10);
  frame[0] = action === 'append' ? 1 : 2;
  frame.writeUInt32LE(index, 1);
  return matcher.request(frame, taskId);
}

test('keeps the worker while another task waits, then releases it and starts fresh on demand', async t => {
  const matcher = await setup(t, { idleMs: 40, stalledMs: 3000 });
  const first = matcher.beginTask(() => assert.fail('unexpected timeout'));
  const other = matcher.beginTask(() => assert.fail('unexpected timeout'));
  const pid = await request(matcher, 'append', 1, first);
  await request(matcher, 'append', 2, other);
  const worker = matcher.child;
  matcher.endTask(first);
  await delay(90);
  assert.equal(matcher.child, worker);
  assert.deepEqual(await request(matcher, 'match', 2, other), [2]);
  assert.throws(() => request(matcher, 'append', 9, first), /任务已结束/);
  const exited = once(worker, 'exit');
  matcher.endTask(other);
  await exited;
  assert.equal(matcher.child, undefined);
  assert.notEqual(await request(matcher, 'hashPixels'), pid);
});

test('progress renews the inactivity limit, and a stalled task still drops its index without a renderer reply', async t => {
  const matcher = await setup(t, { idleMs: 30, stalledMs: 320 });
  const { promise: expired, resolve } = Promise.withResolvers();
  const first = matcher.beginTask(resolve);
  await request(matcher, 'append', 1, first);
  for (let round = 0; round < 4; round++) {
    assert.equal(matcher.progressTask(first), true);
    await delay(105);
  }
  assert.equal(matcher.progressTask(first), true);
  const worker = matcher.child;
  const exited = once(worker, 'exit');
  assert.equal(await expired, first);
  assert.throws(() => request(matcher, 'match', 1, first), /任务已结束/);
  await exited;
  assert.equal(matcher.child, undefined);
});
