import { H_METADATA_TASK_INTERVAL, JavDbRateLimitError } from './adult-metadata';
import type { AdultMediaSection } from './adult-catalog';

export const H_METADATA_CONNECTION_ERROR = '补全取源网络连接失败，请检查启用 Clash 连接国际网站。';
export const H_METADATA_BATCH_LIMIT = 500;
const MAX_CONNECTION_FAILURES = 3;

export type AdultMetadataJob = {
  id: string;
  section: AdultMediaSection;
  title: string;
  kind: 'lookup' | 'tags';
  notBefore?: number;
  requiresJavDb?: boolean;
  priority?: boolean;
  run: (signal: AbortSignal) => Promise<'matched' | 'unmatched' | 'skipped'>;
};

type Task = AdultMetadataJob & { attempts: number; readyAt: number };
type Progress = { matched: number; unmatched: number; failed: number };
export type AdultQueueSnapshot = {
  active: Task[];
  waiting: Task[];
  moviesWaitingForLogin: number;
  javDbLoginPaused: boolean;
  javDbRetryAt?: number;
  progress: Record<AdultMediaSection, Progress>;
  error?: string;
};
const progress = (): Progress => ({ matched: 0, unmatched: 0, failed: 0 });

export class AdultMetadataQueue {
  private pending = new Map<string, Task>();
  private running = new Map<string, { task: Task; controller: AbortController; finished: Promise<void> }>();
  private settled = new Map<string, AdultMetadataJob['kind']>();
  private javDbPaused = false;
  private javDbRetryAt = 0;
  private disabled = new Set<AdultMediaSection>();
  private failures = 0;
  private lastSection?: AdultMediaSection;
  private lastTaskFinishedAt = -Infinity;
  private wake?: ReturnType<typeof setTimeout>;
  private error?: string;
  private stopped = false;
  private progress = { movie: progress(), anime: progress() };

  constructor(private report: (value: AdultQueueSnapshot) => void, private onConnectionFailure: () => void,
    private isConnectionError: (error: unknown) => boolean, private retryDelay = 2_500,
    private taskIntervalMs = H_METADATA_TASK_INTERVAL.default * 1000) {}

  setTaskInterval(seconds: number) {
    const interval = seconds * 1000;
    if (this.taskIntervalMs === interval) return;
    this.taskIntervalMs = interval;
    this.fill();
  }

  add(jobs: AdultMetadataJob[], manual = false) {
    if (this.stopped) return;
    for (const job of jobs) {
      const running = this.running.get(job.id);
      if (this.disabled.has(job.section) || this.pending.has(job.id) || (running && !running.controller.signal.aborted) ||
          (!manual && this.settled.has(job.id))) continue;
      this.pending.set(job.id, { ...job, attempts: 0, readyAt: manual ? 0 : job.notBefore ?? 0 });
    }
    this.fill();
  }

  setEnabled(section: AdultMediaSection, enabled: boolean) {
    if (enabled) this.disabled.delete(section);
    else {
      this.disabled.add(section);
      for (const [id, task] of this.pending) if (task.section === section) this.pending.delete(id);
      for (const { task, controller } of this.running.values()) if (task.section === section) controller.abort();
    }
    this.fill();
  }

  async stop(error?: string) {
    this.stopped = true;
    this.error = error;
    this.pending.clear();
    clearTimeout(this.wake);
    for (const { controller } of this.running.values()) controller.abort();
    this.publish();
    await Promise.all([...this.running.values()].map(({ finished }) => finished));
  }

  resume(reset = false) {
    if (reset) {
      this.settled.clear();
      this.progress = { movie: progress(), anime: progress() };
    }
    this.stopped = false;
    this.error = undefined;
    this.failures = 0;
    this.fill();
  }

  resumeIfStopped() {
    if (this.stopped) this.resume();
  }

  pauseJavDb() {
    this.javDbPaused = true;
    for (const { task, controller } of this.running.values()) {
      if (!task.requiresJavDb) continue;
      if (!this.stopped && !this.disabled.has(task.section)) this.pending.set(task.id, task);
      controller.abort();
    }
    this.fill();
  }

  resumeJavDb() {
    this.javDbPaused = false;
    for (const [id, kind] of this.settled) if (kind === 'tags') this.settled.delete(id);
    this.fill();
  }

  drain() {
    return Promise.all([...this.running.values()].filter(run => run.controller.signal.aborted).map(run => run.finished));
  }

  private publish() {
    const pending = [...this.pending.values()];
    this.report({
      moviesWaitingForLogin: this.javDbPaused ? pending.filter(task => task.kind === 'lookup' && task.requiresJavDb).length : 0,
      javDbRetryAt: this.javDbRetryAt > Date.now() && pending.some(task => task.requiresJavDb) ? this.javDbRetryAt : undefined,
      active: [...this.running.values()].filter(run => !run.controller.signal.aborted).map(run => run.task),
      javDbLoginPaused: this.javDbPaused,
      waiting: pending,
      progress: { movie: { ...this.progress.movie }, anime: { ...this.progress.anime } }, error: this.error,
    });
  }

  private fill() {
    clearTimeout(this.wake);
    if (!this.stopped) {
      while (!this.running.size && this.pending.size) {
        const now = Date.now();
        const available = [...this.pending.values()].filter(task =>
          !this.running.has(task.id) && (!this.javDbPaused || !task.requiresJavDb));
        if (!available.length) break;
        const intervalUntil = this.lastTaskFinishedAt + this.taskIntervalMs;
        const readyAt = (task: Task) => Math.max(intervalUntil, task.readyAt, task.requiresJavDb ? this.javDbRetryAt : 0);
        const ready = available.filter(task => readyAt(task) <= now);
        // Alternate categories when both have work.
        const task = ready.find(task => task.priority) ?? ready.find(task => task.section !== this.lastSection) ?? ready[0];
        if (!task) {
          const wait = Math.min(...available.map(readyAt)) - now;
          this.wake = setTimeout(() => this.fill(), Math.min(wait, 2_147_483_647));
          break;
        }
        this.lastSection = task.section;
        this.pending.delete(task.id);
        const controller = new AbortController();
        const finished = Promise.resolve().then(() => this.run(task, controller.signal));
        this.running.set(task.id, { task, controller, finished });
      }
    }
    this.publish();
  }

  private async run(task: Task, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      const result = await task.run(signal);
      signal.throwIfAborted();
      if (result !== 'skipped') {
        this.failures = 0;
        this.progress[task.section][result]++;
      }
      this.settled.set(task.id, task.kind);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof JavDbRateLimitError) {
        this.javDbRetryAt = Math.max(this.javDbRetryAt, error.retryAt, Date.now() + 1000);
        this.pending.set(task.id, { ...task, readyAt: this.javDbRetryAt });
        return;
      }
      if (this.isConnectionError(error)) {
        this.failures++;
        if (task.attempts === 0 && this.failures < MAX_CONNECTION_FAILURES) {
          this.pending.set(task.id, { ...task, attempts: 1, readyAt: Date.now() + this.retryDelay });
          return;
        }
        this.progress[task.section].failed++;
        void this.stop(H_METADATA_CONNECTION_ERROR);
        this.onConnectionFailure();
      } else {
        this.progress[task.section].failed++;
        this.settled.set(task.id, task.kind);
      }
    } finally {
      this.lastTaskFinishedAt = Date.now();
      this.running.delete(task.id);
      this.fill();
    }
  }
}
