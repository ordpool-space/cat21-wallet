import { hexToBytes } from '@noble/hashes/utils';
import { expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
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
// HACK -- Cat21: the dialog reads the transaction from its bytes, so they are real ones.
import { keepCopyOf, mockTransactionReads, signedBtcTx } from '@tests/mocks/signed-btc-tx';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import type { BitcoinTx } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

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
    // HACK -- Cat21: as the account signed it.
    const signed = await signedBtcTx(mockPendingNativeSegwitBtcTx);
    const { tx } = signed;
    // HACK -- Cat21: the coins' mock answers the address histories too, so the
    // pending transaction's own comes after it and wins.
    await mockMixedUtxoRequests(page, [
      {
        txid: tx.vin[0].txid,
        vout: tx.vin[0].vout,
        value: String(tx.vin[0].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
        path: "m/84'/0'/0'/0/0",
      },
    ]);
    await mockPendingBitcoinTransactions(page, [tx]);
    await mockTransactionReads(page, [signed]);
    const sent = await keepPosted(context);
    await mockCoinContents(context, spentCoins(tx));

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
    const { vin, vout } = tx;
    expect(inputs).toEqual(vin.map(({ txid, vout }) => `${txid}:${vout}`));
    const paid = vin[0].prevout.value - outputs.reduce((total, { sats }) => total + sats, 0);
    expect(paid).toBe(shownFee);
    expect(paid / vsize).toBeGreaterThanOrEqual(25);
    expect(paid / vsize).toBeLessThan(25.5);
    const raise = paid - tx.fee;
    expect(outputs).toEqual(
      vout.map(({ scriptpubkey_address: address, value }) => ({
        address,
        sats: address === TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS ? value - raise : value,
      }))
    );
  });

  // HACK -- Cat21: who gets what comes from the transaction itself, not from the list.
  for (const { name, source, locktime } of [
    { name: 'read-from-server', source: 'server', locktime: 0 },
    { name: 'kept', source: 'kept', locktime: 0 },
    { name: 'mint', source: 'kept', locktime: 21 },
  ]) {
    test(`that the dialog shows and pays every recipient of the transaction: ${name}`, async ({
      page,
      homePage,
      context,
    }) => {
      const signed = await signedBtcTx({ ...mockPendingNativeSegwitBtcTx, locktime });
      const { tx } = signed;
      const [paid, change] = tx.vout;
      await page.setViewportSize({ width: 390, height: 600 });
      await mockMixedUtxoRequests(page, [
        {
          txid: tx.vin[0].txid,
          vout: tx.vin[0].vout,
          value: String(tx.vin[0].prevout.value),
          height: 810200,
          address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
          path: "m/84'/0'/0'/0/0",
        },
      ]);
      await mockPendingBitcoinTransactions(page, [tx]);
      await mockTransactionReads(page, [signed]);
      if (source === 'kept') await keepCopyOf(page, signed);
      const sent = await keepPosted(context);
      await mockCoinContents(context, spentCoins(tx));

      await homePage.clickActivityTab();
      await page.getByText('Increase fee').click(listLoaded);
      await page.getByTestId(ActivitySelectors.TransactionActionFeeInput).fill('25');
      const fee = page.getByTestId('increase-fee-new-fee');
      await expect(fee).toContainText('before: 2\u00a0000\u00a0sats');
      const newFee = Number((await fee.innerText()).split('(')[0].replace(/\D/gu, ''));

      const outputs = page.getByTestId('increase-fee-output');
      const shown = (await outputs.allInnerTexts()).map(text => text.replace(/\s/gu, ''));
      const left = change.value - (newFee - 2_000);
      expect(shown).toEqual([
        `To${paid.value}sats${paid.scriptpubkey_address}${locktime === 21 ? 'Mintsacat' : ''}`,
        `Backtoyou${left}sats${change.scriptpubkey_address}`,
      ]);
      // It is in view above the button without scrolling.
      const notice = page.getByTestId('increase-fee-read-from-server');
      if (source === 'server') await expect(notice).toBeInViewport({ ratio: 1 });
      else await expect(notice).toHaveCount(0);
      await takeUxPicture(page, `increase-fee-${name}-390`);

      await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
      await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(1);
      const posted = await readOnlyPosted(sent);
      expect(posted.outputs).toEqual([
        { address: paid.scriptpubkey_address, sats: paid.value },
        { address: change.scriptpubkey_address, sats: left },
      ]);
      expect(btc.Transaction.fromRaw(hexToBytes(sent[0])).lockTime).toBe(locktime);
    });
  }

  // HACK -- Cat21: the node may have taken the replacement, or not.
  test('that an unknown outcome is told until the person closes it', async ({
    page,
    homePage,
    context,
  }) => {
    const signed = await signedBtcTx(mockPendingNativeSegwitBtcTx);
    const { tx } = signed;
    await page.setViewportSize({ width: 390, height: 600 });
    await mockMixedUtxoRequests(page, [
      {
        txid: tx.vin[0].txid,
        vout: tx.vin[0].vout,
        value: String(tx.vin[0].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
        path: "m/84'/0'/0'/0/0",
      },
    ]);
    await mockPendingBitcoinTransactions(page, [tx]);
    await mockTransactionReads(page, [signed]);
    await mockCoinContents(context, spentCoins(tx));
    await context.route('**/api/tx', route =>
      route.fulfill({ status: 502, body: 'an error, it failed' })
    );
    await homePage.clickActivityTab();
    await page.getByText('Increase fee').click(listLoaded);
    await page.getByTestId(ActivitySelectors.TransactionActionFeeInput).fill('25');
    await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();

    const message = page.getByRole('status').filter({ hasText: 'may have been sent' });
    await expect(message).toContainText(
      'The transaction may have been sent. Check your activity before you try again.'
    );
    const mint = page.getByTestId('cat21-mint-home-button');
    await expect(mint).toBeVisible();

    // It covers no button: each one on the screen is what a click in its middle meets.
    const covered = await page.getByRole('button').evaluateAll(buttons =>
      buttons.flatMap(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const met = document.elementFromPoint(x + width / 2, y + height / 2);
        return met === null || button.contains(met) ? [] : [button.outerHTML];
      })
    );
    expect(covered).toEqual([]);
    await takeUxPicture(page, 'outcome-unknown-increase-fee-390');

    // Another page still shows it; a key closes it.
    await mint.click();
    await expect(mint).toBeHidden();
    await expect(message).toBeVisible();
    const close = message.getByRole('button', { name: 'Close' });
    // The cross has the colour of the text, and the keyboard's focus is seen.
    const strip = page.getByTestId('kept-toast');
    const textColor = await strip.evaluate(element => getComputedStyle(element).color);
    await expect(strip).not.toHaveCSS('background-color', textColor);
    await expect(close.locator('svg')).toHaveCSS('color', textColor);
    await close.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    await expect(close).toHaveCSS('outline-style', 'solid');
    await page.keyboard.press('Enter');
    await expect(message).toBeHidden();
  });

  test('that the fee cannot be raised on a mixed taproot + native segwit transaction', async ({
    page,
    homePage,
    context,
  }) => {
    // HACK -- Cat21: as the account signed it.
    const signed = await signedBtcTx(mockPendingMixedInputBtcTx);
    const { tx } = signed;
    // HACK -- Cat21: the coins' mock answers the address histories too, so the
    // pending transaction's own comes after it and wins.
    await mockMixedUtxoRequests(page, [
      {
        txid: tx.vin[0].txid,
        vout: tx.vin[0].vout,
        value: String(tx.vin[0].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
        path: "m/84'/0'/0'/0/0",
      },
      {
        txid: tx.vin[1].txid,
        vout: tx.vin[1].vout,
        value: String(tx.vin[1].prevout.value),
        height: 810200,
        address: TEST_ACCOUNT_1_TAPROOT_ADDRESS,
        path: "m/86'/0'/0'/0/0",
      },
    ]);
    await mockPendingBitcoinTransactions(page, [tx]);
    await mockTransactionReads(page, [signed]);
    const sent = await keepPosted(context);
    await mockCoinContents(context, spentCoins(tx));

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
