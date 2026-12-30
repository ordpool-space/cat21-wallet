import { expect } from '@playwright/test';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import { test } from '../../fixtures/fixtures';
import { FEE_SATS, cleanCoin, openIncreaseFee, sendUnconfirmed } from './rbf-chain-helpers';
import {
  fundAddressUnconfirmed,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  mintCatViaRawTx,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitEsploraSynced,
  waitForCatAtOutput,
  waitOrdStockIndexed,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * A fee bump needs clean inputs, in the real dialog against a real chain:
 *
 *   1. a pending transaction with a cat among its inputs gets no fee field, and
 *      the dialog says why;
 *   2. a pending transaction whose inputs are clean is bumped, and the
 *      replacement confirms;
 *   3. a pending transaction that spends an unconfirmed coin gets no fee field,
 *      and the dialog says to wait for that coin;
 *   4. a pending transaction that confirms while the dialog is open is not
 *      replaced, and the wallet says that it has confirmed.
 *
 * All are signed here with the account's own key and sent straight to the
 * node, the way a transaction a site built reaches the account's history.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

test.describe('Increase fee needs clean inputs (regtest chain truth)', () => {
  // No pending transaction of the shared test account carries into a later test.
  test.afterEach(async () => {
    mine(1);
    await waitEsploraSynced();
  });

  test('a cat among the inputs: no fee field, and the reason', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await cleanCoin(address, 50_000);
    const catTxid = await mintCatViaRawTx(address, 0.0001);
    await waitEsploraSynced();
    await waitOutputIndexed(catTxid, 0);
    await waitOrdStockIndexed(catTxid, 0);
    expect((await waitForCatAtOutput(catTxid, 0)).cats.length).toBeGreaterThan(0);
    const cat = { txid: catTxid, vout: 0, value: 10_000 };

    await sendUnconfirmed(
      [clean, cat],
      [
        [newRegtestAddress('bech32'), 20_000],
        [address, clean.value + cat.value - 20_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId);
    const blocked = page.getByTestId('increase-fee-inputs-blocked');
    // The content scan refuses, not the shape of the transaction.
    await expect(blocked).toHaveAttribute('data-reason', 'input-carries-assets', {
      timeout: 60_000,
    });
    await expect(blocked).toHaveText(
      'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.'
    );
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toHaveCount(0);
    await expect(page.getByTestId(ActivitySelectors.TransactionSubmitAction)).toBeDisabled();
  });

  test('clean inputs: the fee is raised, and the replacement confirms', async ({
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
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await cleanCoin(address, 60_000);
    const recipient = newRegtestAddress('bech32');
    const originalTxid = await sendUnconfirmed(
      [clean],
      [
        [recipient, 20_000],
        [address, clean.value - 20_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId);
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeVisible();
    await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
    await expect.poll(() => broadcasts.txids.length, { timeout: 60_000 }).toBe(1);
    const [replacementTxid] = broadcasts.txids;
    expect(replacementTxid).not.toBe(originalTxid);

    mine(1);
    await waitEsploraSynced();
    const replacement = await getEsploraTx(replacementTxid);
    expect(replacement.status.confirmed).toBe(true);
    expect(replacement.fee).toBeGreaterThan(FEE_SATS);
    expect(replacement.vout[0]).toMatchObject({ scriptpubkey_address: recipient, value: 20_000 });
  });

  test('the fee shown is the fee paid: two inputs, a fractional rate', async ({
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
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const coins = [await cleanCoin(address, 60_000), await cleanCoin(address, 7_000)];
    // A third coin of the account the replacement has no use for.
    await cleanCoin(address, 90_000);
    await sendUnconfirmed(coins, [
      [newRegtestAddress('bech32'), 20_000],
      [address, 67_000 - 20_000 - FEE_SATS],
    ]);

    await openIncreaseFee(page, extensionId);
    const field = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    const line = page.getByTestId('increase-fee-new-fee');
    await field.fill('0x10');
    await expect(page.getByTestId('increase-fee-error')).toHaveText(
      'Enter the fee rate with a point, for example 2.5.'
    );
    await expect(line).toHaveCount(0);
    // No rate this high leaves the change above its dust floor.
    await field.fill('225');
    await expect(page.getByTestId('increase-fee-error')).toBeVisible();
    await expect(line).toHaveCount(0);

    await field.fill('17.3');
    await expect(line).toContainText(
      /^New fee: [\d\s]+\ssats (\(\$[\d.,]+\) )?\(before: 2\s000\ssats( \(\$[\d.,]+\))?\)$/u
    );
    const shown = Number(
      /New fee: ([\d\s]+)\ssats/u.exec(await line.innerText())?.[1].replace(/\s/gu, '')
    );
    await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
    await expect.poll(() => broadcasts.txids.length, { timeout: 60_000 }).toBe(1);

    mine(1);
    await waitEsploraSynced();
    const replacement = await getEsploraTx(broadcasts.txids[0]);
    expect(replacement.status.confirmed).toBe(true);
    expect(replacement.vin).toHaveLength(2);
    expect(replacement.fee).toBe(shown);
    expect(replacement.fee / (replacement.weight / 4)).toBeGreaterThanOrEqual(17.3);
  });

  test('confirmed while the dialog is open: nothing is sent, and the wallet says so', async ({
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
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const clean = await cleanCoin(address, 60_000);
    const txid = await sendUnconfirmed(
      [clean],
      [
        [newRegtestAddress('bech32'), 20_000],
        [address, clean.value - 20_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId);
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toBeVisible();
    mine(1);
    await waitEsploraSynced();
    expect((await getEsploraTx(txid)).status.confirmed).toBe(true);

    await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
    await expect(
      page.getByText('The fee cannot be raised any more, because this transaction has confirmed.', {
        exact: true,
      })
    ).toBeVisible({ timeout: 60_000 });
    expect(broadcasts.txids).toEqual([]);
  });

  test('an unconfirmed coin among the inputs: no fee field, and to wait for it', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const address = await readReceiveAddress(page, extensionId, 'btc');

    const value = 60_000;
    const parent = fundAddressUnconfirmed(address, value / 1e8);
    const { vout: outputs } = await getEsploraTx(parent);
    const vout = outputs.findIndex(output => output.scriptpubkey_address === address);
    await sendUnconfirmed(
      [{ txid: parent, vout, value }],
      [
        [newRegtestAddress('bech32'), 20_000],
        [address, value - 20_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId);
    const blocked = page.getByTestId('increase-fee-inputs-blocked');
    await expect(blocked).toHaveAttribute('data-reason', 'input-unconfirmed', { timeout: 60_000 });
    await expect(blocked).toHaveText(
      'The fee cannot be raised yet, because this transaction spends a coin that is still unconfirmed. Try again once that coin has confirmed.'
    );
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toHaveCount(0);
  });
});
