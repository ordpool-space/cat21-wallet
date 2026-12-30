import { expect } from '@playwright/test';
import { dropCopies } from '@tests/mocks/signed-btc-tx';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import { test } from '../../fixtures/fixtures';
import { usdAtFixturePrice } from './cost-line-expect';
import { cleanCoin, openIncreaseFee } from './rbf-chain-helpers';
import {
  approveUntilBroadcast,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitEsploraSynced,
} from './regtest-harness';

/**
 * Raising the fee of a mint the wallet sent itself: once from the copy the
 * wallet kept, and once from the server, after the wallet's copies are gone as
 * at the end of a browser session. Both replacements confirm, pay the same
 * recipient and keep the mint's locktime.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */
test.describe('Increase fee from the bytes of the transaction (regtest chain truth)', () => {
  // No pending transaction of the shared test account carries into a later test.
  test.afterEach(async () => {
    mine(1);
    await waitEsploraSynced();
  });

  for (const source of ['kept', 'server']) {
    test(`a mint the wallet sent, its bytes from: ${source}`, async ({
      context,
      page,
      extensionId,
      onboardingPage,
    }) => {
      const broadcasts = newCapture();
      await installRegtestRoutes(context, broadcasts);
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await onboardingPage.signInWithTestAccount(extensionId);
      await switchToRegtestNetwork(page, extensionId);
      await cleanCoin(await readReceiveAddress(page, extensionId, 'btc'), 100_000);

      const recipient = newRegtestAddress('bech32');
      await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
      await page.getByTestId('cat21-mint-form').waitFor({ state: 'visible' });
      await page.locator('input[name="recipient"]').fill(recipient);
      await page.locator('input[name="feeRate"]').fill('5');
      await page.getByTestId('cat21-mint-form-submit').click();
      const mintTxid = await approveUntilBroadcast(page, broadcasts);
      const mint = await getEsploraTx(mintTxid);

      if (source === 'server') await dropCopies(page);
      await openIncreaseFee(page, extensionId);
      await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByTestId('increase-fee-read-from-server')).toHaveCount(
        source === 'server' ? 1 : 0
      );
      const [first] = await page.getByTestId('increase-fee-output').allInnerTexts();
      const { value } = mint.vout[0];
      expect(first.replace(/\s/gu, '')).toBe(
        `To${value}sats($${usdAtFixturePrice(value).toFixed(2)})${recipient}Mintsacat`
      );

      const before = broadcasts.txids.length;
      await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
      await expect.poll(() => broadcasts.txids.length, { timeout: 60_000 }).toBe(before + 1);

      mine(1);
      await waitEsploraSynced();
      const replacement = await getEsploraTx(broadcasts.txids[before]);
      expect(replacement.status.confirmed).toBe(true);
      expect(replacement.locktime).toBe(21);
      expect(replacement.fee).toBeGreaterThan(mint.fee);
      expect(replacement.vout[0]).toMatchObject({
        scriptpubkey_address: recipient,
        value: mint.vout[0].value,
      });
    });
  }
});
