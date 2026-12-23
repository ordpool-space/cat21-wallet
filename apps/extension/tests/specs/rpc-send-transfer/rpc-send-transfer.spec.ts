import { BrowserContext, Page } from '@playwright/test';
// HACK -- Cat21: the click that closes the request window.
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
// HACK -- Cat21: this wallet is on mainnet, so the account, its coins and the
// recipient are; the transaction it posts is kept.
import {
  PAYMENT_ADDRESS,
  RECIPIENT,
  mockPlainSendAccount,
  paymentCoin,
  readTransaction,
} from '@tests/mocks/mock-plain-send-account';

import type { RpcParams, sendTransfer } from '@leather.io/rpc';

import { test } from '../../fixtures/fixtures';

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
    await page.goto('localhost:3000', { waitUntil: 'networkidle' });
  });

  test('that the request can be broadcast', async ({ page, context }) => {
    const [result] = await Promise.all([
      openSendTransfer(page)(baseParams),
      clickActionButton(context)('Approve'),
    ]);

    delete result.id;

    // HACK -- Cat21: the answer names the transaction the wallet posted, which
    // pays both recipients from the payment coin.
    test.expect(sent).toHaveLength(1);
    const { txid, inputs, outputs } = readTransaction(sent[0]);
    test.expect(result).toEqual({
      jsonrpc: '2.0',
      result: { txid },
    });
    test.expect(inputs).toEqual([`${coin.txid}:${coin.vout}`]);
    test.expect(outputs).toEqual([
      { address: RECIPIENT, sats: 800 },
      { address: RECIPIENT, sats: 900 },
      { address: PAYMENT_ADDRESS, sats: test.expect.any(Number) },
    ]);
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
