import { expect } from '@playwright/test';
import { inscribedAt0CoinAnswers } from 'ordpool-sdk/core';

import { test } from '../../fixtures/fixtures';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '../../mocks/constants';

/**
 * The confirm dialog never grows wider than the popup. The SDK's sentences
 * carry a full 64-character inscription id held to its neighbours by
 * non-breaking spaces, so the text around it only wraps where the dialog lets
 * a long word break.
 *
 * The state is a mint whose only coin carries an inscription the index lists
 * but places nowhere (satpoint and sat null): the SDK refuses it with a
 * sentence naming the full id, in the "Can't fund this action" box. The coin
 * set and both indexes' answers are routed. The inscription's answer is the
 * SDK's recorded one (`inscribedAt0CoinAnswers`, regtest), with its regtest
 * addresses moved to the test account's mainnet address (the scan refuses an
 * address of another network) and its position removed; the coin is
 * this spec's own.
 */

const ORD = 'https://ord.ordpool.space';
const CAT21_ORD = 'https://ord.cat21.space';
const POPUP_WIDTH = 390;

const RECORDED = inscribedAt0CoinAnswers();
const [INSCRIPTION_ID] = Object.keys(RECORDED.ordInscriptions);
if (!INSCRIPTION_ID) throw new Error('the recorded coin has no inscription');
const RECORDED_INSCRIPTION = RECORDED.ordInscriptions[INSCRIPTION_ID];

/** The coin: 100,000 sats on sats that carry no rarity, the inscription listed on it. */
const COIN = { txid: 'cc'.repeat(32), vout: 0, value: 100_000 };
const OUTPOINT = `${COIN.txid}:${COIN.vout}`;
const SAT_RANGE = [1_234_568_000_100, 1_234_568_000_100 + COIN.value];

function onMainnet<T>(answer: T): T {
  return JSON.parse(
    JSON.stringify(answer).replace(/bcrt1[a-z0-9]+/gu, TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS)
  );
}

const OUTPUT = {
  address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  confirmations: 10,
  indexed: true,
  outpoint: OUTPOINT,
  sat_ranges: [SAT_RANGE],
  script_pubkey: '0014a45ed156e77d9df111dfb995409fdaa3569565b1',
  spent: false,
  transaction: COIN.txid,
  value: COIN.value,
};

const ANSWERS: Record<string, unknown> = {
  [`${ORD}/output/${OUTPOINT}`]: { ...OUTPUT, inscriptions: [INSCRIPTION_ID], runes: {} },
  [`${CAT21_ORD}/output/${OUTPOINT}`]: { ...OUTPUT, cats: [], runes: null },
  [`${ORD}/inscription/${INSCRIPTION_ID}`]: {
    ...onMainnet(RECORDED_INSCRIPTION),
    satpoint: null,
    sat: null,
  },
};

test.describe('CAT-21 mint confirm dialog at the popup width', () => {
  test.fixme('a refusal naming a full inscription id wraps inside the popup', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    await context.route('**/v1/utxos/**', route =>
      route.fulfill({
        json: route.request().url().includes('wpkh(')
          ? [
              {
                txid: COIN.txid,
                vout: COIN.vout,
                value: String(COIN.value),
                height: 900_000,
                address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
                path: "m/84'/0'/0'/0/0",
              },
            ]
          : [],
      })
    );
    for (const host of [ORD, CAT21_ORD]) {
      await context.route(`${host}/**`, route => {
        const answer = ANSWERS[decodeURIComponent(route.request().url())];
        return answer === undefined ? route.fallback() : route.fulfill({ json: answer });
      });
    }

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    const requestId = 'e2e-mint-landing-overflow';
    await page.evaluate(
      async ({ id, recipient }) => {
        await chrome.storage.session.set({
          [`cat21-request-${id}`]: {
            intent: { recipient, feeRate: 5, mode: 'manual' },
            transport: 'popup',
          },
        });
      },
      { id: requestId, recipient: TEST_ACCOUNT_2_TAPROOT_ADDRESS }
    );
    await page.setViewportSize({ width: POPUP_WIDTH, height: 900 });
    await page.goto(
      `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
    );

    const refusal = page.getByTestId('cat21-funding-notice-unavailable');
    await expect(refusal).toContainText(INSCRIPTION_ID);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    const widths = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(widths.viewport).toBe(POPUP_WIDTH);
    expect(widths.document).toBeLessThanOrEqual(widths.viewport);
    expect(widths.body).toBeLessThanOrEqual(widths.viewport);
  });
});
