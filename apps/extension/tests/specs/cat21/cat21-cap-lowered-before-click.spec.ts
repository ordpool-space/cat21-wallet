import { expect } from '@playwright/test';
import { inscribedAt0CoinAnswers } from 'ordpool-sdk/testing';

import { test } from '../../fixtures/fixtures';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '../../mocks/constants';
import { mockEsploraAddressCoins } from '../../mocks/mock-utxos';

/**
 * A cap lowered in another window after the button was free, and a real click
 * before the dialog heard of it. The service worker reads the stored limits
 * when it books, before anything is signed: the click is refused, nothing is
 * sent and nothing is booked.
 */

const COIN_TXID = 'a1'.repeat(32);
const COIN_SATS = 100_000;
const SPEND_LEDGER_KEY = 'cat21:spend-ledger';

test('a click over a cap that was lowered meanwhile sends and books nothing', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  test.setTimeout(120_000);
  // One coin with nothing on it pays the mint.
  await mockEsploraAddressCoins(context, [
    {
      txid: COIN_TXID,
      vout: 0,
      value: COIN_SATS,
      height: 900_000,
      address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
    },
  ]);
  const shape = inscribedAt0CoinAnswers();
  for (const [host, answer] of [
    ['https://ord.ordpool.space', shape.ord],
    ['https://ord.cat21.space', { ...shape.cat21Ord, cats: [] }],
  ] as const) {
    await context.route(`${host}/output/**`, route =>
      route.fulfill({
        json: {
          ...answer,
          value: COIN_SATS,
          address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
          outpoint: `${COIN_TXID}:0`,
          inscriptions: [],
          sat_ranges: [[1_500_000_012_345_678, 1_500_000_012_345_678 + COIN_SATS]],
        },
      })
    );
  }
  const sent: string[] = [];
  await context.route(/\/api\/tx$/u, route => {
    sent.push(route.request().postData() ?? '');
    return route.fulfill({ body: 'f'.repeat(64) });
  });

  // The dialog hears nothing of a change of the storage, as in the moment
  // before the browser tells it.
  await page.addInitScript(() => {
    chrome.storage.onChanged.addListener = () => undefined;
  });
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
  await page.getByTestId('cat21-agent-policy-form').waitFor();
  await page.locator('[name="maxSpendPerActionSats"]').fill('20000');
  await page.locator('[name="dailyCapSats"]').fill('50000');
  await page.getByTestId('cat21-agent-policy-save').click();
  await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });

  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  await page.getByTestId('cat21-mint-form').waitFor();
  await page.locator('[name="recipient"]').fill(TEST_ACCOUNT_2_TAPROOT_ADDRESS);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-mint-form-submit').click();
  const approve = page.getByTestId('cat21-confirmation-approve');
  await expect(approve).toBeEnabled({ timeout: 60_000 });

  const worker = context.serviceWorkers()[0];
  const lowered = await worker.evaluate(async () => {
    const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
    const policies: { maxSpendPerActionSats: number }[] = Object.values(root.agentPolicy.policies);
    for (const policy of policies) policy.maxSpendPerActionSats = 200;
    await chrome.storage.local.set({ 'persist:root': root });
    return policies.length;
  });
  expect(lowered).toBe(1);
  const booked = await worker.evaluate(key => chrome.storage.local.get(key), SPEND_LEDGER_KEY);
  await expect(approve).toBeEnabled();

  await approve.click();
  await expect(page.getByTestId('cat21-confirmation-error')).toHaveText(
    'This is more than your spending limits allow, so nothing was signed.',
    { timeout: 60_000 }
  );
  expect(sent).toEqual([]);
  expect(await worker.evaluate(key => chrome.storage.local.get(key), SPEND_LEDGER_KEY)).toEqual(
    booked
  );
});
