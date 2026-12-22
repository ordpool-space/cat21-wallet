import { expect } from '@playwright/test';
import { inscribedAt0CoinAnswers } from 'ordpool-sdk/testing';

import { test } from '../../fixtures/fixtures';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '../../mocks/constants';
import { mockEsploraAddressCoins } from '../../mocks/mock-utxos';

/**
 * The refusal behind the click, in the running extension. The dialog checks
 * coins and limits before the click and holds the button when one says no; a
 * state that turns bad after the button was free is caught by the click's own
 * check. Here the only coin is gone between look and click: the click is
 * refused, and nothing is signed, booked or sent.
 *
 * The coin set and both indexes' answers are routed. The indexes' answers are
 * the SDK's recorded ones with nothing on the coin.
 */

const COIN = { txid: 'a1'.repeat(32), vout: 0, value: 100_000 };
// A run of sats in the middle of a block, far from any rare one.
const PLAIN_SAT = 1_500_000_012_345_678;

const RECORDED = inscribedAt0CoinAnswers();
const ON_THE_COIN = {
  value: COIN.value,
  outpoint: `${COIN.txid}:${COIN.vout}`,
  address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  inscriptions: [],
  sat_ranges: [[PLAIN_SAT, PLAIN_SAT + COIN.value]],
};

test('a coin that is gone at the click is refused, and nothing is booked or sent', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  // A cold address scan of the test account waits for the client's own limiter.
  test.setTimeout(120_000);
  await mockEsploraAddressCoins(context, [
    { ...COIN, height: 900_000, address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS },
  ]);
  await context.route('https://ord.ordpool.space/output/**', route =>
    route.fulfill({ json: { ...RECORDED.ord, ...ON_THE_COIN } })
  );
  await context.route('https://ord.cat21.space/output/**', route =>
    route.fulfill({ json: { ...RECORDED.cat21Ord, ...ON_THE_COIN, cats: [] } })
  );
  const posted: string[] = [];
  context.on('request', request => {
    if (request.method() === 'POST' && /\/tx$/u.test(new URL(request.url()).pathname)) {
      posted.push(request.url());
    }
  });

  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const requestId = 'e2e-coin-gone';
  await page.evaluate(
    async ({ id, recipient }) => {
      await chrome.storage.session.set({
        [`cat21-request-${id}`]: {
          intent: { recipient, feeRate: 5, mode: 'manual' },
          transport: 'popup',
        },
      });
    },
    { id: requestId, recipient: TEST_ACCOUNT_2_TAPROOT_ADDRESS }
  );
  await page.goto(
    `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
  );

  // The look: the coin covers, the button is free.
  const approve = page.getByTestId('cat21-confirmation-approve');
  await expect(approve).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByTestId('cat21-cost-line')).toBeVisible();

  // The coin is spent elsewhere, and the person clicks.
  await mockEsploraAddressCoins(context, []);
  await approve.click();

  await expect(page.getByTestId('cat21-confirmation-error')).toHaveText(
    'Add funds to your wallet, then try again.',
    { timeout: 60_000 }
  );
  await expect(page.getByTestId('cat21-funding-notice-insufficient')).toBeVisible({
    timeout: 60_000,
  });
  await expect(approve).toBeDisabled();
  expect(posted).toEqual([]);
  const ledger = await page.evaluate(() => chrome.storage.local.get('cat21:spend-ledger'));
  expect(JSON.stringify(ledger)).not.toMatch(/"sats":[1-9]/u);
});
