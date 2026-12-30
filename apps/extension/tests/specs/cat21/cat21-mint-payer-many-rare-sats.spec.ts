import { type BrowserContext, type Page, expect } from '@playwright/test';
import { storedWalletId } from '@tests/stored-wallet-id';
import fs from 'node:fs';
import path from 'node:path';
import { NBSP } from 'ordpool-sdk/core';
import { builtCoinAnswers, routesForCoinAnswers } from 'ordpool-sdk/testing';

import { BITCOIN_API_BASE_URL_MAINNET } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '../../mocks/constants';
import { mockEsploraAddressCoins } from '../../mocks/mock-utxos';

/**
 * A coin that would pay for a mint and carries the first sats of many blocks. Up to 1 000 the
 * scan lists every one, and a person can confirm what leaves. With more nobody can say what
 * leaves: the dialog tells that, offers no box, and another coin has to pay.
 */

const dir = process.env.CAT21_UX_CAPTURE_DIR ?? 'test-results/ux-capture';
const CLEAN = { txid: 'c1'.repeat(32), vout: 0, value: 90_000 };
const RARE = { txid: 'a7'.repeat(32), vout: 0, value: 100_000 };
/** Common sats, inside one block's subsidy. */
const COMMON_SAT = 1_953_000_000_001_000;
const SUBSIDY = 5_000_000_000;

type Coin = typeof CLEAN;

function outpointOf({ txid, vout }: Coin) {
  return `${txid}:${vout}`;
}

/** Both indexes' answers for a coin that carries `rareSats` first sats of a block, from its second sat on. */
function answersFor(coin: Coin, rareSats: number) {
  const built = builtCoinAnswers({
    outpoint: outpointOf(coin),
    value: coin.value,
    firstSat: COMMON_SAT,
  });
  const satRanges = [
    [COMMON_SAT, COMMON_SAT + 1],
    ...Array.from({ length: rareSats }, (_, i) => [(i + 2) * SUBSIDY, (i + 2) * SUBSIDY + 1]),
    [COMMON_SAT + 1, COMMON_SAT + coin.value - rareSats],
  ];
  const answers = {
    ...built,
    ord: { ...built.ord, sat_ranges: satRanges },
    cat21Ord: { ...built.cat21Ord, sat_ranges: satRanges },
  };
  // The captures the answers are built from come from regtest; the scan
  // refuses an address of another network.
  const onMainnet: typeof answers = JSON.parse(
    JSON.stringify(answers).replace(/bcrt1[a-z0-9]+/gu, TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS)
  );
  return routesForCoinAnswers(onMainnet, {
    ordApiUrl: 'https://ord.ordpool.space',
    cat21OrdApiUrl: 'https://ord.cat21.space',
    esploraApiUrl: BITCOIN_API_BASE_URL_MAINNET,
  });
}

/** The account's two coins: a plain one, and one with `rareSats` rare sats. */
async function serveCoins(context: BrowserContext, rareSats: number) {
  await mockEsploraAddressCoins(
    context,
    [CLEAN, RARE].map(coin => ({
      ...coin,
      height: 900_000,
      address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
    }))
  );
  const answers = { ...answersFor(CLEAN, 0), ...answersFor(RARE, rareSats) };
  for (const routed of [
    'https://ord.ordpool.space/**',
    'https://ord.cat21.space/**',
    `${BITCOIN_API_BASE_URL_MAINNET}/tx/*/outspend/**`,
  ]) {
    await context.route(routed, route => {
      const answer = answers[decodeURIComponent(route.request().url())];
      return answer === undefined ? route.fallback() : route.fulfill({ json: answer });
    });
  }
}

/** The dialog of a mint to somebody else, as a request of the wallet opens it. */
async function openMint(page: Page, extensionId: string) {
  const id = 'e2e-mint-payer-many-rare-sats';
  await page.evaluate(
    async ({ key, recipient, walletId }) => {
      await chrome.storage.session.set({
        [key]: {
          walletId,
          intent: { recipient, feeRate: 5, mode: 'manual' },
          transport: 'popup',
        },
      });
    },
    {
      key: `cat21-request-${id}`,
      recipient: TEST_ACCOUNT_2_TAPROOT_ADDRESS,
      walletId: await storedWalletId(page),
    }
  );
  await page.goto(
    `chrome-extension://${extensionId}/popup.html#/cat21-mint-confirm?cat21RequestId=${id}`
  );
}

/** Pictures at both widths; nothing runs past the popup's edge. */
async function shoot(page: Page, name: string) {
  fs.mkdirSync(dir, { recursive: true });
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const file = path.join(dir, `${name}-${width}.png`);
    await page.screenshot({ path: file, animations: 'disabled', fullPage: true });
    const widest = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(widest).toBeLessThanOrEqual(width);
  }
}

function cardOf(page: Page, coin: Coin) {
  return page.locator(
    `[data-testid="cat21-funding-picker-row"][data-outpoint="${outpointOf(coin)}"]`
  );
}

/** The dialog after the person picked the coin with the rare sats. */
async function pickRareCoin(page: Page) {
  await page.setViewportSize({ width: 390, height: 900 });
  // The first read of the coin set may wait for the next window of the client's limiter.
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId('cat21-cost-details-toggle').click();
  await page.getByTestId('cat21-cost-change-coin').click();
  await cardOf(page, RARE).getByTestId('cat21-funding-picker-pick').click();
}

test('a coin with 1 001 rare sats does not pay for a mint, and the dialog says why', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  await serveCoins(context, 1_001);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openMint(page, extensionId);
  await pickRareCoin(page);

  const reason = page.getByTestId('cat21-funding-notice-reason');
  // The picture shows what the dialog says once the pick has been checked, whatever it is.
  await expect(reason).toBeVisible({ timeout: 20_000 });
  await shoot(page, 'mint-payer-1001-rare-sats');
  await expect(reason).toHaveText(
    `The coin paying for this mint carries more than 1${NBSP}000${NBSP}rare${NBSP}sats, some of which can leave your wallet with this transaction. Pick another coin.`
  );
  await expect(page.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
  await expect(cardOf(page, RARE)).toBeVisible();
  await expect(cardOf(page, RARE)).toContainText(/more than\s1\s000\srare\ssats/iu);
  await expect(page.getByTestId('cat21-funding-picker-landing-refusal')).toHaveCount(0);

  await cardOf(page, CLEAN).getByTestId('cat21-funding-picker-pick').click();
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled({ timeout: 20_000 });
  await expect(reason).toHaveCount(0);
});

test('a coin with exactly 1 000 rare sats pays for a mint once the person confirms it', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  await serveCoins(context, 1_000);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await openMint(page, extensionId);
  await pickRareCoin(page);

  const box = page.getByTestId('cat21-asset-consent-checkbox');
  await expect(box).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
  await shoot(page, 'mint-payer-1000-rare-sats');
  await box.click();
  await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
});
