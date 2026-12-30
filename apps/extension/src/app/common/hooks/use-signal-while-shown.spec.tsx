// @vitest-environment jsdom
import { StrictMode } from 'react';

import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSignalWhileShown } from './use-signal-while-shown';

describe('useSignalWhileShown', () => {
  it('is aborted once the screen is gone, also for what asks afterwards', () => {
    const { result, unmount } = renderHook(() => useSignalWhileShown('account 1'));
    const signalNow = result.current;
    const asked = signalNow();
    expect(asked.aborted).toBe(false);
    unmount();
    expect(asked.aborted).toBe(true);
    expect(signalNow().aborted).toBe(true);
  });

  it('is aborted for the earlier account once another one is shown, and fresh for the new one', () => {
    const { result, rerender } = renderHook(({ owner }) => useSignalWhileShown(owner), {
      initialProps: { owner: 'account 1' },
    });
    const ofTheFirst = result.current;
    const asked = ofTheFirst();
    rerender({ owner: 'account 2' });
    expect(asked.aborted).toBe(true);
    expect(ofTheFirst().aborted).toBe(true);
    expect(result.current().aborted).toBe(false);
  });

  it('stays the same through a render of the same account', () => {
    const { result, rerender } = renderHook(() => useSignalWhileShown('account 1'));
    const signalNow = result.current;
    const asked = signalNow();
    rerender();
    expect(result.current).toBe(signalNow);
    expect(signalNow()).toBe(asked);
    expect(asked.aborted).toBe(false);
  });

  it('is not aborted on a mounted screen whose effects ran twice', () => {
    const { result } = renderHook(() => useSignalWhileShown('account 1'), { wrapper: StrictMode });
    expect(result.current().aborted).toBe(false);
  });
});
