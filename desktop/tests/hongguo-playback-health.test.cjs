const { test } = require('node:test');
const assert = require('node:assert/strict');
const { coreMediaRecovery, coreRecoveryQualityIndices, createPlaybackHealthMonitor, playbackHealthRecovery } = require('../hongguo/playback-health.cjs');

const sample = (seconds, time, frames = 60, dropped = 0, canDowngrade = true) => ({
  now: seconds * 1000, time, frames, dropped, canDowngrade, rate: 1, ready: 4, bufferedMs: 1500,
});
const reason = observation => observation?.reason;

test('a stalled clock recovers after six seconds, with or without frame counters', () => {
  const observe = createPlaybackHealthMonitor();
  for (const seconds of [0, 2, 4]) assert.equal(observe(sample(seconds, 12)), undefined);
  assert.equal(reason(observe(sample(6, 12))), 'stalled');
  observe();
  for (const seconds of [8, 10, 12]) assert.equal(observe(sample(seconds, 15, NaN)), undefined);
  assert.equal(reason(observe(sample(14, 15, NaN))), 'stalled');
});

test('an advancing clock with no new displayed frames is detected separately', () => {
  const observe = createPlaybackHealthMonitor();
  for (const seconds of [0, 2, 4]) assert.equal(observe(sample(seconds, 12 + seconds)), undefined);
  assert.equal(reason(observe(sample(6, 18))), 'frozen');
});

test('only sustained drops in automatic 1080p request a downgrade', () => {
  for (const canDowngrade of [true, false]) {
    const observe = createPlaybackHealthMonitor();
    for (let seconds = 0; seconds < 8; seconds += 2) {
      assert.equal(observe(sample(seconds, 12 + seconds, 60 + seconds * 30, seconds * 14, canDowngrade)), undefined);
    }
    assert.equal(reason(observe(sample(8, 20, 300, 112, canDowngrade))), canDowngrade ? 'dropped' : undefined);
  }
});

test('twice-speed presentation remains healthy even when the decoder reports 30 percent dropped', () => {
  const observe = createPlaybackHealthMonitor();
  for (let seconds = 0; seconds <= 12; seconds += 2) {
    const metrics = { ...sample(seconds, 2 * seconds, 100 + seconds * 60, seconds * 18),
      rate: 2, presented: 20 + seconds * 56 };
    assert.equal(observe(metrics), undefined);
  }
});

test('repeated low presentation with enough buffer requests 720p and reports what was measured', () => {
  const observe = createPlaybackHealthMonitor();
  const metrics = seconds => ({ ...sample(seconds, seconds * 2, 100 + seconds * 60, seconds * 18),
    rate: 2, presented: 20 + seconds * 12 });
  for (let seconds = 0; seconds < 8; seconds += 2) assert.equal(observe(metrics(seconds)), undefined);
  const outcome = observe(metrics(8));
  assert.deepEqual(outcome, { reason: 'dropped', observedMs: 8000, presentedFps: 12, dropPercent: 30 });
  assert.equal(playbackHealthRecovery(outcome.reason, true, {}), 'downgraded');
  assert.equal(playbackHealthRecovery(outcome.reason, false, {}), undefined);
});

test('a starved buffer reconnects first and an isolated refill cannot trigger a decode downgrade', () => {
  const observe = createPlaybackHealthMonitor();
  const metrics = seconds => ({ ...sample(seconds, 8, 120, 0), ready: 2, bufferedMs: 50 });
  for (let seconds = 0; seconds < 6; seconds += 2) assert.equal(observe(metrics(seconds)), undefined);
  const outcome = observe(metrics(6));
  assert.equal(outcome.reason, 'buffering');
  assert.equal(playbackHealthRecovery(outcome.reason, true, {}), 'reconnect');
  assert.equal(playbackHealthRecovery(outcome.reason, true, { reconnect: true }), 'downgraded');
  assert.equal(observe(sample(8, 8, 120, 0)), undefined);
});

