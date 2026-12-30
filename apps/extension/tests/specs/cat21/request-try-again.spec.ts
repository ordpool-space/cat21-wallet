import { expect } from '@playwright/test';
import {
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { test } from '../../fixtures/fixtures';

/**
 * A request window reads the balance, all coins and the payment coins. When all
 * three fail together, one press on "Try again" reads them all, with one scan of
 * the account's addresses.
 */
test.setTimeout(90_000);

test('one press on "Try again" reads all that failed', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 60_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);

  let isDown = true;
  const asked: string[] = [];
  await context.route('**/api/address/*/txs', route => {
    if (isDown) return route.abort('namenotresolved');
    asked.push(new URL(route.request().url()).pathname);
    return route.fallback();
  });
  // Its helper presses "Try again" once and never a second time.
  const { popup, approve, close } = await openSendRequest(context, page, 20_000);
  await popup.waitForFunction(
    testId => document.querySelector(`[data-testid="${testId}"]`) !== null,
    SendCryptoAssetSelectors.BtcBalanceUnknown
  );
  isDown = false;

  await expect(approve).toBeVisible({ timeout: 40_000 });
  expect(asked.length).toBeGreaterThan(0);
  expect(asked).toEqual([...new Set(asked)]);
  expect(await close()).toMatchObject({ error: { code: 4001 } });
});
