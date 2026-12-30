// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import {
  leftOut,
  openWindow,
  scrollToEnd,
  scrollUp,
  setContentHeight,
} from '@tests/unit/scrolled-window';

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

  it('is to scroll to only once the window has told that the end is out of it', () => {
    const { result } = renderHook(() => useSeen('one'));
    expect(result.current).toMatchObject({ isSeen: false, isToScroll: false });
    act(() => result.current.setEnd(document.createElement('div')));
    expect(result.current).toMatchObject({ isSeen: false, isToScroll: true });
    act(scrollToEnd);
    expect(result.current).toMatchObject({ isSeen: true, isToScroll: false });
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

  it('is not seen with other content while the window has not answered yet', () => {
    const told: [string, boolean][] = [];
    const { result, rerender } = renderHook(
      (now: string) => {
        const seen = useSeen(now);
        told.push([now, seen.isSeen]);
        return seen;
      },
      { initialProps: 'one' }
    );
    act(() => result.current.setEnd(document.createElement('div')));
    act(scrollToEnd);
    act(scrollUp);
    expect(told).toContainEqual(['one', true]);
    rerender('two');
    expect(told).toContainEqual(['two', false]);
    expect(told).not.toContainEqual(['two', true]);
  });

  it('starts unseen again with other content of the same height', () => {
    const { result, rerender } = seeing('one address');
    const [content, end] = [document.createElement('div'), document.createElement('div')];
    setContentHeight(end, 300);
    act(() => {
      result.current.setContent(content);
      result.current.setEnd(end);
    });
    act(scrollToEnd);
    act(scrollUp);
    expect(result.current.isSeen).toBe(true);
    rerender('two address');
    expect(result.current).toMatchObject({ isSeen: false, isToScroll: true });
    act(scrollToEnd);
    expect(result.current.isSeen).toBe(true);
  });

  it('is not seen while something is read, and has to be seen after it', () => {
    const { result, rerender } = seeing(null);
    expect(result.current.isToScroll).toBe(false);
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
    ['a pixel higher', 301],
    ['fewer', 280],
  ])('leave it seen with the end out of view: %s', (_label, height) => {
    const { result, end } = seenAt(300);
    openWindow({ isInView: false });
    act(() => setContentHeight(end, height));
    expect(result.current.isSeen).toBe(true);
  });

  it('are not what the page moves or scales while it opens', () => {
    const { result, end } = seenAt(300);
    openWindow({ isInView: false });
    vi.spyOn(end, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 340, 1, 1));
    act(() => setContentHeight(end, 300));
    expect(result.current.isSeen).toBe(true);
  });

  it('count also inside another positioned part', () => {
    const { result, end } = seenAt(300);
    const part = document.createElement('div');
    vi.spyOn(end, 'offsetParent', 'get').mockReturnValue(part);
    vi.spyOn(part, 'offsetTop', 'get').mockReturnValue(20);
    openWindow({ isInView: false });
    act(() => setContentHeight(end, 300));
    expect(result.current.isSeen).toBe(false);
  });

  it('do not count where nobody watches the content', () => {
    const { result, end } = seenAt(300, { isWatched: false });
    openWindow({ isInView: false });
    act(() => setContentHeight(end, 320));
    expect(result.current.isSeen).toBe(true);
  });
});

describe('a footer over the lower edge of the window', () => {
  function withFooter() {
    const hook = renderHook((now: string) => useSeen(now), { initialProps: 'one' });
    const footer = document.createElement('footer');
    const [end, inFooter] = [document.createElement('div'), document.createElement('div')];
    footer.append(inFooter);
    const edge = vi.spyOn(footer, 'getBoundingClientRect');
    function setFooterHeight(height: number) {
      edge.mockReturnValue(new DOMRect(0, window.innerHeight - height, 390, height));
    }
    setFooterHeight(128.4);
    setContentHeight(end, 300);
    act(() => {
      hook.result.current.setEnd(end);
      hook.result.current.setContent(document.createElement('div'));
      hook.result.current.setBar(inFooter);
    });
    return { ...hook, end, footer, setFooterHeight };
  }
  beforeEach(() => openWindow({ isInView: false }));
  afterEach(() => vi.unstubAllGlobals());

  it('hides what is behind it, also once it is higher', () => {
    const { end, setFooterHeight } = withFooter();
    expect(leftOut()).toBe('0px 0px -129px 0px');
    setFooterHeight(160);
    act(() => setContentHeight(end, 300));
    expect(leftOut()).toBe('0px 0px -160px 0px');
  });

  it('hides what is behind it once other content brings its sentence back', () => {
    const { rerender, end, setFooterHeight } = withFooter();
    act(scrollToEnd);
    act(scrollUp);
    rerender('two');
    expect(leftOut()).toBe('0px 0px -129px 0px');
    setFooterHeight(160);
    act(() => setContentHeight(end, 300));
    expect(leftOut()).toBe('0px 0px -160px 0px');
  });

  it('hides nothing while it stands after the lines', async () => {
    const { footer } = withFooter();
    footer.style.position = 'static';
    await vi.waitFor(() => expect(leftOut()).toBe('0px 0px -0px 0px'));
    footer.style.position = '';
    await vi.waitFor(() => expect(leftOut()).toBe('0px 0px -129px 0px'));
  });

  it('makes nothing unseen by its own height, with its sentence and without', () => {
    const { result, end, setFooterHeight } = withFooter();
    setFooterHeight(160);
    act(scrollToEnd);
    expect(result.current.isSeen).toBe(true);
    act(scrollUp);
    for (const height of [128, 160, 192]) {
      setFooterHeight(height);
      act(() => setContentHeight(end, 300));
      expect(result.current).toMatchObject({ isSeen: true, isToScroll: false });
    }
  });

  it('hides no line that comes while its sentence goes', () => {
    const { result, end, setFooterHeight } = withFooter();
    setFooterHeight(160);
    act(scrollToEnd);
    act(scrollUp);
    setFooterHeight(128);
    // The new line is lower than the sentence that went.
    act(() => setContentHeight(end, 320));
    expect(result.current).toMatchObject({ isSeen: false, isToScroll: true });
  });
});
