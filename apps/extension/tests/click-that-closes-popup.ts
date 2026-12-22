/** The parts of a Playwright `Page` the helper reads. */
interface ClosingPopup {
  isClosed(): boolean;
  waitForEvent(event: 'close'): Promise<unknown>;
}

/** The part of a Playwright `Locator` the helper uses. */
interface ClosingButton {
  click(): Promise<void>;
}

/**
 * Clicks a button whose handler runs `window.close()`, and waits for the popup
 * to be closed.
 *
 * Closing the window IS the rejection: the background answers the site when
 * the window is gone. Chrome can close it before `click()` returns, and
 * `click()` then rejects although it did its work. That rejection counts as
 * done only while the popup really is closed; with the popup still open, every
 * click error is thrown.
 */
export async function clickThatClosesPopup(popup: ClosingPopup, button: ClosingButton) {
  try {
    await button.click();
  } catch (error) {
    if (!popup.isClosed()) throw error;
  }
  if (!popup.isClosed()) await popup.waitForEvent('close');
}
