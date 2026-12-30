import { type Locator, expect } from '@playwright/test';

/**
 * The points of an element that are not on the screen, or that something else covers.
 * `toBeInViewport` sees nothing that lies over an element.
 * Outside a rounded corner the browser meets what lies behind the element, so a point there is
 * pulled in along the line to the middle of the rounding. The corners are taken as all alike.
 */
function pointsNotOnScreen(locator: Locator) {
  return locator.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const inset = 4;
    const steps = [0, 0.25, 0.5, 0.75, 1];
    const radius = Math.min(
      parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0,
      width / 2,
      height / 2
    );
    function onTheElement(left: number, top: number) {
      const middleLeft = Math.min(Math.max(left, radius), width - radius);
      const middleTop = Math.min(Math.max(top, radius), height - radius);
      const distance = Math.hypot(left - middleLeft, top - middleTop);
      if (distance <= radius) return { left, top };
      const share = Math.max(radius - inset, 0) / distance;
      return {
        left: middleLeft + (left - middleLeft) * share,
        top: middleTop + (top - middleTop) * share,
      };
    }
    // The opening tag alone names what was met. Its text can be a word of the Secret Key.
    function nameOf(met: Element | null) {
      const copy = met?.cloneNode(false);
      return copy instanceof Element ? copy.outerHTML : null;
    }
    return steps.flatMap(down =>
      steps.flatMap(across => {
        const { left, top } = onTheElement(
          inset + (width - 2 * inset) * across,
          inset + (height - 2 * inset) * down
        );
        const met = document.elementFromPoint(x + left, y + top);
        return element.contains(met) ? [] : [{ across, down, met: nameOf(met) }];
      })
    );
  });
}

export async function isWholeAndUncovered(locator: Locator) {
  return (await pointsNotOnScreen(locator)).length === 0;
}

/** An element is on the screen as a whole, with nothing over any part of it. */
export async function expectWholeAndUncovered(locator: Locator) {
  await expect.poll(() => pointsNotOnScreen(locator)).toEqual([]);
}
