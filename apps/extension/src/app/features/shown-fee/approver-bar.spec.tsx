// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';

import { Approver } from '@leather.io/ui';

/** The buttons of a request stand at the lower edge of the window while it has room for lines. */
describe('the bar of a request', () => {
  const told = new Set<(height: number) => void>();
  const opened = window.innerHeight;

  class BarObserver {
    constructor(private readonly tell: (entries: { contentRect: { height: number } }[]) => void) {}
    private readonly tellHeight = (height: number) => this.tell([{ contentRect: { height } }]);
    observe() {
      told.add(this.tellHeight);
    }
    disconnect() {
      told.delete(this.tellHeight);
    }
  }
  function tellHeight(height: number) {
    told.forEach(tell => tell(height));
  }
  function openWindowOf(height: number) {
    window.innerHeight = height;
    window.dispatchEvent(new window.Event('resize'));
  }
  function openRequest(barHeight: number, windowHeight: number) {
    openWindowOf(windowHeight);
    render(
      <Approver requester="https://example.com">
        <p>Line</p>
        <Approver.Actions actions={[<button key="approve">Approve</button>]} />
      </Approver>
    );
    act(() => tellHeight(barHeight));
  }
  function bar() {
    return screen.getByRole('contentinfo');
  }
  function roomForBar() {
    return bar().parentElement?.style.paddingBottom;
  }

  beforeEach(() => vi.stubGlobal('ResizeObserver', BarObserver));
  afterEach(() => {
    window.innerHeight = opened;
    vi.unstubAllGlobals();
  });

  it('is at the lower edge while 160 pixels are left for the lines', () => {
    openRequest(218, 378);
    expect(bar().style.position).toBe('');
    expect(roomForBar()).toBe('234px');
  });

  it('comes after the lines when it leaves them less, and the page keeps no room for it', () => {
    openRequest(219, 378);
    expect(bar().style.position).toBe('static');
    expect(roomForBar()).toBe('16px');
  });

  it('stays there when a sentence leaves it', () => {
    openRequest(219, 378);
    act(() => tellHeight(190));
    expect(bar().style.position).toBe('static');
  });

  it('goes with the size of the window', () => {
    openRequest(219, 378);
    act(() => openWindowOf(379));
    expect(bar().style.position).toBe('');
    expect(roomForBar()).toBe('235px');
    act(() => openWindowOf(300));
    expect(bar().style.position).toBe('static');
  });
});
