import { type Locator, type Page, expect } from '@playwright/test';
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { openTestSite } from '@tests/fixtures/test-site';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';

import { test } from '../../fixtures/fixtures';

/**
 * A button that approves something takes no press in its first second on the
 * screen, nor in the first second after the window comes to the front. Real
 * mouse events on the running extension; the page's clock stands still
 * meanwhile, so the second is the same on any machine.
 */
const RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';

/** Stops the page's clock where it is. */
async function stopClock(page: Page) {
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1_000)));
}

/** A double click where the button is, whether it is on or not. */
async function doubleClickAt(button: Locator) {
  const box = await button.boundingBox();
  if (!box) throw new Error('the button is not on the screen');
  await button.page().mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
}

/** The button is on, the window comes to the front, and the clock stands. */
async function comeToFrontWith(button: Locator) {
  const page = button.page();
  await expect(button).toBeEnabled({ timeout: 40_000 });
  await stopClock(page);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(button).toBeDisabled();
}

test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
  await context.clock.install();
  await mockPlainSendAccount(context, [paymentCoin('aa', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
});

test('a connect request is not approved by a double click before its second has passed', async ({
  context,
  page,
}) => {
  await waitForOpenRequests(page, []);
  await openTestSite(page);
  let isAnswered = false;
  // The window opens with its clock standing, so it is drawn in its first moment.
  await stopClock(page);
  const popupOpens = context.waitForEvent('page');
  const answer = page
    .evaluate<unknown>(`window.Cat21Provider.request('getAddresses')`)
    .finally(() => {
      isAnswered = true;
    });
  const popup = await popupOpens;
  const button = popup.getByTestId('get-addresses-approve-button');

  await expect
    .poll(
      async () => {
        if (await button.isVisible()) return true;
        await popup.clock.runFor(50);
        return button.isVisible();
      },
      { timeout: 30_000, intervals: [50] }
    )
    .toBe(true);
  await expect(button).toBeDisabled();
  await doubleClickAt(button);
  // Its second began up to 50 ms ago.
  await popup.clock.runFor(949);
  await expect(button).toBeDisabled();
  await doubleClickAt(button);
  expect(isAnswered).toBe(false);

  await popup.clock.runFor(51);
  await expect(button).toBeEnabled();
  await popup.clock.resume();
  await waitForOpenRequests(popup, []);
  await clickThatClosesPopup(popup, button);
  expect(await answer).toMatchObject({ result: { addresses: [{ symbol: 'BTC' }, {}] } });
});

test('a cat21 action is not approved by a double click before its second has passed', async ({
  page,
  extensionId,
}) => {
  // Over the limit per action, so that an approval shows at once as its refusal.
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
  await page.getByTestId('cat21-agent-policy-form').waitFor();
  await page.locator('[name="maxSpendPerActionSats"]').fill('200');
  await page.getByTestId('cat21-agent-policy-save').click();
  // Saving goes back a page once it is stored, away from what was opened meanwhile.
  await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  await page.getByTestId('cat21-mint-form').waitFor();
  await page.locator('[name="recipient"]').fill(RECIPIENT);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-mint-form-submit').click();
  const button = page.getByTestId('cat21-confirmation-approve');
  const refusal = page.getByTestId('cat21-confirmation-error');

  await comeToFrontWith(button);
  await doubleClickAt(button);
  await page.clock.runFor(999);
  await expect(button).toBeDisabled();
  await doubleClickAt(button);
  await expect(refusal).toHaveCount(0);

  await page.clock.runFor(1);
  await expect(button).toBeEnabled();
  await page.clock.resume();
  await button.click();
  await expect(refusal).toContainText('per-action spending limit', { timeout: 20_000 });
});
