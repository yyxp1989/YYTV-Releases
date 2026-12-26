import { afterEach, expect, it, vi } from 'vitest';
import { startCoverTask, waitForCoverWork } from './adult-cover-task';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('ends a stalled chain even when its current operation ignores cancellation', async () => {
  vi.useFakeTimers();
  const endCoverTask = vi.fn(async (_: number) => {});
  vi.stubGlobal('window', { libreTVDesktop: { beginCoverTask: async () => 7, endCoverTask } });
  const controller = new AbortController();
  const task = startCoverTask(controller);
  const scope = await task.scope();
  const held = waitForCoverWork(new Promise<never>(() => {}), controller.signal).finally(task.close);
  const stopped = expect(held).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(80_000);
  scope.progress();
  await vi.advanceTimersByTimeAsync(89_999);
  expect(controller.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await stopped;
  expect(endCoverTask.mock.calls).toEqual([[7]]);
});

it('releases a desktop task that registers after manual cancellation', async () => {
  let register!: (id: number) => void;
  const endCoverTask = vi.fn(async (_: number) => {});
  vi.stubGlobal('window', { libreTVDesktop: { beginCoverTask: () => new Promise(resolve => { register = resolve; }), endCoverTask } });
  const controller = new AbortController();
  const task = startCoverTask(controller);
  const scope = expect(task.scope().finally(task.close)).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await scope;
  register(9);
  await Promise.resolve();
  expect(endCoverTask.mock.calls).toEqual([[9]]);
});
