import type { Locator } from '@playwright/test';

/** Whether every line of the text of `element` is inside it. */
export function isTextInside(element: Locator) {
  return element.evaluate(box => {
    const text = document.createRange();
    text.selectNodeContents(box);
    const { left, right, top, bottom } = box.getBoundingClientRect();
    return [...text.getClientRects()].every(
      line =>
        line.left >= left - 1 &&
        line.right <= right + 1 &&
        line.top >= top - 1 &&
        line.bottom <= bottom + 1
    );
  });
}
