// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { openWindow, scrollToEnd, setContentHeight } from '@tests/unit/scrolled-window';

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

describe('lines that come after the end was seen', () => {
  function seenAt(height: number, { isWatched = true } = {}) {
    const hook = renderHook((now: string | null) => useSeen(now), { initialProps: 'one' });
    const end = document.createElement('div');
    setContentHeight(end, height);
    act(() => {
      hook.result.current.setEnd(end);
      if (isWatched) hook.result.current.setContent(document.createElement('div'));
    });
    act(scrollToEnd);
    expect(hook.result.current.isSeen).toBe(true);
    return { ...hook, end };
  }
  beforeEach(() => openWindow({ isInView: false }));
  afterEach(() => vi.unstubAllGlobals());

  it('make it unseen when they move the end out of view', () => {
    const { result, end } = seenAt(300);
    openWindow({ isInView: false });
    act(() => setContentHeight(end, 320));
    expect(result.current.isSeen).toBe(false);
    act(scrollToEnd);
    expect(result.current.isSeen).toBe(true);
    // The new lines are seen now, so the same height again says nothing.
    openWindow({ isInView: false });
    act(() => setContentHeight(end, 320));
    expect(result.current.isSeen).toBe(true);
  });

  it('leave it seen while the end is in view, and count as seen then', () => {
    const { result, end } = seenAt(300);
    act(() => setContentHeight(end, 320));
    expect(result.current.isSeen).toBe(true);
    openWindow({ isInView: false });
    act(() => setContentHeight(end, 320));
    expect(result.current.isSeen).toBe(true);
  });

  it.each([
    ['of the same height', 300],
    ['a fraction of a pixel higher', 300.4],
    ['fewer', 280],
  ])('leave it seen with the end out of view: %s', (_label, height) => {
    const { result, end } = seenAt(300);
    openWindow({ isInView: false });
    act(() => setContentHeight(end, height));
    expect(result.current.isSeen).toBe(true);
  });

  it('do not count where nobody watches the content', () => {
    const { result, end } = seenAt(300, { isWatched: false });
    openWindow({ isInView: false });
    act(() => setContentHeight(end, 320));
    expect(result.current.isSeen).toBe(true);
  });
});
