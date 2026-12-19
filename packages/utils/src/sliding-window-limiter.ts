/* HACK -- Cat21: a request limiter with a sliding window, for the address
   lookups the wallet makes on the network's Esplora API (spec sketch). */

export interface SlidingWindowLimiterOptions {
  /** Most starts in any window of `windowMs`. */
  maxPerWindow: number;
  windowMs: number;
  /** Most requests running at once. */
  concurrency: number;
  now(): number;
}

export interface SlidingWindowLimiter {
  /** Runs `task` once a slot is free; rejects with an AbortError when `signal` aborts first. */
  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export function createSlidingWindowLimiter(
  _options: SlidingWindowLimiterOptions
): SlidingWindowLimiter {
  throw new Error('not implemented: spec commit');
}
