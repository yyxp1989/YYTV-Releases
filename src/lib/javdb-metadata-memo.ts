type Flight<T> = { controller: AbortController; promise: Promise<T>; readers: number };

export class JavDbMetadataMemo<T> {
  private readonly cached = new Map<string, { value: T; expiresAt: number }>();
  private readonly flights = new Map<string, Flight<T>>();

  constructor(private readonly limit: number) {}

  get(key: string) {
    const entry = this.cached.get(key);
    if (!entry) return;
    this.cached.delete(key);
    if (entry.expiresAt <= Date.now()) return;
    this.cached.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttl: number) {
    this.cached.delete(key);
    this.cached.set(key, { value, expiresAt: Date.now() + ttl });
    if (this.cached.size > this.limit) this.cached.delete(this.cached.keys().next().value!);
  }

  async read(key: string, signal: AbortSignal, load: (signal: AbortSignal) => Promise<T>, ttl: (value: T) => number) {
    signal.throwIfAborted();
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    let flight = this.flights.get(key);
    if (!flight || flight.controller.signal.aborted) {
      const controller = new AbortController();
      const current: Flight<T> = { controller, readers: 0, promise: Promise.resolve().then(() => load(controller.signal)).then(value => {
        controller.signal.throwIfAborted();
        const age = ttl(value);
        if (age > 0) this.set(key, value, age);
        return value;
      }).finally(() => {
        if (this.flights.get(key) === current) this.flights.delete(key);
      }) };
      this.flights.set(key, current);
      flight = current;
    }
    flight.readers++;
    const { promise, reject } = Promise.withResolvers<never>();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await Promise.race([flight.promise, promise]);
    } finally {
      signal.removeEventListener('abort', abort);
      if (--flight.readers === 0 && this.flights.get(key) === flight) flight.controller.abort();
    }
  }
}
