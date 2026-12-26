/**
 * A window for the `IntersectionObserver` and the `ResizeObserver`, which jsdom does
 * not have: every watched element is in it, or none is, until `scrollToEnd`.
 */
let isEverythingInView = true;
const looks = new Set<() => void>();
const resizes = new Set<() => void>();

let margin = '';

class WindowObserver {
  constructor(
    private readonly tell: (entries: { isIntersecting: boolean }[]) => void,
    { rootMargin = '' }: IntersectionObserverInit = {}
  ) {
    margin = rootMargin;
  }
  private readonly look = () => this.tell([{ isIntersecting: isEverythingInView }]);
  observe() {
    looks.add(this.look);
    this.look();
  }
  unobserve() {
    looks.delete(this.look);
  }
  disconnect() {
    looks.delete(this.look);
  }
}

class ContentObserver {
  constructor(private readonly tell: () => void) {}
  observe() {
    resizes.add(this.tell);
    this.tell();
  }
  disconnect() {
    resizes.delete(this.tell);
  }
}

export function openWindow({ isInView = true } = {}) {
  isEverythingInView = isInView;
  vi.stubGlobal('IntersectionObserver', WindowObserver);
  vi.stubGlobal('ResizeObserver', ContentObserver);
}

/** How much of the window's edges the last observer leaves out. */
export function leftOut() {
  return margin;
}

/** Whether an element is watched. In an open window it was seen then. */
export function isWatched() {
  return looks.size > 0;
}

export function scrollToEnd() {
  isEverythingInView = true;
  looks.forEach(look => look());
}

/** Scrolls the end out of the window again. */
export function scrollUp() {
  isEverythingInView = false;
  looks.forEach(look => look());
}

/** Sets how far below the start of the content its end stands, in pixels. */
export function setContentHeight(end: HTMLElement, height: number) {
  Object.defineProperty(end, 'offsetTop', { configurable: true, value: height });
  resizes.forEach(tell => tell());
}
