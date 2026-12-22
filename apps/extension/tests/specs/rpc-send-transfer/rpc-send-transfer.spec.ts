import { BrowserContext, Page } from '@playwright/test';
// HACK -- Cat21: the click that closes the request window.
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import {
  TEST_TESNET_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_TESTNET_ACCOUNT_2_BTC_ADDRESS,
  TEST_TESTNET_ACCOUNT_2_TAPROOT_ADDRESS,
} from '@tests/mocks/constants';
import { mockBitcoinFeeRequests } from '@tests/mocks/mock-bitcoin-fees';
import { mockTestAccountBtcBroadcastTransaction } from '@tests/mocks/mock-bitcoin-tx';
// HACK -- Cat21: the coins are answered on the Esplora address routes.
import { mockEsploraAddressCoins } from '@tests/mocks/mock-utxos';

import type { RpcParams, sendTransfer } from '@leather.io/rpc';

import { test } from '../../fixtures/fixtures';

const baseParams = {
  recipients: [
    {
      address: TEST_TESTNET_ACCOUNT_2_BTC_ADDRESS,
      amount: '800',
    },
    {
      address: TEST_TESTNET_ACCOUNT_2_BTC_ADDRESS,
      amount: '900',
    },
  ],
  network: 'testnet4',
};

function clickActionButton(context: BrowserContext) {
  return async (buttonToPress: 'Cancel' | 'Approve') => {
    const popup = await context.waitForEvent('page');
    await popup.waitForTimeout(1000);
    const btn = popup.locator(`text="${buttonToPress}"`);
    /* HACK -- Cat21: "Cancel" closes the window in its click handler, which can
       beat the click's own answer (see clickThatClosesPopup). */
    if (buttonToPress === 'Cancel') await clickThatClosesPopup(popup, btn);
    else await btn.click();
  };
}

async function approveAndAcceptTaprootWarning(context: BrowserContext) {
  const popup = await context.waitForEvent('page');
  await popup.waitForTimeout(1000);
  await popup.locator('text="Approve"').click();
  const continueBtn = popup.locator('text="I understand, continue"');
  await continueBtn.click({ timeout: 10000 });
}

async function mockPopupRequests(context: BrowserContext) {
  const popup = await context.waitForEvent('page');
  await mockBitcoinFeeRequests(popup);
  await mockEsploraAddressCoins(popup, [
    {
      txid: 'b7f3c61e89524a1d7f8e0b2c3d4a5f6e7d8c9b0a1f2e3d4c5b6a7f8e9d0c1b2a',
      vout: 0,
      value: 300_000,
      height: 98330,
      address: TEST_TESTNET_ACCOUNT_2_TAPROOT_ADDRESS,
    },
    {
      txid: 'a8e2a50d68479d233ce3cd31cdca04160f003ca6ac49149070b6ade627553e80',
      vout: 1,
      value: 200_000,
      height: 98330,
      address: TEST_TESNET_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
    },
  ]);
  await mockTestAccountBtcBroadcastTransaction(popup);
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
  test.beforeEach(async ({ extensionId, globalPage, onboardingPage, page }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.goto('localhost:3000', { waitUntil: 'networkidle' });
  });

  test('that the request can be broadcast', async ({ page, context }) => {
    void mockPopupRequests(context);

    const [result] = await Promise.all([
      openSendTransfer(page)(baseParams),
      approveAndAcceptTaprootWarning(context),
    ]);

    delete result.id;

    test.expect(result).toEqual({
      jsonrpc: '2.0',
      result: { txid: '58d44000884f0ba4cdcbeb1ac082e6c802d300c16b0d3251738e8cf6a57397ce' },
    });
  });

  test('that the request can be cancelled', async ({ page, context }) => {
    void mockPopupRequests(context);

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
