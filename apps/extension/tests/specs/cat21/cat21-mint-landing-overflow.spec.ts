import { expect } from '@playwright/test';
import { storedWalletId } from '@tests/stored-wallet-id';
import { keepNumbersOnOneLine, rareSatGroupInSentence, rareSatInSentence } from 'ordpool-sdk/core';
import { inscribedAt0CoinAnswers, routesForCoinAnswers } from 'ordpool-sdk/testing';

import { BITCOIN_API_BASE_URL_MAINNET } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '../../mocks/constants';
import { mockEsploraAddressCoins } from '../../mocks/mock-utxos';

/**
 * The confirm dialog never grows wider than the popup. A statement with a
 * checkbox names the recipient's full address, and the list above it the full
 * 64-character inscription id, so they only fit where the dialog lets a long
 * word break.
 *
 * The state is a mint to another address whose only coin carries an ord
 * inscription on its first sat, where the new cat lands: the SDK asks for a
 * confirmation, and its statement names the inscription in short and the
 * recipient in full. The coin set, both indexes' answers and whether the coin is spent are routed. The answers are the
 * SDK's recorded ones (`inscribedAt0CoinAnswers`, regtest), with the regtest
 * addresses moved to the test account's mainnet address (the scan refuses an
 * address of another network).
 */

const ORD = 'https://ord.ordpool.space';
const CAT21_ORD = 'https://ord.cat21.space';
const POPUP_WIDTH = 390;

const RECORDED = onMainnet(inscribedAt0CoinAnswers());
const [INSCRIPTION_ID] = Object.keys(RECORDED.ordInscriptions);
if (!INSCRIPTION_ID) throw new Error('the recorded coin has no inscription');
const INSCRIPTION_IN_SHORT = `${INSCRIPTION_ID.slice(0, 8)}…${INSCRIPTION_ID.slice(-8)}`;
const [COIN_TXID, COIN_VOUT] = RECORDED.outpoint.split(':');
const COIN_VALUE = RECORDED.ord.value;
if (typeof COIN_VALUE !== 'number') throw new Error('the recorded coin has no value');
const ANSWERS = routesForCoinAnswers(RECORDED, {
  ordApiUrl: ORD,
  cat21OrdApiUrl: CAT21_ORD,
  esploraApiUrl: BITCOIN_API_BASE_URL_MAINNET,
});

/**
 * The coin's first sat, from the recorded answer. On mainnet each of the first
 * 210 000 blocks mints 5 000 000 000 sats (the 50 BTC subsidy), so a sat that
 * divides by it is the first sat of block `sat / 5 000 000 000`: uncommon.
 */
const FIRST_EPOCH_SATS_PER_BLOCK = 5_000_000_000;
const FIRST_SAT = firstSatOf(RECORDED.ord.sat_ranges);
if (FIRST_SAT % FIRST_EPOCH_SATS_PER_BLOCK !== 0)
  throw new Error('the recorded coin opens on no block’s first sat');
const LANDING_RARE_SAT = rareSatInSentence({
  sat: String(FIRST_SAT),
  block: FIRST_SAT / FIRST_EPOCH_SATS_PER_BLOCK,
  kind: 'uncommon',
});

/** The first sat of ord's `sat_ranges` answer (`[[start, end], …]`). */
function firstSatOf(satRanges: unknown): number {
  const first = Array.isArray(satRanges) ? satRanges[0] : null;
  const start = Array.isArray(first) ? first[0] : null;
  if (typeof start !== 'number') throw new Error('the recorded coin has no sat ranges');
  return start;
}

function onMainnet<T>(answer: T): T {
  return JSON.parse(
    JSON.stringify(answer).replace(/bcrt1[a-z0-9]+/gu, TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS)
  );
}

