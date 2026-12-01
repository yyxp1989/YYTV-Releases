import { recommendationRatingKey, type RecommendItem, type RecommendationRating, type RatingResponse } from './recommend-catalog';

type FetchRatings = (items: RecommendItem[], cacheOnly: boolean, signal: AbortSignal) => Promise<RatingResponse>;
export interface RatingProgress { loading: boolean; retrying: boolean }
interface LoadOptions {
  signal: AbortSignal;
  priority?: () => Set<string>;
  progress?: (state: RatingProgress) => void;
}
const DAY = 86400000;
const RETRY_DELAY = 30000;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** One small sequential queue per active list; item cache survives category changes. */
export class AutoRecommendationRatings {
  private cache = new Map<string, RecommendationRating>();
  private listeners = new Set<() => void>();
  private revision = 0;
  constructor(private fetchRatings: FetchRatings) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.revision;
  get(item: RecommendItem) { return this.cache.get(recommendationRatingKey(item)); }
  private publish() { this.revision++; for (const listener of this.listeners) listener(); }
  private accept(items: RecommendItem[], response: RatingResponse) {
    const descriptors = new Map(items.map((x) => [x.id, x]));
    for (const patch of response.items) {
      const descriptor = descriptors.get(patch.id); if (!descriptor) continue;
      const key = recommendationRatingKey(descriptor);
      const previous = this.cache.get(key);
      const state = patch.imdbState || (patch.imdbRating ? 'ready' : response.warnings.length ? 'retry' : 'unavailable');
      const merged = { ...previous, ...patch, imdbState: state,
        retryAt: patch.retryAt ?? Date.now() + (state === 'retry' ? RETRY_DELAY : state === 'unavailable' ? DAY / 2 : DAY),
      };
      if (state === 'unavailable') { merged.imdbRating = undefined; merged.imdbVotes = undefined; }
      this.cache.set(key, merged);
    }
    while (this.cache.size > 2000) this.cache.delete(this.cache.keys().next().value!);
    this.publish();
  }
  async load(rawItems: RecommendItem[], { signal, priority, progress }: LoadOptions): Promise<void> {
    const items = [...new Map(rawItems.map((item) => [recommendationRatingKey(item), item])).values()];
    if (!items.length || signal.aborted) return;
    const attempts = new Map<string, number>();
    const notify = (loading: boolean) => {
      if (!signal.aborted) progress?.({ loading, retrying: items.some((x) => this.get(x)?.imdbState === 'retry') });
    };
    notify(true);
    try {
      // Cache reads return immediately and never trigger metadata requests or downloads.
      const missing = items.filter((x) => !this.get(x));
      for (let i = 0; i < missing.length && !signal.aborted; i += 60) {
        const batch = missing.slice(i, i + 60);
        try {
          const cached = await this.fetchRatings(batch, true, signal);
          if (signal.aborted) return;
          this.accept(batch, cached);
        } catch { if (signal.aborted) return; /* An unavailable cache does not suppress a later lookup. */ }
      }
      while (!signal.aborted) {
        const eligible = items.filter((item) => (attempts.get(recommendationRatingKey(item)) || 0) < 2);
        const due = eligible.filter((item) => (this.get(item)?.retryAt || 0) <= Date.now());
        if (!due.length) {
          const deadlines = eligible.filter((x) => this.get(x)?.imdbState === 'retry').map((x) => this.get(x)!.retryAt!).filter((time) => time > Date.now() && time - Date.now() <= RETRY_DELAY * 2);
          notify(false);
          if (!deadlines.length) break;
          await pause(Math.max(1, Math.min(...deadlines) - Date.now()), signal);
          continue;
        }
        const visible = priority?.() || new Set<string>();
        const batch = [...due.filter((x) => visible.has(recommendationRatingKey(x))), ...due.filter((x) => !visible.has(recommendationRatingKey(x)))].slice(0, 8);
        for (const item of batch) { const key = recommendationRatingKey(item); attempts.set(key, (attempts.get(key) || 0) + 1); }
        notify(true);
        try {
          const result = await this.fetchRatings(batch, false, signal);
          if (signal.aborted) return;
          this.accept(batch, result);
        } catch (error) {
          if (signal.aborted) return;
          this.accept(batch, { items: batch.map((item) => ({ ...this.get(item), id: item.id, imdbState: 'retry', retryAt: Date.now() + RETRY_DELAY })), warnings: [error instanceof Error ? error.message : '评分暂不可用'] });
        }
        // Yield to navigation and let newly visible cards move to the front of the next batch.
        await pause(120, signal);
      }
    } finally { notify(false); }
  }
}
