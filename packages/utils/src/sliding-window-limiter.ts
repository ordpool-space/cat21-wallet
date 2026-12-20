/**
 * A request limiter with a sliding window: in ANY span of `windowMs`, at most
 * `maxPerWindow` tasks start, and at most `concurrency` run at once. A fixed
 * window (p-queue's `interval`) allows twice the cap across a window edge, so
 * it cannot keep a client below a per-window rule on the server side.
 *
 * Tasks start in the order they were added.
 */

export interface SlidingWindowLimiterOptions {
  /** Most starts in any window of `windowMs`. */
  maxPerWindow: number;
  windowMs: number;
  /** Most tasks running at once. */
  concurrency: number;
  now(): number;
}

/**
 * Which lane a task waits in: an `active` task starts before every waiting
 * `background` one; within a lane, tasks start in the order they were added.
 * The window and the concurrency cap count both lanes together.
 */
export type LimiterLane = 'active' | 'background';

export interface SlidingWindowLimiter {
  /** Runs `task` once a slot is free; rejects with an AbortError when `signal` aborts first. */
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

interface Waiting {
  start(): void;
  signal?: AbortSignal;
  onAbort?(): void;
}

function abortError(): Error {
  const error = new Error('AbortError');
  error.name = 'AbortError';
  return error;
}

export function createSlidingWindowLimiter(
  options: SlidingWindowLimiterOptions
): SlidingWindowLimiter {
  const { maxPerWindow, windowMs, concurrency, now } = options;
  const starts: number[] = [];
  const queue: Waiting[] = [];
  let running = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function dropExpiredStarts(at: number) {
    while (starts.length > 0 && starts[0] <= at - windowMs) starts.shift();
  }

  function pump() {
    while (queue.length > 0 && running < concurrency) {
      const at = now();
      dropExpiredStarts(at);
      if (starts.length >= maxPerWindow) {
        if (timer === undefined) {
          timer = setTimeout(
            () => {
              timer = undefined;
              pump();
            },
            starts[0] + windowMs - at
          );
        }
        return;
      }
      const next = queue.shift();
      if (!next) return;
      if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort);
      starts.push(at);
      running += 1;
      next.start();
    }
  }

  return {
    run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(abortError());
      return new Promise<T>((resolve, reject) => {
        const waiting: Waiting = {
          signal,
          start() {
            task()
              .then(resolve, reject)
              .finally(() => {
                running -= 1;
                pump();
              });
          },
        };
        if (signal) {
          waiting.onAbort = () => {
            const at = queue.indexOf(waiting);
            if (at === -1) return;
            queue.splice(at, 1);
            reject(abortError());
          };
          signal.addEventListener('abort', waiting.onAbort, { once: true });
        }
        queue.push(waiting);
        pump();
      });
    },
  };
}

/** client budget: at most 50 requests per 10 s, 2 concurrent */
const ADDRESS_LOOKUPS_PER_WINDOW = 50;
const ADDRESS_LOOKUP_WINDOW_MS = 10_000;
const ADDRESS_LOOKUPS_AT_ONCE = 2;

/**
 * The one limiter of every Esplora address lookup (`/address/<a>`,
 * `/address/<a>/txs`, `/address/<a>/utxo`) in this JS context: the popup and
 * the service worker each have their own module instance.
 */
export const esploraAddressLimiter: SlidingWindowLimiter = createSlidingWindowLimiter({
  maxPerWindow: ADDRESS_LOOKUPS_PER_WINDOW,
  windowMs: ADDRESS_LOOKUP_WINDOW_MS,
  concurrency: ADDRESS_LOOKUPS_AT_ONCE,
  now: () => Date.now(),
});
