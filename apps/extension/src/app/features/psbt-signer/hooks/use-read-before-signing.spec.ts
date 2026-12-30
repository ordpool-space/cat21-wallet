// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { act, renderHook } from '@testing-library/react';

import { useReadBeforeSigning } from './use-read-before-signing';

/** Runs a synchronous step of the hook with its render, and gives its result. */
function step<T>(run: () => T): T {
  const results: T[] = [];
  act(() => {
    results.push(run());
  });
  return results[0];
}

describe('the reads before the signature', () => {
  it('can be ended once, until they are over', () => {
    const { result } = renderHook(() => useReadBeforeSigning());
    expect(result.current.end()).toBe(false);
    const first = step(() => result.current.start());
    expect(result.current.isReading).toBe(true);
    expect(step(() => result.current.end())).toBe(true);
    expect([first.signal.aborted, first.isEnded()]).toEqual([true, true]);
    expect(result.current.end()).toBe(false);

    const second = step(() => result.current.start());
    step(() => first.over());
    expect(step(() => result.current.end())).toBe(true);
    expect(second.isEnded()).toBe(true);

    const third = step(() => result.current.start());
    step(() => third.over());
    expect(result.current.isReading).toBe(false);
    expect(result.current.end()).toBe(false);
    expect([third.signal.aborted, third.isEnded()]).toEqual([false, false]);
  });

  it('end at the limit, which is no cancelling', () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const { result } = renderHook(() => useReadBeforeSigning());
    const { signal, isEnded } = step(() => result.current.start());
    expect(timeout.mock.calls).toEqual([[15_000]]);
    limit.abort();
    expect([signal.aborted, isEnded()]).toEqual([true, false]);
    timeout.mockRestore();
  });
});
