import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import type { OnboardingPage } from '@tests/page-object-models/onboarding.page';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { Network, createInscribeTransactions } from 'ordpool-sdk/core';

import { test } from '../../fixtures/fixtures';
import {
  FEE_SATS,
  cleanCoin,
  openIncreaseFee,
  paymentKey,
  sendUnconfirmed,
} from './rbf-chain-helpers';
import {
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  postRawTx,
  readReceiveAddress,
  spendUnconfirmedOutput,
  switchToRegtestNetwork,
  waitElectrsSynced,
} from './regtest-harness';

/**
 * A transaction signed to spend a pending one names its txid, and a fee bump
 * changes that txid. The increase-fee dialog therefore keeps the fee of an
 * inscription's commit, whether its reveal is in the mempool or not sent yet,
 * and of a transaction whose change the account has spent again, or whose
 * recipient mints a cat from it. The later transaction still confirms.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

interface Fixtures {
  context: BrowserContext;
  page: Page;
  extensionId: string;
  onboardingPage: OnboardingPage;
}

/** Signs in, broadcasts a commit paid by the account and returns its signed reveal. */
async function pendingCommit({ context, page, extensionId, onboardingPage }: Fixtures) {
  await installRegtestRoutes(context, newCapture());
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await switchToRegtestNetwork(page, extensionId);
  const address = await readReceiveAddress(page, extensionId, 'btc');
  const { txid, vout, value } = await cleanCoin(address, 60_000);
  const key = await paymentKey();
  const inscribe = createInscribeTransactions({
    paymentOutput: { txid, vout, value, status: { confirmed: true } },
    paymentPublicKey: pubECDSA(key),
    paymentAddress: address,
    recipientAddress: newRegtestAddress('bech32m'),
    body: new TextEncoder().encode('later'),
    contentType: 'text/plain',
    feeRatePerVbyte: 5,
    network: Network.Regtest,
  });
  const commit = btc.Transaction.fromPSBT(inscribe.commitPsbt);
  commit.sign(key);
  commit.finalize();
  expect(await postRawTx(commit.hex)).toEqual({ status: 200, body: inscribe.commitTxid });
  // The change comes back last, so only the later transaction speaks against a bump.
  const { vout: outputs } = await getEsploraTx(inscribe.commitTxid);
  expect(outputs.map(output => output.scriptpubkey_address)).toEqual([
    inscribe.commitAddress,
    address,
  ]);
  return inscribe;
}

async function expectNoBump(page: Page) {
  await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toHaveCount(0);
  await expect(page.getByTestId(ActivitySelectors.TransactionSubmitAction)).toBeDisabled();
}

async function expectConfirmed(txid: string) {
  mine(1);
  await waitElectrsSynced();
  expect((await getEsploraTx(txid)).status.confirmed).toBe(true);
}

test.describe('Increase fee keeps a transaction a later one depends on (regtest chain truth)', () => {
  // No pending transaction of the shared test account carries into a later test.
  test.afterEach(async () => {
    mine(1);
    await waitElectrsSynced();
  });

  test('the later transaction is in the mempool: no fee field, and it confirms', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { revealHex, revealTxid } = await pendingCommit({
      context,
      page,
      extensionId,
      onboardingPage,
    });
    expect(await postRawTx(revealHex)).toEqual({ status: 200, body: revealTxid });

    await openIncreaseFee(page, extensionId);
    await expect(page.getByTestId('increase-fee-descendants-blocked')).toContainText(
      `${revealTxid.slice(0, 8)}…${revealTxid.slice(-8)}`,
      { timeout: 60_000 }
    );
    await expectNoBump(page);
    await expectConfirmed(revealTxid);
  });

  test('the later transaction is not sent yet: no fee field, and it still goes through', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { revealHex, revealTxid } = await pendingCommit({
      context,
      page,
      extensionId,
      onboardingPage,
    });

    await openIncreaseFee(page, extensionId);
    const blocked = page.getByTestId('increase-fee-inputs-blocked');
    await expect(blocked).toHaveAttribute('data-reason', 'foreign-script-output', {
      timeout: 60_000,
    });
    await expect(blocked).toHaveText(
      'The fee of this transaction cannot be raised, because a later transaction may depend on it.'
    );
    await expectNoBump(page);
    expect(await postRawTx(revealHex)).toEqual({ status: 200, body: revealTxid });
    await expectConfirmed(revealTxid);
  });

  test("the account's own later transaction: no fee field on the earlier one", async ({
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
    const earlierChange = 60_000 - 20_000 - FEE_SATS;
    const earlier = await sendUnconfirmed(
      [await cleanCoin(address, 60_000)],
      [
        [newRegtestAddress('bech32'), 20_000],
        [address, earlierChange],
      ]
    );
    const later = await sendUnconfirmed(
      [{ txid: earlier, vout: 1, value: earlierChange }],
      [
        [newRegtestAddress('bech32'), 10_000],
        [address, earlierChange - 10_000 - FEE_SATS],
      ]
    );

    await openIncreaseFee(page, extensionId, earlier);
    const blocked = page.getByTestId('increase-fee-inputs-blocked');
    await expect(blocked).toHaveAttribute('data-reason', 'spenders-blocked', { timeout: 60_000 });
    await expect(blocked).toHaveText(
      `The fee of this transaction cannot be raised, because your later transaction ${later.slice(0, 8)}…${later.slice(-8)} spends from it.`
    );
    await expectNoBump(page);
    await expectConfirmed(later);
  });

  test('a cat mint of the recipient: no fee field, and the mint confirms', async ({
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
    const parent = await sendUnconfirmed(
      [await cleanCoin(address, 60_000)],
      [
        [newRegtestAddress('bech32'), 20_000],
        [address, 60_000 - 20_000 - FEE_SATS],
      ]
    );
    const mint = spendUnconfirmedOutput(parent, 0, 10, 21);

    await openIncreaseFee(page, extensionId);
    const blocked = page.getByTestId('increase-fee-inputs-blocked');
    await expect(blocked).toHaveAttribute('data-reason', 'spenders-blocked', { timeout: 60_000 });
    await expect(blocked).toHaveText(
      'The fee of this transaction cannot be raised, because a cat that is being minted depends on it.'
    );
    await expectNoBump(page);
    await expectConfirmed(mint);
  });
});
