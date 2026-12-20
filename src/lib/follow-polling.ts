export const FOLLOW_POLL_INTERVAL_MS = 2 * 60 * 60 * 1000;

/** Wall-clock scheduling coalesces timer, focus, reconnect and wake-up events into one pass. */
export class FollowPolling {
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private lastAttempt?: number;
  private stopped = true;

  constructor(private check: () => Promise<void>, private canRun = () => true, private now = Date.now) {}

  start() { if (this.stopped) { this.stopped = false; this.wake(); } }
  stop() { this.stopped = true; clearTimeout(this.timer); }
  private schedule(delay: number) {
    clearTimeout(this.timer);
    if (!this.stopped) this.timer = setTimeout(() => this.wake(), delay > 0 ? delay : 1000);
  }
  wake = () => {
    if (this.stopped || this.active) return;
    const elapsed = this.lastAttempt === undefined ? Infinity : this.now() - this.lastAttempt;
    if (elapsed >= 0 && elapsed < FOLLOW_POLL_INTERVAL_MS) { this.schedule(FOLLOW_POLL_INTERVAL_MS - elapsed); return; }
    if (!this.canRun()) { this.schedule(60_000); return; }
    this.lastAttempt = this.now();
    this.active = Promise.resolve().then(() => { if (!this.stopped) return this.check(); }).catch(() => {}).finally(() => {
      this.active = undefined;
      const elapsed = this.now() - this.lastAttempt!;
      this.schedule(elapsed < 0 ? FOLLOW_POLL_INTERVAL_MS : FOLLOW_POLL_INTERVAL_MS - elapsed);
    });
  };
}
