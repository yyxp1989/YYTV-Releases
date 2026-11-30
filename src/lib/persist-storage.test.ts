import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('update flush writes the latest throttled settings immediately', async () => {
  vi.useFakeTimers(); vi.resetModules();
  const setItem = vi.fn(); vi.stubGlobal('localStorage', { setItem });
  const { createThrottledStorage, flushPendingPersistStrict } = await import('./persist-storage');
  const storage = createThrottledStorage(); storage.setItem('settings', 'old'); storage.setItem('settings', 'latest');
  expect(setItem).not.toHaveBeenCalled(); flushPendingPersistStrict(); expect(setItem).toHaveBeenCalledWith('settings', 'latest');
});
it('a quota failure aborts update preparation and retains the pending settings for retry', async () => {
  vi.useFakeTimers(); vi.resetModules();
  const setItem = vi.fn().mockImplementationOnce(() => { throw new Error('quota'); }); vi.stubGlobal('localStorage', { setItem });
  const { createThrottledStorage, flushPendingPersistStrict } = await import('./persist-storage');
  createThrottledStorage().setItem('settings', 'new-value'); expect(() => flushPendingPersistStrict()).toThrow('quota');
  flushPendingPersistStrict(); expect(setItem).toHaveBeenLastCalledWith('settings', 'new-value'); expect(setItem).toHaveBeenCalledTimes(2);
});
