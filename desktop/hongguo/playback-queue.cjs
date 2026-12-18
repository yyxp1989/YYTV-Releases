const PLAYBACK_PRIORITY = Object.freeze({ playback: 0, nextEpisode: 1, download: 2, prefetch: 3 });

function createPlaybackQueue({ abortError, getDelay = () => 0, wait } = {}) {
  const jobs = new Map();
  let active, scheduled;

  function schedule() {
    if (active || scheduled || !jobs.size) return;
    scheduled = true;
    const delay = getDelay();
    if (delay > 0) void wait(delay).then(start);
    else queueMicrotask(start);
  }

  function detach(job) {
    if (jobs.get(job.key) === job) jobs.delete(job.key);
  }

  function publish(consumer, phase) {
    try { consumer.onPhase?.(phase); }
    catch { /* Progress reporting must not block the source queue. */ }
  }

  async function start() {
    scheduled = false;
    let next, best = Infinity;
    for (const job of jobs.values()) {
      for (const consumer of job.consumers) {
        const priority = consumer.getPriority?.() ?? PLAYBACK_PRIORITY.playback;
        if (priority < best) { next = job; best = priority; }
      }
    }
    if (!next) return;
    active = next;
    for (const consumer of next.consumers) publish(consumer, 'preparing');
    try {
      if (next.controller.signal.aborted) throw abortError(next.controller.signal);
      const result = await next.run(next.controller.signal);
      for (const consumer of next.consumers) consumer.resolve(result);
    } catch (error) {
      for (const consumer of next.consumers) consumer.reject(error);
    } finally {
      detach(next);
      active = null;
      schedule();
    }
  }

  function enqueue(key, { signal, getPriority, onPhase }, run) {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    let job = jobs.get(key);
    if (!job) {
      job = { key, run, controller: new AbortController(), consumers: new Set() };
      jobs.set(key, job);
    }
    let consumer, cancel;
    return new Promise((resolve, reject) => {
      consumer = { resolve, reject, getPriority, onPhase };
      cancel = () => {
        job.consumers.delete(consumer);
        if (!job.consumers.size) {
          detach(job);
          job.controller.abort();
        }
        reject(abortError(signal));
      };
      job.consumers.add(consumer);
      signal?.addEventListener('abort', cancel, { once: true });
      if (active || scheduled || getDelay() > 0) publish(consumer, job === active ? 'preparing' : 'waiting-source');
      schedule();
    }).finally(() => signal?.removeEventListener('abort', cancel));
  }

  return { enqueue };
}

module.exports = { createPlaybackQueue, PLAYBACK_PRIORITY };
