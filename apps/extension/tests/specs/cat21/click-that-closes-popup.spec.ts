import { expect, test } from '@playwright/test';
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';

const closedDuringClick = new Error(
  'locator.click: Target page, context or browser has been closed'
);

/** A popup that is open until `close()`; `waitForEvent` settles as Playwright's does. */
function fakePopup() {
  let closed = false;
  const waiters: (() => void)[] = [];
  return {
    isClosed: () => closed,
    waitForEvent: () => new Promise<void>(resolve => waiters.push(resolve)),
    close() {
      closed = true;
      waiters.forEach(resolve => resolve());
    },
    waiting: () => waiters.length,
  };
}

test.describe('clickThatClosesPopup', () => {
  test('a click that loses the race against the closing window counts as done', async () => {
    const popup = fakePopup();
    await clickThatClosesPopup(popup, {
      click() {
        popup.close();
        return Promise.reject(closedDuringClick);
      },
    });
    expect(popup.isClosed()).toBe(true);
  });

  test('a click error with the popup still open is thrown', async () => {
    const popup = fakePopup();
    const notFound = new Error('locator.click: Timeout 30000ms exceeded');
    await expect(
      clickThatClosesPopup(popup, { click: () => Promise.reject(notFound) })
    ).rejects.toBe(notFound);
  });

  test('the open popup decides, not the error text', async () => {
    await expect(
      clickThatClosesPopup(fakePopup(), { click: () => Promise.reject(closedDuringClick) })
    ).rejects.toBe(closedDuringClick);
  });

  test('a click that returns first is done only once the popup has closed', async () => {
    const popup = fakePopup();
    let done = false;
    const clicking = clickThatClosesPopup(popup, { click: () => Promise.resolve() }).then(() => {
      done = true;
    });
    await expect.poll(() => popup.waiting()).toBe(1);
    expect(done).toBe(false);
    popup.close();
    await clicking;
    expect(done).toBe(true);
  });
});
