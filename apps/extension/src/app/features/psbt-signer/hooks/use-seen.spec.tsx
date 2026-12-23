// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { openWindow, scrollToEnd } from '@tests/unit/scrolled-window';

import { useSeen } from './use-seen';

describe(useSeen.name, () => {
  function seeing(shown: string | null) {
    const hook = renderHook((now: string | null) => useSeen(now), { initialProps: shown });
    act(() => hook.result.current.setEnd(document.createElement('div')));
    return hook;
  }
  beforeEach(() => openWindow({ isInView: false }));
  afterEach(() => vi.unstubAllGlobals());

  it('is seen once the end was in the window', () => {
    const { result } = seeing('one');
    expect(result.current.isSeen).toBe(false);
    act(scrollToEnd);
    expect(result.current.isSeen).toBe(true);
  });

  it('starts unseen again with anything else on screen', () => {
    const { result, rerender } = seeing('one');
    act(scrollToEnd);
    openWindow({ isInView: false });
    rerender('two');
    expect(result.current.isSeen).toBe(false);
    act(scrollToEnd);
    expect(result.current.isSeen).toBe(true);
  });

  it('is not seen while something is read, and has to be seen after it', () => {
    const { result, rerender } = seeing(null);
    act(scrollToEnd);
    expect(result.current.isSeen).toBe(false);
    openWindow({ isInView: false });
    rerender('one');
    expect(result.current.isSeen).toBe(false);
  });
});
