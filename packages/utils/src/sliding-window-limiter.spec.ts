import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSlidingWindowLimiter } from './sliding-window-limiter';

const WINDOW_MS = 10_000;
const CAP = 50;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function limiter(concurrency: number) {
  return createSlidingWindowLimiter({
    maxPerWindow: CAP,
    windowMs: WINDOW_MS,
    concurrency,
    now: () => Date.now(),
  });
}

/** The largest number of starts inside any span of WINDOW_MS. */
function maxStartsInAnyWindow(starts: number[]): number {
  let max = 0;
  for (const from of starts) {
    max = Math.max(max, starts.filter(t => t >= from && t < from + WINDOW_MS).length);
  }
  return max;
}

describe('createSlidingWindowLimiter', () => {
  it('never starts more than maxPerWindow tasks in any window of windowMs', async () => {
    const run = limiter(2);
    const starts: number[] = [];
    // Each task takes 150 ms, so 2 at once could start far more than 50 per 10 s.
    const tasks = Array.from({ length: 180 }, () =>
      run.run(async () => {
        starts.push(Date.now());
        await new Promise(resolve => setTimeout(resolve, 150));
      })
    );
    await vi.runAllTimersAsync();
    await Promise.all(tasks);
    expect(starts).toHaveLength(180);
    expect(maxStartsInAnyWindow(starts)).toBe(CAP);
  });

  it('caps a burst across a window edge, which a fixed window lets through twice', async () => {
    const run = limiter(100);
    const starts: number[] = [];
    vi.setSystemTime(9_990);
    const tasks = Array.from({ length: 100 }, () =>
      run.run(() => {
        starts.push(Date.now());
        return Promise.resolve();
      })
    );
    await vi.runAllTimersAsync();
    await Promise.all(tasks);
    expect(maxStartsInAnyWindow(starts)).toBe(CAP);
    expect(starts[CAP] - starts[0]).toBeGreaterThanOrEqual(WINDOW_MS);
  });

  it('runs at most `concurrency` tasks at once', async () => {
    const run = limiter(2);
    let running = 0;
    let peak = 0;
    const tasks = Array.from({ length: 10 }, () =>
      run.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise(resolve => setTimeout(resolve, 10));
        running -= 1;
      })
    );
    await vi.runAllTimersAsync();
    await Promise.all(tasks);
    expect(peak).toBe(2);
  });

  it('rejects a waiting task with an AbortError when its signal aborts, and runs the rest', async () => {
    const run = limiter(1);
    const ran: string[] = [];
    const first = run.run(async () => {
      ran.push('first');
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    const controller = new AbortController();
    const second = run.run(() => {
      ran.push('second');
      return Promise.resolve();
    }, controller.signal);
    const third = run.run(() => {
      ran.push('third');
      return Promise.resolve();
    });
    controller.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    await vi.runAllTimersAsync();
    await Promise.all([first, third]);
    expect(ran).toEqual(['first', 'third']);
  });
});

describe('createSlidingWindowLimiter: the active lane', () => {
  it.todo('an active task starts before every waiting background task');
  it.todo('within a lane, tasks start in the order they were added');
  it.todo('the window counts both lanes together');
  it.todo('an aborted active task leaves the lane, the rest run');
});
