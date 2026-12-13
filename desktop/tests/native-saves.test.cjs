const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { NativeSaves } = require('../native-saves.cjs');

test('streamed native saves preserve write order and atomically replace the selected file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'libretv-save-'));
  const destination = path.join(root, 'test.ts');
  const saves = new NativeSaves();
  try {
    await fs.writeFile(destination, 'original');
    const id = await saves.open(destination);
    await Promise.all([saves.write(id, Buffer.from('first')), saves.write(id, Buffer.from('second'))]);
    assert.equal(await fs.readFile(destination, 'utf8'), 'original');
    await saves.close(id);
    assert.equal(await fs.readFile(destination, 'utf8'), 'firstsecond');
    assert.deepEqual(await fs.readdir(root), ['test.ts']);
  } finally { await saves.abortAll(); await fs.rm(root, { recursive: true, force: true }); }
});

test('cancel and shutdown remove partial downloads without altering an existing file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'libretv-save-'));
  const destination = path.join(root, 'test.ts');
  const saves = new NativeSaves();
  try {
    await fs.writeFile(destination, 'original');
    const id = await saves.open(destination);
    await saves.write(id, Buffer.from('partial'));
    await saves.abortAll();
    assert.equal(await fs.readFile(destination, 'utf8'), 'original');
    assert.deepEqual(await fs.readdir(root), ['test.ts']);
    assert.throws(() => saves.write(id, Buffer.from('bad')), /已关闭/);
    const next = await saves.open(destination);
    assert.throws(() => saves.write(next, 'invalid'), /无效/);
  } finally { await saves.abortAll(); await fs.rm(root, { recursive: true, force: true }); }
});
