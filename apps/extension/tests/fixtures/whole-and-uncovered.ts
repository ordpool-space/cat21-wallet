import { type Locator, expect } from '@playwright/test';

/**
 * The points of an element that are not on the screen, or that something else covers.
 * `toBeInViewport` sees nothing that lies over an element.
 */
function pointsNotOnScreen(locator: Locator) {
  return locator.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const inset = 4;
    const steps = [0, 0.25, 0.5, 0.75, 1];
    return steps.flatMap(down =>
      steps.flatMap(across => {
        const met = document.elementFromPoint(
          x + inset + (width - 2 * inset) * across,
          y + inset + (height - 2 * inset) * down
        );
        return element.contains(met) ? [] : [{ across, down, met: met?.outerHTML ?? null }];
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
