const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createOnlineCacheCleanup, findPlaybackCache, manageCompatCache, manageOnlineCache } = require('../hongguo-cache.cjs');

async function scratch(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yytv-short-cache-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('automatic short drama playback finds a lower quality cache before asking for a stream', async t => {
  const dir = await scratch(t);
  const valid = { complete: true, seriesId: '123', vidIndex: 7, buffer: Buffer.alloc(512) };
  const onlineCache = new Map([
    ['456:1080p', { ...valid, vidIndex: 8 }],
    ['456:720p', valid],
  ]);
  const lookup = {
    seriesId: '123', vid: '456', vidIndex: 7, quality: '1080p', automatic: true, onlineCache,
    onlineCacheKey: (vid, quality) => `${vid}:${quality}`,
    compatPathFor: (id, index, quality) => path.join(dir, `${id}_${index}_${quality}.mp4`),
  };
  assert.deepEqual(findPlaybackCache(lookup), { key: '456:720p', entry: valid });
  assert.equal(findPlaybackCache({ ...lookup, automatic: false }), null);
  const file = lookup.compatPathFor('123', 7, '720p');
  await fs.writeFile(file, Buffer.alloc(110 * 1024));
  onlineCache.set('456:720p', { ...valid, buffer: null, filePath: path.join(dir, 'missing.mp4') });
  assert.deepEqual(findPlaybackCache(lookup), { file, size: 110 * 1024 });
  const shortcut = lookup.compatPathFor('123', 7, '1080p');
  await fs.symlink(file, shortcut);
  assert.equal(findPlaybackCache({ ...lookup, automatic: false }), null);
});

test('compat cache clears completed cache episodes only and ignores unrelated files and symlinks', async t => {
  const profile = await scratch(t);
  const cache = path.join(profile, 'compat-cache');
  assert.equal(manageCompatCache(profile).bytes, 0);
  await fs.mkdir(cache);
  await fs.writeFile(path.join(cache, '123_001.mp4'), Buffer.alloc(78));
  await fs.writeFile(path.join(cache, 'hema123-digest_1445_1080p.mp4'), Buffer.alloc(33));
  const preserved = ['download.mp4', '123_001.mp4.part', '.tmp_123_001.mp4', '123_000.mp4', '123_0001.mp4'];
  for (const name of preserved) await fs.writeFile(path.join(cache, name), 'keep');
  const outside = path.join(profile, 'account-session.bin');
  await fs.writeFile(outside, 'keep outside');
  await fs.symlink(outside, path.join(cache, '123_003.mp4'));
  assert.deepEqual(manageCompatCache(profile), { bytes: 111, count: 2, removed: 0, failed: 0 });
  const titled = manageCompatCache(profile, false, new Map([['123', '示例短剧']]));
  assert.deepEqual(titled.items, [{ title: '示例短剧', episodes: [1], bytes: 78, count: 1 }]);
  assert.deepEqual(manageCompatCache(profile, true), { bytes: 0, count: 0, removed: 2, failed: 0 });
  assert.deepEqual((await fs.readdir(cache)).sort(), [...preserved, '123_003.mp4'].sort());
  assert.equal(await fs.readFile(outside, 'utf8'), 'keep outside');
  await fs.rename(cache, cache + '-real');
  await fs.symlink(cache + '-real', cache);
  assert.throws(() => manageCompatCache(profile, true), /缓存目录无效/);
});

test('online cache associates duplicate quality variants with one episode under the same title', () => {
  const cache = new Map([
    ['a', { size: 100, seriesId: '123', vidIndex: 7 }],
    ['a:1080p', { size: 400, seriesId: '123', vidIndex: 7 }],
  ]);
  const result = manageOnlineCache(cache, new Map(), () => {}, false, new Map([['123', '示例短剧']]));
  assert.deepEqual(result.items, [{ title: '示例短剧', episodes: [7], bytes: 500, count: 2 }]);
});

test('online cache leaves active sessions and readers in place and retains failed removals', async t => {
  const dir = await scratch(t);
  const held = { size: 2 };
  const filePath = path.join(dir, 'busy.mp4');
  await fs.writeFile(filePath, 'hold');
  const cache = new Map([
    ['active-key', { size: 1 }], ['other-active', held], ['reading', { size: 3, disk: { readers: 1 } }],
    ['idle', { size: 5 }], ['failed', { size: 4, filePath }],
  ]);
  const sessions = new Map([['a', { cacheKey: 'active-key' }], ['b', { entry: held }]]);
  const discard = key => cache.delete(key);
  assert.deepEqual(manageOnlineCache(cache, sessions, discard, false), { bytes: 15, count: 5, protectedCount: 3, removed: 0, failed: 0 });
  assert.deepEqual(manageOnlineCache(cache, sessions, discard, true), { bytes: 10, count: 4, protectedCount: 3, removed: 1, failed: 1 });
  assert.deepEqual([...cache.keys()], ['active-key', 'other-active', 'reading', 'failed']);
});

test('released episodes are cleaned independently and retried until a playback reader is idle', { timeout: 2500 }, async t => {
  const calls = [];
  let busy = true;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const deadline = setTimeout(() => finish(false), 2000);
  const cleanup = createOnlineCacheCleanup((seriesId, episode) => {
    calls.push([seriesId, episode]);
    if (seriesId === '123' && busy) {
      busy = false;
      return { busy: true };
    }
    if (seriesId === '123') finish(true);
    return { success: true };
  });
  t.after(() => { clearTimeout(deadline); cleanup.close(); });
  cleanup.queue('123', 1);
  cleanup.queue('123', 1);
  cleanup.queue('456', 2);
  assert.equal(await done, true);
  assert.deepEqual(calls, [['123', 1], ['456', 2], ['123', 1]]);
});
