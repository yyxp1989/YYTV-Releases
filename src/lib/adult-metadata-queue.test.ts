import { expect, it, vi } from 'vitest';
import { JavDbRateLimitError } from './adult-metadata';
import { AdultMetadataQueue, H_METADATA_CONNECTION_ERROR, type AdultMetadataJob, type AdultQueueSnapshot } from './adult-metadata-queue';

function fixture(taskIntervalMs: number | 'default' = 0) {
  let snapshot: AdultQueueSnapshot | undefined;
  const onError = vi.fn();
  const queue = new AdultMetadataQueue(value => { snapshot = value; }, onError, error => error instanceof TypeError, 1,
    taskIntervalMs === 'default' ? undefined : taskIntervalMs);
  const job = (id: string, section: AdultMetadataJob['section'], run: AdultMetadataJob['run']): AdultMetadataJob =>
    ({ id, section, title: id, kind: 'lookup', run });
  return { queue, job, read: () => snapshot!, onError };
}

it('alternates categories in a serial queue and deduplicates across catalogue views', async () => {
  const { queue, job, read } = fixture();
  const releases = new Map<string, () => void>();
  const gating = (id: string, section: AdultMetadataJob['section']) => job(id, section,
    () => new Promise(resolve => releases.set(id, () => resolve('matched'))));
  const film = gating('A', 'movie');
  queue.add([film, gating('B', 'movie'), gating('C', 'anime')]);
  queue.add([film, gating('D', 'anime')]);
  await vi.waitFor(() => expect([...releases.keys()]).toEqual(['A']));
  expect(read().waiting.map(task => task.id)).toEqual(['B', 'C', 'D']);
  releases.get('A')!();
  await vi.waitFor(() => expect(releases.has('C')).toBe(true));
  releases.get('C')!();
  await vi.waitFor(() => expect(releases.has('B')).toBe(true));
  releases.get('B')!();
  await vi.waitFor(() => expect(releases.has('D')).toBe(true));
  releases.get('D')!();
  await vi.waitFor(() => expect(read().progress).toEqual({
    movie: { matched: 2, failed: 0, unmatched: 0 }, anime: { matched: 2, failed: 0, unmatched: 0 },
  }));
  queue.add([film]);
  expect(read().active).toHaveLength(0);
});

