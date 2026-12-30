import { hexToBytes } from '@noble/hashes/utils';
import { type Page, expect } from '@playwright/test';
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
import { HomePageSelectors } from '@tests/selectors/home.selectors';
// HACK -- Cat21: the SDK's captured fee rates.
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import type { BitcoinTx } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';
import { expectWholeAndUncovered } from '../../fixtures/whole-and-uncovered';

// HACK -- Cat21: the list's own reads wait behind the sign-in scan of the account's
// addresses, in the request limiter of packages/query (bitcoin-rate-limiter.ts).
const listLoaded = { timeout: 25_000 };

test.setTimeout(90_000);

/** HACK -- Cat21: the coins a pending transaction spends, with nothing else on them. */
function spentCoins(tx: BitcoinTx) {
  return tx.vin.map(({ txid, vout, prevout }, vin) => ({
    txid,
    vout,
    value: prevout.value,
    height: 810_200,
    address: prevout.scriptpubkey_address,
    inscribed: false,
    spentBy: { txid: tx.txid, vin },
  }));
}

/** HACK -- Cat21: the value beside an amount, at the captured price (tests/fixtures/live-net). */
function dollarsOf(sats: number) {
  return ((sats / 1e8) * 59_273).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/** HACK -- Cat21: the fee-rate field with its label. */
function feeField(page: Page) {
  return page.getByTestId(ActivitySelectors.TransactionActionFeeInput).locator('..');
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
      const field = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
      await expect(field).toBeVisible();
      const notice = page.getByTestId('increase-fee-read-from-server');
      if (source === 'server') await expectWholeAndUncovered(notice);
      else await expect(notice).toHaveCount(0);
      await takeUxPicture(page, `increase-fee-${name}-opened-390`);
      const fee = page.getByTestId('increase-fee-new-fee');
      await expectWholeAndUncovered(fee);

      await field.click();
      await field.fill('25');
      await expect(fee).toContainText(`(before: 2\u00a0000\u00a0sats (${dollarsOf(2_000)}))`);
      const newFee = Number((await fee.innerText()).split('(')[0].replace(/\D/gu, ''));

      const outputs = page.getByTestId('increase-fee-output');
      const shown = (await outputs.allInnerTexts()).map(text => text.replace(/\s/gu, ''));
      const left = change.value - (newFee - 2_000);
      expect(shown).toEqual([
        `To${paid.value}sats(${dollarsOf(paid.value)})${paid.scriptpubkey_address}${locktime === 21 ? 'Mintsacat' : ''}`,
        `Backtoyou${left}sats(${dollarsOf(left)})${change.scriptpubkey_address}`,
      ]);
      await expectWholeAndUncovered(feeField(page));
      await expectWholeAndUncovered(fee);
      await takeUxPicture(page, `increase-fee-${name}-typed-390`);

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

  // HACK -- Cat21: below 1 000 000 sats an amount stands in sats, from there on in BTC.
  for (const width of [360, 390]) {
    test(`that each amount stands in the unit of its size: ${width}`, async ({
      page,
      homePage,
      context,
    }) => {
      const [paid, change] = mockPendingNativeSegwitBtcTx.vout;
      const [spent] = mockPendingNativeSegwitBtcTx.vin;
      const value = 468_402_609;
      const signed = await signedBtcTx({
        ...mockPendingNativeSegwitBtcTx,
        vin: [{ ...spent, prevout: { ...spent.prevout, value } }],
        vout: [
          { ...paid, value: 999_999 },
          { ...paid, value: 1_000_000 },
          { ...change, value: value - 999_999 - 1_000_000 - 2_000 },
        ],
      });
      const { tx } = signed;
      await page.setViewportSize({ width, height: 700 });
      await mockMixedUtxoRequests(page, [
        {
          txid: tx.vin[0].txid,
          vout: tx.vin[0].vout,
          value: String(value),
          height: 810200,
          address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
          path: "m/84'/0'/0'/0/0",
        },
      ]);
      await mockPendingBitcoinTransactions(page, [tx]);
      await mockTransactionReads(page, [signed]);
      await mockCoinContents(context, spentCoins(tx));
      // The dialog takes up to 50 times the highest recommended rate.
      await page.route('**/v1/fees/precise', route =>
        route.fulfill({ json: { ...preciseFeesFixture(), fastestFee: 200 } })
      );

      await homePage.clickActivityTab();
      await page.getByText('Increase fee').click(listLoaded);
      const field = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
      const fee = page.getByTestId('increase-fee-new-fee');
      const outputs = page.getByTestId('increase-fee-output');
      // One vbyte more than the original has: room for a longer signature on its one input.
      const vsize = btc.Transaction.fromRaw(hexToBytes(signed.hex)).vsize + 1;
      // The first rate whose fee is at least 1 000 000 sats, and the one before it.
      const inBtc = Math.ceil(1_000_000 / vsize);
      for (const rate of [inBtc - 1, inBtc]) {
        await field.fill(String(rate));
        const sats = rate * vsize;
        const shownFee =
          sats < 1_000_000
            ? `${String(sats).slice(0, 3)}\u00a0${String(sats).slice(3)}\u00a0sats`
            : `${(sats / 1e8).toFixed(8)}\u00a0BTC`;
        await expect(fee).toHaveText(
          `New fee: ${shownFee} (${dollarsOf(sats)}) (before: 2\u00a0000\u00a0sats (${dollarsOf(2_000)}))`
        );
        const left = value - 999_999 - 1_000_000 - sats;
        expect((await outputs.allInnerTexts()).map(text => text.replace(/\s/gu, ''))).toEqual([
          `To999999sats(${dollarsOf(999_999)})${paid.scriptpubkey_address}`,
          `To0.01000000BTC(${dollarsOf(1_000_000)})${paid.scriptpubkey_address}`,
          `Backtoyou${(left / 1e8).toFixed(8)}BTC(${dollarsOf(left)})${change.scriptpubkey_address}`,
        ]);
        await expectWholeAndUncovered(fee);
        await takeUxPicture(page, `increase-fee-units-${rate}-${width}`);
      }
      for (const [position, output] of (await outputs.all()).entries()) {
        await output.scrollIntoViewIfNeeded();
        await expectWholeAndUncovered(output);
        await takeUxPicture(page, `increase-fee-units-output-${position}-${width}`);
      }
    });
  }

  // HACK -- Cat21: where the whole list fits, nothing asks to scroll.
  test('that a list which fits the window can be submitted without scrolling', async ({
    page,
    homePage,
    context,
  }) => {
    const signed = await signedBtcTx(mockPendingNativeSegwitBtcTx);
    const { tx } = signed;
    await page.setViewportSize({ width: 1280, height: 720 });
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
    await page.getByText('Increase fee').click(listLoaded);
    const submit = page.getByTestId(ActivitySelectors.TransactionSubmitAction);
    await expect(submit).toBeEnabled();
    await expect(page.getByTestId('increase-fee-to-read')).toHaveCount(0);
    for (const part of await page.getByTestId('increase-fee-output').all()) {
      await expectWholeAndUncovered(part);
    }
    await takeUxPicture(page, 'increase-fee-fits-1280');
    await submit.click();
    await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(1);
  });

  // HACK -- Cat21: everything the dialog can say at once, on a small screen and in a tab.
  test('that the new fee stays in view however long the dialog is', async ({
    page,
    homePage,
    context,
  }) => {
    const [first, change] = mockPendingNativeSegwitBtcTx.vout;
    const recipients = [
      'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2',
      'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    ].map(scriptpubkey_address => ({ ...first, value: 3_000, scriptpubkey_address }));
    const signed = await signedBtcTx({
      ...mockPendingNativeSegwitBtcTx,
      vout: [...recipients, { ...change, value: 9_000 }],
    });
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
    const sent = await keepPosted(context);
    await mockCoinContents(context, spentCoins(tx));
    // Recipients spend what they got: one at first, another one from Submit on.
    const spenders = ['c1', 'c2'].map((name, vout) => ({
      txid: name.repeat(32),
      locktime: 0,
      fee: 300,
      weight: 440,
      status: { confirmed: false },
      vin: [{ txid: tx.txid, vout, prevout: tx.vout[vout], witness: tx.vin[0].witness }],
      vout: [first],
    }));
    let count = 1;
    await page.route('**/api/txs/outspends?*', route => {
      const txids = new URL(route.request().url()).searchParams.get('txids')?.split(',') ?? [];
      return route.fulfill({
        json: txids.map(txid => {
          if (txid !== tx.txid) return [{ spent: false }];
          return tx.vout.map((_output, vout) =>
            vout < count
              ? { spent: true, txid: spenders[vout].txid, vin: 0, status: { confirmed: false } }
              : { spent: false }
          );
        }),
      });
    });
    for (const spender of spenders) {
      await page.route(`**/api/tx/${spender.txid}`, route => route.fulfill({ json: spender }));
    }

    await homePage.clickActivityTab();
    await page.getByText('Increase fee').click(listLoaded);
    const notice = page.getByTestId('increase-fee-read-from-server');
    await expectWholeAndUncovered(notice);
    const field = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    const submit = page.getByTestId(ActivitySelectors.TransactionSubmitAction);
    // Submit waits for the end of the list, and says so in a place that is in view.
    const toScroll = page.getByTestId('increase-fee-to-read');
    await expect(toScroll).toHaveText('Scroll down to see the whole transaction.');
    await expectWholeAndUncovered(toScroll);
    await expect(submit).toBeDisabled();
    await takeUxPicture(page, 'increase-fee-to-read-390');
    await page.getByTestId('increase-fee-list-end').scrollIntoViewIfNeeded();
    await expect(submit).toBeEnabled();
    await expect(toScroll).toHaveCount(0);
    await field.fill('25');
    count = 2;
    await submit.click();
    const heldBack = page.getByTestId('increase-fee-changed');
    await expect(heldBack).toContainText('Another transaction spends this one now');
    const dropped = page.getByTestId('increase-fee-descendants-dropped');
    await expect(dropped).toContainText('2 transactions that spend this one');
    expect(sent).toEqual([]);
    await page.getByTestId('increase-fee-list-end').scrollIntoViewIfNeeded();

    const fee = page.getByTestId('increase-fee-new-fee');
    const reason = page.getByTestId('increase-fee-error');
    const outputs = page.getByTestId('increase-fee-output');
    await expect(outputs).toHaveCount(4);
    for (const [width, height] of [
      [390, 600],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      await field.fill('25');
      for (const [position, part] of [notice, outputs.nth(1), dropped, feeField(page)].entries()) {
        await part.scrollIntoViewIfNeeded();
        await expectWholeAndUncovered(part);
        await expect(submit).toBeEnabled();
        await expectWholeAndUncovered(submit);
        await expectWholeAndUncovered(fee);
        await expectWholeAndUncovered(heldBack);
        await takeUxPicture(page, `increase-fee-longest-${position + 1}-${width}`);
      }
      // A rate that is not taken has a reason in the place of the fee. The reason can be the
      // longer one: the field with the focus, at the lower edge, stays whole in view above it.
      await field.focus();
      await field.evaluate(element => element.scrollIntoView({ block: 'end' }));
      await expectWholeAndUncovered(feeField(page));
      await page.keyboard.type('x');
      await expect(field).toBeFocused();
      await expect(fee).toHaveCount(0);
      await expectWholeAndUncovered(feeField(page));
      await expectWholeAndUncovered(reason);
      await takeUxPicture(page, `increase-fee-longest-refused-${width}`);
      await notice.scrollIntoViewIfNeeded();
      await expectWholeAndUncovered(reason);
      await expectWholeAndUncovered(submit);
    }

    // On a screen too low for all of it the whole dialog scrolls, and nothing is cut off.
    await page.setViewportSize({ width: 390, height: 380 });
    await field.fill('25');
    for (const part of [notice, feeField(page), heldBack, fee]) {
      await part.scrollIntoViewIfNeeded();
      await expectWholeAndUncovered(part);
      await expectWholeAndUncovered(submit);
    }
    await takeUxPicture(page, 'increase-fee-longest-low-screen');
  });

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

    // The message at the top tells of this try until the person closes it.
    const message = page.getByTestId('kept-toast');
    await expect(message).toContainText(
      'The transaction may have been sent. Check your activity before you try again.'
    );
    // Home tells of the same transaction until its outcome is known, and offers it again.
    const openSends = page.getByTestId(HomePageSelectors.OpenSends);
    await expect(openSends).toHaveText(
      /^The transaction from \d{2}:\d{2} may have been sent\. You can send the same transaction again\. It can go through only once\.Send again$/u
    );
    await expect(message).toBeVisible();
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

    // The dialog opened again has its whole height, also with the message on the page.
    await homePage.clickActivityTab();
    await page.getByText('Increase fee').click(listLoaded);
    const again = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    await again.click();
    await expect(again).toBeFocused();
    await expectWholeAndUncovered(feeField(page));
    await expectWholeAndUncovered(page.getByTestId('increase-fee-new-fee'));
    await takeUxPicture(page, 'increase-fee-beside-kept-message-390');
    await page.keyboard.press('Escape');
    await expect(again).toHaveCount(0);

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