test.describe('CAT-21 mint confirm dialog at the popup width', () => {
  test('a statement naming a full address, and the full inscription id above it, wrap inside the popup', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    // The account's coin: the wallet finds it at its native segwit receive
    // address on the Esplora address routes; every other address is unused.
    await mockEsploraAddressCoins(context, [
      {
        txid: COIN_TXID,
        vout: Number(COIN_VOUT),
        value: COIN_VALUE,
        height: 900_000,
        address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
      },
    ]);
    for (const routed of [
      `${ORD}/**`,
      `${CAT21_ORD}/**`,
      `${BITCOIN_API_BASE_URL_MAINNET}/tx/${COIN_TXID}/outspend/**`,
    ]) {
      await context.route(routed, route => {
        const answer = ANSWERS[decodeURIComponent(route.request().url())];
        return answer === undefined ? route.fallback() : route.fulfill({ json: answer });
      });
    }

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    const requestId = 'e2e-mint-landing-overflow';
    await page.evaluate(
      async ({ id, recipient, walletId }) => {
        await chrome.storage.session.set({
          [`cat21-request-${id}`]: {
            walletId,
            intent: { recipient, feeRate: 5, mode: 'manual' },
            transport: 'popup',
          },
        });
      },
      {
        id: requestId,
        recipient: TEST_ACCOUNT_2_TAPROOT_ADDRESS,
        walletId: await storedWalletId(page),
      }
    );
    await page.setViewportSize({ width: POPUP_WIDTH, height: 900 });
    await page.goto(
      `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
    );

    const statement = page.getByTestId('cat21-asset-consent-statement');
    // The coin's first sat is also a block's first sat, so the SDK names it
    // too. The sat at offset 5 goes to the recipient as well: a Paliblock and a
    // 2D palindrome (the order the scan lists them), named once.
    // The kinds below hold for block 1's first sats; the recorded coin opens there.
    expect(FIRST_SAT / FIRST_EPOCH_SATS_PER_BLOCK).toBe(1);
    const palindromeSat = rareSatGroupInSentence([
      {
        sat: String(FIRST_SAT + 5),
        block: FIRST_SAT / FIRST_EPOCH_SATS_PER_BLOCK,
        kind: 'paliblock',
      },
      {
        sat: String(FIRST_SAT + 5),
        block: FIRST_SAT / FIRST_EPOCH_SATS_PER_BLOCK,
        kind: 'palindrome-2d',
      },
    ]);
    // A cold address scan of the test account asks more address lookups than
    // one window of the client's limiter allows (`esploraAddressLimiter`), so
    // the coin set arrives after the next window; 20 s as the lane's other
    // first reads of the coin set (`cat21-balance-unknown.spec.ts`).
    await expect(statement).toHaveText(
      [
        keepNumbersOnOneLine(
          `I know that Inscription ${INSCRIPTION_IN_SHORT} goes to the recipient (${TEST_ACCOUNT_2_TAPROOT_ADDRESS}), together with the new cat on its sat.`
        ),
        keepNumbersOnOneLine(
          `I know that ${LANDING_RARE_SAT} goes to the recipient (${TEST_ACCOUNT_2_TAPROOT_ADDRESS}), together with the new cat on its sat.`
        ),
        keepNumbersOnOneLine(
          `I know that ${palindromeSat} goes to the recipient (${TEST_ACCOUNT_2_TAPROOT_ADDRESS}).`
        ),
      ],
      { timeout: 20_000 }
    );
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    const inFull = page.getByTestId('cat21-asset-consent-count-row');
    await expect(inFull).toBeHidden();
    await page.getByTestId('cat21-asset-consent-count-label').click();
    await expect(inFull).toBeVisible();
    await expect(inFull).toHaveText(`Inscription ${INSCRIPTION_ID}`);
    const widths = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(widths.viewport).toBe(POPUP_WIDTH);
    expect(widths.document).toBeLessThanOrEqual(widths.viewport);
    expect(widths.body).toBeLessThanOrEqual(widths.viewport);
    // Each statement and the sentence above them wrap inside their own box
    // and inside the popup: no text runs past its element, and no element
    // runs past the popup's edge, even where an ancestor clips it, the full id
    // and address included.
    for (const testId of [
      'cat21-asset-consent-statement',
      'cat21-mint-landing-message',
      'cat21-asset-consent-count-row',
    ]) {
      const boxes = await page.getByTestId(testId).evaluateAll(nodes =>
        nodes.map(node => ({
          scroll: node.scrollWidth,
          client: node.clientWidth,
          left: node.getBoundingClientRect().left,
          right: node.getBoundingClientRect().right,
        }))
      );
      expect(boxes.length, testId).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box.scroll, testId).toBeLessThanOrEqual(box.client);
        expect(box.left, testId).toBeGreaterThanOrEqual(0);
        expect(box.right, testId).toBeLessThanOrEqual(POPUP_WIDTH);
      }
    }
  });
});
