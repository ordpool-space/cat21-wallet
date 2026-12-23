/**
 * A window for the `IntersectionObserver`, which jsdom does not have: every
 * watched element is in it, or none is, until `scrollToEnd`.
 */
let isEverythingInView = true;
const looks = new Set<() => void>();

class WindowObserver {
  constructor(private readonly tell: (entries: { isIntersecting: boolean }[]) => void) {}
  private readonly look = () => this.tell([{ isIntersecting: isEverythingInView }]);
  observe() {
    looks.add(this.look);
    this.look();
  }
  disconnect() {
    looks.delete(this.look);
  }
}

export function openWindow({ isInView = true } = {}) {
  isEverythingInView = isInView;
  vi.stubGlobal('IntersectionObserver', WindowObserver);
}

/** Whether an element is watched. In an open window it was seen then. */
export function isWatched() {
  return looks.size > 0;
}

export function scrollToEnd() {
  isEverythingInView = true;
  looks.forEach(look => look());
}
