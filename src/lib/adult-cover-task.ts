export type CoverTask = { id: number | undefined; progress(): void };

const STALLED_MS = 90_000;
const HEARTBEAT_MS = 3000;

export function waitForCoverWork<T>(work: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function startCoverTask(controller: AbortController) {
  const desktop = window.libreTVDesktop;
  const { signal } = controller;
  let closed = false;
  const timeout = () => {
    if (!closed) controller.abort(new DOMException('匹配长时间没有进展', 'TimeoutError'));
  };
  let timer = setTimeout(timeout, STALLED_MS);
  let nextHeartbeat = Date.now() + HEARTBEAT_MS;
  let id: number | undefined;
  const unsubscribe = desktop?.onCoverTaskTimeout?.(taskId => { if (id === taskId) timeout(); });
  const ready = desktop?.beginCoverTask?.().then(taskId => {
    if (closed || signal.aborted) {
      void desktop.endCoverTask?.(taskId).catch(() => {});
      return;
    }
    id = taskId;
  }).catch(() => {});
  const progress = () => {
    signal.throwIfAborted();
    const now = Date.now();
    if (now < nextHeartbeat) return;
    nextHeartbeat = now + HEARTBEAT_MS;
    clearTimeout(timer);
    timer = setTimeout(timeout, STALLED_MS);
    if (id !== undefined) {
      void desktop?.progressCoverTask?.(id).then(active => { if (!active) timeout(); }).catch(() => {});
    }
  };
  return {
    async scope(): Promise<CoverTask> {
      if (ready) await waitForCoverWork(ready, signal);
      return { id, progress };
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      unsubscribe?.();
      if (id !== undefined) void desktop?.endCoverTask?.(id).catch(() => {});
    },
  };
}