test('pauses, seeks, background timer gaps and momentary drops break the observation window', () => {
  const observe = createPlaybackHealthMonitor();
  const signals = [sample(0, 4), sample(2, 4), sample(4, 4), undefined, sample(6, 4), sample(8, 4),
    sample(20, 4), sample(22, 40), sample(24, 40), sample(26, 12), sample(28, 14, 120, 30),
    sample(30, 16, 180, 30), sample(32, 18, 240, 30), sample(34, 20, 300, 30)];
  for (const signal of signals) assert.equal(observe(signal), undefined);
});

test('a Core media error on a fresh 720p stream reconnects once at the same quality', () => {
  for (const code of [2, 3, 4]) {
    const failure = { code, quality: '720p', automatic: true, online: true };
    assert.equal(coreMediaRecovery({ ...failure, recovery: {} }), 'reconnect');
    assert.equal(coreMediaRecovery({ ...failure, recovery: { reconnect: true } }), undefined);
  }
});

test('automatic 1080p can downgrade while manual quality reconnects and denials stop', () => {
  const failure = { code: 3, quality: '1080p', online: true, recovery: {} };
  assert.equal(coreMediaRecovery({ ...failure, automatic: true }), 'downgraded');
  assert.equal(coreMediaRecovery({ ...failure, automatic: false }), 'reconnect');
  assert.equal(coreMediaRecovery({ ...failure, automatic: true, recovery: { downgraded: true } }), 'reconnect');
  assert.equal(coreMediaRecovery({ ...failure, automatic: true, recovery: { downgraded: true, reconnect: true } }), undefined);
  assert.equal(coreMediaRecovery({ ...failure, automatic: true, code: 4 }), 'reconnect');
  assert.equal(coreMediaRecovery({ ...failure, automatic: true, code: 4, recovery: { reconnect: true } }), 'downgraded');
  assert.equal(coreMediaRecovery({ ...failure, automatic: true, code: 2, recovery: { reconnect: true } }), 'downgraded');
  assert.equal(coreMediaRecovery({ ...failure, denied: true }), undefined);
  assert.equal(coreMediaRecovery({ ...failure, online: false }), undefined);
  assert.equal(coreMediaRecovery({ ...failure, code: 1 }), undefined);
});

test('recovery tries the remaining explicit quality when preparation fails', () => {
  assert.deepEqual(coreRecoveryQualityIndices(0, true, { reconnect: true }), [0, 1]);
  assert.deepEqual(coreRecoveryQualityIndices(1, true, { downgraded: true }), [1, 0]);
  assert.deepEqual(coreRecoveryQualityIndices(1, true, { reconnect: true, downgraded: true }), [1]);
  assert.deepEqual(coreRecoveryQualityIndices(0, false, { reconnect: true }), [0]);
});

test('only uninterrupted playback with advancing video frames re-arms a completed reconnect', () => {
  const recovery = { reconnect: true, downgraded: true };
  const error = { code: 3, quality: '720p', automatic: true, online: true, recovery };
  const observe = createPlaybackHealthMonitor(() => { recovery.reconnect = false; });
  const frame = (seconds, presented = seconds * 24, hasPicture = true) => ({
    ...sample(seconds, seconds), presented, hasPicture,
  });
  for (let seconds = 0; seconds <= 12; seconds += 2) observe(frame(seconds, seconds * 24, false));
  for (let seconds = 14; seconds <= 24; seconds += 2) observe(frame(seconds, 12 * 24));
  assert.equal(coreMediaRecovery(error), undefined);
  for (let seconds = 26; seconds <= 32; seconds += 2) observe(frame(seconds));
  observe();
  for (let seconds = 34; seconds <= 42; seconds += 2) observe(frame(seconds));
  assert.equal(coreMediaRecovery(error), undefined);
  observe(frame(44));
  assert.equal(recovery.downgraded, true);
  assert.equal(coreMediaRecovery(error), 'reconnect');
});
