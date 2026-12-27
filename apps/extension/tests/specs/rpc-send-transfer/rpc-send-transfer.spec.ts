import { BrowserContext, Page } from '@playwright/test';
// HACK -- Cat21: the click that closes the request window.
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
// HACK -- Cat21: "Approve" waits for the end of the window's page.
import { seeToEnd } from '@tests/fixtures/see-to-end';
// HACK -- Cat21: the way to the test site.
import { openTestSite } from '@tests/fixtures/test-site';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
// HACK -- Cat21: this wallet is on mainnet, so the account, its coins and the
// recipient are; the transaction it posts is kept.
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paidFee,
  paymentCoin,
  readTransaction,
} from '@tests/mocks/mock-plain-send-account';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
// HACK -- Cat21: the fee the window shows.
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import type { RpcParams, sendTransfer } from '@leather.io/rpc';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

// The transaction it comes from has its txid, so the wallet signs it.
const coin = paymentCoin('a1', 200_000);
const taprootCoin = {
  txid: 'b7'.repeat(32),
  vout: 0,
  value: 300_000,
  height: 850_000,
  address: TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  inscribed: false,
};

/* HACK -- Cat21: what the request below costs at the half-hour rate, which the
   window opens with. The fee is the rate times the size in whole vbytes,
   rounded up: one segwit input and three segwit outputs are 172 vbytes, and
   172 x 1.812 is 311.664. */
const halfHourRate = 1.812;
const requestVsize = 172;
const requestFee = 312;
const changeSats = 197_988;

const baseParams = {
  recipients: [
    {
      address: RECIPIENT,
      amount: '800',
    },
    {
      address: RECIPIENT,
      amount: '900',
    },
  ],
  network: 'mainnet',
};

function clickActionButton(context: BrowserContext) {
  return async (buttonToPress: 'Cancel' | 'Approve') => {
    const popup = await context.waitForEvent('page');
    // HACK -- Cat21: the buttons show once the account's coins are read. Upstream:
    // await popup.waitForTimeout(1000);
    const btn = popup.locator(`text="${buttonToPress}"`);
    /* HACK -- Cat21: "Cancel" closes the window in its click handler, which can
       beat the click's own answer (see clickThatClosesPopup). */
    if (buttonToPress === 'Cancel') await clickThatClosesPopup(popup, btn);
    else await btn.click();
  };
}

function openSendTransfer(page: Page) {
  return async (params: RpcParams<typeof sendTransfer>) =>
    page.evaluate(
      params =>
        (window as any).LeatherProvider?.request('sendTransfer', {
          ...params,
        }).catch((e: unknown) => e),
      { ...params }
    );
}

test.describe('RPC: sendTransfer', () => {
  // HACK -- Cat21: the coin scan takes a while on a busy machine.
  test.setTimeout(60_000);
  let sent: string[] = [];

  // HACK -- Cat21: a taproot coin worth more than the request beside the
  // payment coin; a plain send leaves it alone.
  test.beforeEach(async ({ context, extensionId, globalPage, onboardingPage, page }) => {
    sent = await mockPlainSendAccount(context, [coin, taprootCoin]);
    await globalPage.gotoNakedRoot(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await connectSite(context);
    // HACK -- Cat21: ready once the wallet's provider is there. Upstream:
    // await page.goto('localhost:3000', { waitUntil: 'networkidle' });
    await openTestSite(page);
  });

  test('that the request can be broadcast', async ({ page, context }) => {
    /* HACK -- Cat21: the fee is read in the window before the click. Upstream:
    const [result] = await Promise.all([
      openSendTransfer(page)(baseParams),
      clickActionButton(context)('Approve'),
    ]);
    */
    test.expect(preciseFeesFixture().halfHourFee).toBe(halfHourRate);
    const popupOpened = context.waitForEvent('page');
    const answer = openSendTransfer(page)(baseParams);
    const popup = await popupOpened;
    const approve = popup.locator('text="Approve"');
    // The buttons show once the account's coins are read.
    await approve.waitFor();
    await test
      .expect(popup.getByTestId(SharedComponentsSelectors.FeeRateItemAmount))
      .toHaveText('0.00000312 BTC');
    await test
      .expect(popup.getByTestId(SharedComponentsSelectors.FeeRateItemRate))
      .toHaveText('1.81 sats/vB');
    // HACK -- Cat21: "Approve" waits until the whole request was seen.
    await seeToEnd(popup, EndOfRequestSelectors.SendTransfer);
    await approve.click();
    const result = await answer;

    delete result.id;

    // HACK -- Cat21: the answer names the transaction the wallet posted, which
    // pays both recipients from the payment coin and the shown fee, to the sat.
    test.expect(sent).toHaveLength(1);
    const { txid, vsize, inputs, outputs } = readTransaction(sent[0]);
    test.expect(vsize).toBe(requestVsize);
    test.expect(paidFee(sent[0], [coin])).toBe(requestFee);
    test.expect(result).toEqual({
      jsonrpc: '2.0',
      result: { txid },
    });
    test.expect(inputs).toEqual([`${coin.txid}:${coin.vout}`]);
    test.expect(outputs).toEqual([
      { address: RECIPIENT, sats: 800 },
      { address: RECIPIENT, sats: 900 },
      { address: PAYMENT_ADDRESS, sats: changeSats },
    ]);
  });

  // HACK -- Cat21: the server's answer does not say whether the network has it.
  test('that an unknown outcome is told as unknown', async ({ page, context }) => {
    await context.route('**/api/tx', async route => {
      sent.push(route.request().postData() ?? '');
      await route.fulfill({ status: 502, body: 'an error, it failed' });
    });
    const popupOpened = context.waitForEvent('page');
    const answer = openSendTransfer(page)(baseParams);
    const popup = await popupOpened;
    await popup.setViewportSize({ width: 390, height: 600 });
    await seeToEnd(popup, EndOfRequestSelectors.SendTransfer);
    await popup.locator('text="Approve"').click();

    const result = await answer;
    test.expect(sent).toHaveLength(1);
    test.expect(result).toEqual({
      id: test.expect.any(String),
      jsonrpc: '2.0',
      error: {
        code: -32603,
        message: 'It is not known whether the transaction was sent.',
        data: { txid: readTransaction(sent[0]).txid },
      },
    });
    await test
      .expect(popup.getByText('The transaction may have been sent'))
      .toBeInViewport({ ratio: 1 });
    await test
      .expect(
        popup.getByText(
          'Check your activity before you try again. If you send again now, you could pay twice.'
        )
      )
      .toBeInViewport({ ratio: 1 });
    await test.expect(popup.getByRole('button', { name: 'Go home' })).toBeInViewport({ ratio: 1 });
    await takeUxPicture(popup, 'outcome-unknown-send-transfer-390');
  });

  test('that the request can be cancelled', async ({ page, context }) => {
    const [result] = await Promise.all([
      openSendTransfer(page)(baseParams),
      clickActionButton(context)('Cancel'),
    ]);

    delete result.id;

    test.expect(result).toEqual({
      jsonrpc: '2.0',
      error: {
        code: 4001,
        message: 'User rejected request',
      },
    });
  });
});
