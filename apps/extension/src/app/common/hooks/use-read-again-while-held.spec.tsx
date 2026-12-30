// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { readAgainInterval, useReadAgainWhileHeld } from './use-read-again-while-held';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function pass(intervals: number) {
  return act(() => vi.advanceTimersByTimeAsync(intervals * readAgainInterval));
}

function hold(readAgain: () => Promise<unknown>, isHeld = true) {
  return renderHook(props => useReadAgainWhileHeld(props.isHeld, readAgain), {
    initialProps: { isHeld },
  });
}

it('reads every 15 seconds while the window is held, and not once it is not', async () => {
  const readAgain = vi.fn(() => Promise.resolve());
  const { rerender, unmount } = hold(readAgain, false);
  await pass(3);
  expect(readAgain).toHaveBeenCalledTimes(0);

  rerender({ isHeld: true });
  await act(() => vi.advanceTimersByTimeAsync(14_999));
  expect(readAgain).toHaveBeenCalledTimes(0);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(readAgain).toHaveBeenCalledTimes(1);
  await pass(2);
  expect(readAgain).toHaveBeenCalledTimes(3);

  rerender({ isHeld: false });
  await pass(3);
  rerender({ isHeld: true });
  unmount();
  await pass(3);
  expect(readAgain).toHaveBeenCalledTimes(3);
});

it('starts no second read while one runs, also when the window is held anew', async () => {
  const slow = Promise.withResolvers<void>();
  const readAgain = vi.fn(() => slow.promise);
  const { rerender } = hold(readAgain);
  await pass(4);
  rerender({ isHeld: false });
  rerender({ isHeld: true });
  await pass(4);
  expect(readAgain).toHaveBeenCalledTimes(1);

  slow.resolve();
  await pass(1);
  expect(readAgain).toHaveBeenCalledTimes(2);
});

it('reads nothing while the window is hidden', async () => {
  const readAgain = vi.fn(() => Promise.resolve());
  const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  hold(readAgain);
  await pass(3);
  expect(readAgain).toHaveBeenCalledTimes(0);
  hidden.mockReturnValue('visible');
  await pass(1);
  expect(readAgain).toHaveBeenCalledTimes(1);
});