it('waits five seconds after a task finishes and reschedules the next task when the interval changes', async () => {
  vi.useFakeTimers();
  try {
    const { queue, job, read } = fixture('default');
    const firstDone = Promise.withResolvers<'matched'>();
    const next = vi.fn(async () => 'matched' as const);
    queue.add([job('first', 'movie', () => firstDone.promise), job('second', 'anime', next), job('third', 'movie', next)]);
    await vi.advanceTimersByTimeAsync(8000);
    expect(next).not.toHaveBeenCalled();
    firstDone.resolve('matched');
    await vi.advanceTimersByTimeAsync(4999);
    expect(read().waiting.map(task => task.id)).toEqual(['second', 'third']);
    await vi.advanceTimersByTimeAsync(1);
    expect(next).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4000);
    queue.setTaskInterval(10);
    await vi.advanceTimersByTimeAsync(1000);
    expect(next).toHaveBeenCalledOnce();
    queue.setTaskInterval(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(next).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('runs ready rank jobs ahead of ordinary source supplements', async () => {
  const { queue, job } = fixture();
  const order: string[] = [];
  const run = (id: string) => async () => { order.push(id); return 'matched' as const; };
  queue.pauseJavDb();
  queue.add([
    { ...job('source', 'movie', run('source')), requiresJavDb: true },
    { ...job('rank', 'movie', run('rank')), requiresJavDb: true, priority: true },
  ]);
  expect(order).toEqual([]);
  queue.resumeJavDb();
  await vi.waitFor(() => expect(order).toEqual(['rank', 'source']));
});

it('cancels a hidden category and drains running writes before a global clear', async () => {
  const { queue, job, read } = fixture();
  const movieFinish = Promise.withResolvers<void>();
  const animeFinish = Promise.withResolvers<void>();
  const movieWrite = vi.fn();
  const animeWrite = vi.fn();
  queue.add([job('film', 'movie', async signal => {
    await movieFinish.promise;
    signal.throwIfAborted();
    movieWrite();
    return 'matched';
  }), job('anime', 'anime', async signal => {
    await animeFinish.promise;
    signal.throwIfAborted();
    animeWrite();
    return 'matched';
  })]);
  expect(read().active).toHaveLength(1);
  expect(read().waiting.map(task => task.id)).toEqual(['anime']);
  queue.setEnabled('anime', false);
  expect(read().active.map(task => task.id)).toEqual(['film']);
  queue.add([job('other-anime', 'anime', async () => 'matched')], true);
  expect(read().waiting).toHaveLength(0);
  const drained = queue.stop();
  expect(read().active).toHaveLength(0);
  movieFinish.resolve();
  animeFinish.resolve();
  await drained;
  expect(movieWrite).not.toHaveBeenCalled();
  expect(animeWrite).not.toHaveBeenCalled();
  queue.add([job('film-new', 'movie', async () => 'matched')]);
  expect(read().active).toHaveLength(0);
});

it('stops both categories on a repeated connection failure and resumes on demand', async () => {
  const { queue, job, read, onError } = fixture();
  const offline = vi.fn(async () => { throw new TypeError('offline'); });
  const first = job('first', 'movie', offline);
  queue.add([first]);
  await vi.waitFor(() => expect(read().error).toBe(H_METADATA_CONNECTION_ERROR));
  expect(offline).toHaveBeenCalledTimes(2);
  expect(onError).toHaveBeenCalledTimes(1);
  queue.add([job('ignored', 'anime', async () => 'matched')]);
  expect(read().waiting).toHaveLength(0);
  queue.resume(true);
  queue.add([job('fresh', 'anime', async () => 'matched')]);
  await vi.waitFor(() => expect(read().progress.anime.matched).toBe(1));
  expect(read().error).toBeUndefined();
});

it('trips the network stop after consecutive failures across different tasks', async () => {
  const { queue, job, read, onError } = fixture();
  const offline = vi.fn(async () => { throw new TypeError('offline'); });
  queue.add(['a', 'b', 'c', 'd'].map(id => job(id, id === 'b' ? 'anime' : 'movie', offline)));
  await vi.waitFor(() => expect(read().error).toBe(H_METADATA_CONNECTION_ERROR));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(read().waiting).toHaveLength(0);
});

it('allows a reopened category to queue a replacement for an aborting job without overlapping writes', async () => {
  const { queue, job, read } = fixture();
  const finish = Promise.withResolvers<void>();
  const first = vi.fn(async () => { await finish.promise; return 'matched' as const; });
  const second = vi.fn(async () => 'matched' as const);
  queue.add([job('anime', 'anime', first)]);
  await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
  queue.setEnabled('anime', false);
  queue.setEnabled('anime', true);
  queue.add([job('anime', 'anime', second)]);
  expect(second).not.toHaveBeenCalled();
  finish.resolve();
  await vi.waitFor(() => expect(read().progress.anime.matched).toBe(1));
  expect(second).toHaveBeenCalledOnce();
});

it('waits for login before film lookup and resumes film and supplement work after login', async () => {
  const { queue, job, read } = fixture();
  const film = vi.fn(async () => 'matched' as const);
  const tags = vi.fn(async () => 'matched' as const);
  queue.pauseJavDb();
  queue.add([{ ...job('tag', 'anime', tags), kind: 'tags', requiresJavDb: true },
    { ...job('film', 'movie', film), requiresJavDb: true },
    job('anime', 'anime', async () => 'matched')]);
  await vi.waitFor(() => expect(read().progress.anime.matched).toBe(1));
  expect(read().moviesWaitingForLogin).toBe(1);
  expect(read().waiting.map(task => task.id)).toEqual(['tag', 'film']);
  expect(film).not.toHaveBeenCalled();
  expect(tags).not.toHaveBeenCalled();
  queue.resumeJavDb();
  await vi.waitFor(() => expect(read().progress.movie.matched).toBe(1));
  expect(read().moviesWaitingForLogin).toBe(0);
  expect(tags).toHaveBeenCalledOnce();
});

it('requeues an active film lookup when JavDB logs out', async () => {
  const { queue, job, read } = fixture();
  const film = vi.fn<(signal: AbortSignal) => Promise<'matched'>>();
  film.mockImplementationOnce(signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  })).mockResolvedValue('matched');
  queue.add([{ ...job('film', 'movie', film), requiresJavDb: true }]);
  await vi.waitFor(() => expect(film).toHaveBeenCalledOnce());
  queue.pauseJavDb();
  expect(read().moviesWaitingForLogin).toBe(1);
  queue.resumeJavDb();
  await vi.waitFor(() => expect(read().progress.movie.matched).toBe(1));
  expect(film).toHaveBeenCalledTimes(2);
});

it('preserves JavDB jobs through a rate limit while other jobs continue', async () => {
  vi.useFakeTimers();
  try {
    const { queue, job, read, onError } = fixture();
    const until = Date.now() + 50_000;
    const limited = vi.fn().mockRejectedValueOnce(new JavDbRateLimitError(until)).mockResolvedValue('matched');
    const ordered = vi.fn(async () => 'matched' as const);
    queue.add([{ ...job('limited', 'movie', limited), requiresJavDb: true }]);
    await vi.advanceTimersByTimeAsync(1);
    queue.add([{ ...job('next', 'movie', ordered), requiresJavDb: true }, job('offline', 'anime', ordered)]);
    await vi.advanceTimersByTimeAsync(1);
    expect(read().javDbRetryAt).toBe(until);
    expect(read().waiting.map(task => task.id)).toEqual(['limited', 'next']);
    expect(read().progress.anime.matched).toBe(1);
    expect(read().progress.movie.failed).toBe(0);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(read().progress.movie.matched).toBe(2);
    expect(read().waiting).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('cancels jobs paused for login without issuing a lookup after sign-in', async () => {
  const { queue, job, read } = fixture();
  const film = vi.fn(async () => 'matched' as const);
  queue.pauseJavDb();
  queue.add([{ ...job('film', 'movie', film), requiresJavDb: true }]);
  expect(read().waiting).toHaveLength(1);
  await queue.stop();
  queue.resumeJavDb();
  expect(read().waiting).toHaveLength(0);
  expect(film).not.toHaveBeenCalled();
});
