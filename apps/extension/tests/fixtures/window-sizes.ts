import { type Locator, expect } from '@playwright/test';

import { tokens } from '@leather.io/tokens';

function pixels({ value }: { value: string }) {
  return Number.parseInt(value, 10);
}

/** The window a site's request opens in, and a smaller one. */
const windowSizes = [
  { width: pixels(tokens.sizes.popupWidth), height: pixels(tokens.sizes.popupHeight) },
  { width: 390, height: 640 },
];

/** What a person is asked to check is on the screen in full, without scrolling. */
export async function expectInView(...targets: Locator[]) {
  for (const size of windowSizes) {
    for (const target of targets) {
      await target.page().setViewportSize(size);
      await expect(target).toBeInViewport({ ratio: 1 });
    }
  }
}
