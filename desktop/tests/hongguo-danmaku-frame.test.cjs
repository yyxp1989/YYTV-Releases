const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDanmakuFrameGate } = require('../hongguo/danmaku-frame.cjs');

test('high refresh displays update the danmaku model about 60 times per second', () => {
  for (const refresh of [30, 59.94, 60, 90, 120, 144]) {
    const allow = createDanmakuFrameGate();
    const painted = [];
    for (let frame = 0; frame < refresh * 6; frame++) {
      const timestamp = frame * 1000 / refresh;
      if (allow(timestamp)) painted.push(timestamp);
    }
    assert.ok(Math.abs(painted.length - 6 * Math.min(60, refresh)) <= 1, `${refresh} Hz: ${painted.length} paints`);
    assert.ok(painted.every((time, index) => !index || time - painted[index - 1] <= 1000 / refresh + 1000 / 60));
  }
});

test('a resumed danmaku animation starts immediately and does not catch up with multiple paints', () => {
  const allow = createDanmakuFrameGate();
  assert.equal(allow(0, true), true);
  assert.equal(allow(8), false);
  assert.equal(allow(10, true), true);
  assert.equal(allow(18), false);
  assert.equal(allow(10_000), true);
  assert.equal(allow(10_008), false);
  assert.equal(allow(10_017), true);
});
