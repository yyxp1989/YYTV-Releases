import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FOLLOW_POLL_INTERVAL_MS, FollowPolling } from './follow-polling';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-24T08:00:00Z')); });
afterEach(() => vi.useRealTimers());

it('checks once at startup and every two hours, without extra work on ordinary focus', async () => {
  const check = vi.fn().mockResolvedValue(undefined), polling = new FollowPolling(check);
  polling.start(); await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(FOLLOW_POLL_INTERVAL_MS - 1); polling.wake(); expect(check).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1); expect(check).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(FOLLOW_POLL_INTERVAL_MS); expect(check).toHaveBeenCalledTimes(3); polling.stop();
});
it('coalesces many overdue wake events into one catch-up check after sleep', async () => {
  const check = vi.fn().mockResolvedValue(undefined), polling = new FollowPolling(check);
  polling.start(); await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() + 12 * 60 * 60 * 1000);
  polling.wake(); polling.wake(); polling.wake(); await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledTimes(2); polling.stop();
});
it('does not overlap a long running check, even across multiple due timers', async () => {
  let finish!: () => void;
  const check = vi.fn(() => new Promise<void>(resolve => { finish = resolve; })), polling = new FollowPolling(check);
  polling.start(); await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(FOLLOW_POLL_INTERVAL_MS * 3); polling.wake(); expect(check).toHaveBeenCalledTimes(1);
  finish(); await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(1000); expect(check).toHaveBeenCalledTimes(2);
  polling.stop(); finish(); await vi.advanceTimersByTimeAsync(0);
});
it('defers offline checks and catches up once when online again', async () => {
  let online = false;
  const check = vi.fn().mockResolvedValue(undefined), polling = new FollowPolling(check, () => online);
  polling.start(); await vi.advanceTimersByTimeAsync(180000); expect(check).not.toHaveBeenCalled();
  online = true; polling.wake(); await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(1); polling.stop();
});
it('retries at the next interval after a failed pass and handles clocks moving backwards', async () => {
  const check = vi.fn().mockRejectedValue(new Error('offline')), polling = new FollowPolling(check);
  polling.start(); await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(FOLLOW_POLL_INTERVAL_MS); expect(check).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() - FOLLOW_POLL_INTERVAL_MS); polling.wake(); await vi.advanceTimersByTimeAsync(0); expect(check).toHaveBeenCalledTimes(3); polling.stop();
});
it('cancels timers and suppresses checks queued just before unmount', async () => {
  const check = vi.fn().mockResolvedValue(undefined), polling = new FollowPolling(check);
  polling.start(); polling.stop(); await vi.advanceTimersByTimeAsync(FOLLOW_POLL_INTERVAL_MS * 3); polling.wake(); expect(check).not.toHaveBeenCalled();
});
