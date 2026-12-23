import { expect } from '@playwright/test';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS,
} from '@tests/mocks/constants';
import {
  mockPendingBitcoinTransactions,
  mockPendingInboundBtcTx,
  mockPendingMixedInputBtcTx,
  mockPendingNativeSegwitBtcTx,
} from '@tests/mocks/mock-btc-txs';
// HACK -- Cat21: a fee is raised only for coins that carry nothing.
import { keepPosted, mockCoinContents, readOnlyPosted } from '@tests/mocks/mock-plain-send-account';
import { mockMixedUtxoRequests } from '@tests/mocks/mock-utxos';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import type { BitcoinTx } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';

// HACK -- Cat21: the list's own reads wait behind the sign-in scan of the account's
// addresses, in the request limiter of packages/query (bitcoin-rate-limiter.ts).
const listLoaded = { timeout: 25_000 };

test.setTimeout(90_000);

/** HACK -- Cat21: the coins a transaction spends, with nothing on them. */
function spentCoins(tx: BitcoinTx) {
  return tx.vin.map(({ txid, vout, prevout }) => ({
    txid,
    vout,
    value: prevout.value,
    height: 810_200,
    address: prevout.scriptpubkey_address,
    inscribed: false,
  }));
}

test.describe('Bitcoin RBF increase fee', () => {
  test.beforeEach(async ({ extensionId, globalPage, onboardingPage }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
  });

  test('that user can increase fee on native segwit transaction', async ({
    page,
    homePage,
    context,
  }) => {
    // HACK -- Cat21: the coins' mock answers the address histories too, so the
    // pending transaction's own comes after it and wins.
    await mockMixedUtxoRequests(page, [
      {
        txid: mockPendingNativeSegwitBtcTx.vin[0].txid,
        vout: mockPendingNativeSegwitBtcTx.vin[0].vout,
        value: String(mockPendingNativeSegwitBtcTx.vin[0].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
        path: "m/84'/0'/0'/0/0",
      },
    ]);
    await mockPendingBitcoinTransactions(page, [mockPendingNativeSegwitBtcTx]);
    const sent = await keepPosted(context);
    await mockCoinContents(context, spentCoins(mockPendingNativeSegwitBtcTx));

    await homePage.clickActivityTab();

    const increaseFeeBtn = page.getByText('Increase fee');
    await expect(increaseFeeBtn).toBeVisible(listLoaded);
    await increaseFeeBtn.click();

    const feeInput = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    await feeInput.clear();
    await feeInput.fill('25');
    // HACK -- Cat21: the line in the dialog, compared with what is paid below.
    const newFee = page.getByTestId('increase-fee-new-fee');
    await expect(newFee).toContainText('New fee');
    const shownFee = Number((await newFee.innerText()).split('(')[0].replace(/\D/gu, ''));

    const submitBtn = page.getByTestId(ActivitySelectors.TransactionSubmitAction);
    await submitBtn.click();

    await expect(page.getByText('Fee increased successfully', { exact: true })).toBeVisible({
      timeout: 30000,
    });

    // HACK -- Cat21: the posted transaction spends the same coin, pays the same
    // recipient, and takes the higher fee from the change.
    const { inputs, outputs, vsize } = await readOnlyPosted(sent);
    const { vin, vout } = mockPendingNativeSegwitBtcTx;
    expect(inputs).toEqual(vin.map(({ txid, vout }) => `${txid}:${vout}`));
    const paid = vin[0].prevout.value - outputs.reduce((total, { sats }) => total + sats, 0);
    expect(paid).toBe(shownFee);
    expect(paid / vsize).toBeGreaterThanOrEqual(25);
    expect(paid / vsize).toBeLessThan(25.5);
    const raise = paid - mockPendingNativeSegwitBtcTx.fee;
    expect(outputs).toEqual(
      vout.map(({ scriptpubkey_address: address, value }) => ({
        address,
        sats: address === TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS ? value - raise : value,
      }))
    );
  });

  test('that the fee cannot be raised on a mixed taproot + native segwit transaction', async ({
    page,
    homePage,
    context,
  }) => {
    // HACK -- Cat21: the coins' mock answers the address histories too, so the
    // pending transaction's own comes after it and wins.
    await mockMixedUtxoRequests(page, [
      {
        txid: mockPendingMixedInputBtcTx.vin[0].txid,
        vout: mockPendingMixedInputBtcTx.vin[0].vout,
        value: String(mockPendingMixedInputBtcTx.vin[0].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
        path: "m/84'/0'/0'/0/0",
      },
      {
        txid: mockPendingMixedInputBtcTx.vin[1].txid,
        vout: mockPendingMixedInputBtcTx.vin[1].vout,
        value: String(mockPendingMixedInputBtcTx.vin[1].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_TAPROOT_ADDRESS,
        path: "m/86'/0'/0'/0/0",
      },
    ]);
    await mockPendingBitcoinTransactions(page, [mockPendingMixedInputBtcTx]);
    const sent = await keepPosted(context);
    await mockCoinContents(context, spentCoins(mockPendingMixedInputBtcTx));

    await homePage.clickActivityTab();

    const increaseFeeBtn = page.getByText('Increase fee');
    await expect(increaseFeeBtn).toBeVisible(listLoaded);
    await increaseFeeBtn.click();

    // HACK -- Cat21: a taproot coin may carry a cat or another asset, so the
    // dialog raises no fee of a transaction that spends one. Upstream raises it.
    const refusal = page.getByTestId('increase-fee-inputs-blocked');
    await expect(refusal).toHaveText(
      'The fee of this transaction cannot be raised, because it could move or lose a cat, an inscription, a rune or a rare sat.'
    );
    await expect(refusal).toHaveAttribute('data-reason', 'input-not-known');
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toHaveCount(0);
    await expect(page.getByTestId(ActivitySelectors.TransactionSubmitAction)).toBeDisabled();
    expect(sent).toEqual([]);
  });

  test('that increase fee button does not appear for inbound transactions', async ({
    page,
    homePage,
  }) => {
    await mockPendingBitcoinTransactions(page, [mockPendingInboundBtcTx]);

    await homePage.clickActivityTab();

    const activityList = page.getByTestId(ActivitySelectors.ActivityList);
    await expect(activityList).toBeVisible();
    await expect(activityList.getByText('Bitcoin')).toBeVisible(listLoaded);
    await expect(page.getByText('Increase fee')).not.toBeVisible();
  });
});
