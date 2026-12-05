const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate: turn } = require('node:timers/promises');
const { createPlaybackQueue, PLAYBACK_PRIORITY: priority } = require('../hongguo/playback-queue.cjs');

const abortError = () => Object.assign(new Error('cancelled'), { code: 'ERR_CANCELED' });

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('foreground, next episode and offline downloads precede speculative prefetch', async () => {
  const queue = createPlaybackQueue({ abortError });
  const held = deferred(), order = [], phases = [];
  const enqueue = (name, value) => queue.enqueue(name, {
    getPriority: () => value, onPhase: phase => phases.push([name, phase]),
  }, () => order.push(name));
  const active = queue.enqueue('active', {}, () => held.promise);
  await turn();
  const tasks = [enqueue('prefetch', priority.prefetch), enqueue('download 1', priority.download),
    enqueue('download 2', priority.download), enqueue('next', priority.nextEpisode), enqueue('viewer', priority.playback)];
  assert.deepEqual(order, [], 'arrivals must not preempt the active lookup');
  assert.deepEqual(phases.at(-1), ['viewer', 'waiting-source']);
  held.resolve();
  await Promise.all([active, ...tasks]);
  assert.deepEqual(order, ['viewer', 'next', 'download 1', 'download 2', 'prefetch']);
  assert.deepEqual(phases.filter(([, phase]) => phase === 'preparing').map(([name]) => name), order);
});

test('selection occurs after cooldown and reads the latest prefetch priority', async () => {
  const cooldown = deferred(), order = [];
  const queue = createPlaybackQueue({ abortError, getDelay: () => 1000, wait: () => cooldown.promise });
  let prefetchPriority = priority.prefetch;
  const background = queue.enqueue('batch', { getPriority: () => priority.download }, () => order.push('batch'));
  const prefetch = queue.enqueue('episode', { getPriority: () => prefetchPriority }, () => order.push('episode'));
  prefetchPriority = priority.playback;
  cooldown.resolve();
  await Promise.all([background, prefetch]);
  assert.deepEqual(order, ['episode', 'batch']);
});

test('selecting the prefetched episode shares one lookup and closing a consumer leaves the other running', async () => {
  const queue = createPlaybackQueue({ abortError });
  const active = deferred(), result = deferred(), entered = deferred(), order = [];
  const hold = queue.enqueue('active', {}, () => active.promise);
  await turn();
  const prefetch = new AbortController(), player = new AbortController();
  const episode = queue.enqueue('episode', { signal: prefetch.signal, getPriority: () => priority.prefetch }, signal => {
    order.push('episode');
    entered.resolve(signal);
    return result.promise;
  });
  const viewer = queue.enqueue('episode', { signal: player.signal }, () => assert.fail('same lookup enqueued twice'));
  const batch = queue.enqueue('batch', { getPriority: () => priority.download }, () => order.push('batch'));
  active.resolve();
  const sharedSignal = await entered.promise;
  prefetch.abort();
  await assert.rejects(episode, { code: 'ERR_CANCELED' });
  assert.equal(sharedSignal.aborted, false);
  result.resolve('media');
  assert.equal(await viewer, 'media');
  await Promise.all([hold, batch]);
  assert.deepEqual(order, ['episode', 'batch']);
});

test('canceling the last queued or active consumer does not poison a replacement', async () => {
  const queue = createPlaybackQueue({ abortError });
  const entered = deferred(), cancelledActive = new AbortController(), cancelledPending = new AbortController();
  const active = queue.enqueue('episode', { signal: cancelledActive.signal }, signal => new Promise(resolve => {
    signal.addEventListener('abort', resolve, { once: true });
    entered.resolve();
  }));
  await entered.promise;
  const pending = queue.enqueue('queued', { signal: cancelledPending.signal }, () => assert.fail('cancelled queued work started'));
  cancelledPending.abort();
  cancelledActive.abort();
  await Promise.all([assert.rejects(active, { code: 'ERR_CANCELED' }), assert.rejects(pending, { code: 'ERR_CANCELED' })]);
  assert.equal(await queue.enqueue('episode', {}, () => 'fresh'), 'fresh');
});
