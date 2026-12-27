import { type Page, expect } from '@playwright/test';
import { mockPlainSendAccount } from '@tests/mocks/mock-plain-send-account';
import { storedWalletId } from '@tests/stored-wallet-id';
import { countedCoin } from '@tests/unit/counted-coin';
import fs from 'node:fs';
import path from 'node:path';
import { routesForCoinAnswers } from 'ordpool-sdk/testing';

import { BITCOIN_API_BASE_URL_MAINNET } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_2_TAPROOT_ADDRESS,
} from '../../mocks/constants';

/**
 * A mint to another address whose only coin carries hundreds of inscriptions
 * on its first sat, where the new cat lands. The window counts them, lists them
 * on a click, and asks for a confirmation below the list. The list has a scroll
 * area of its own, so the buttons stay within reach at every width.
 */
const ORD = 'https://ord.ordpool.space';
const CAT21_ORD = 'https://ord.cat21.space';
const WIDTHS = [390, 1280];

const COIN = countedCoin(TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS);
const ANSWERS = routesForCoinAnswers(COIN.answers, {
  ordApiUrl: ORD,
  cat21OrdApiUrl: CAT21_ORD,
  esploraApiUrl: BITCOIN_API_BASE_URL_MAINNET,
});

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

async function capture(page: Page, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    fullPage: true,
    animations: 'disabled',
  });
}

/** Nothing in the window is wider than the window itself. */
async function expectFits(page: Page, width: number) {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(width);
  expect(widths.body).toBeLessThanOrEqual(width);
}

test('a coin with hundreds of inscriptions is counted, listed and confirmed', async ({
  context,
  page,
  extensionId,
  onboardingPage,
}) => {
  test.setTimeout(180_000);
  await mockPlainSendAccount(context, [
    {
      txid: COIN.txid,
      vout: COIN.vout,
      value: COIN.value,
      height: 850_000,
      address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
      inscribed: true,
    },
  ]);
  for (const host of [ORD, CAT21_ORD, `${BITCOIN_API_BASE_URL_MAINNET}/tx/${COIN.txid}/outspend`]) {
    await context.route(`${host}/**`, route => {
      const answer = ANSWERS[decodeURIComponent(route.request().url())];
      return answer === undefined ? route.fallback() : route.fulfill({ json: answer });
    });
  }

  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const requestId = 'e2e-counted-assets';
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
  await page.goto(
    `chrome-extension://${extensionId}/action-popup.html#/cat21-mint-confirm?cat21RequestId=${requestId}`
  );

  const approve = page.getByTestId('cat21-confirmation-approve');
  const pick = page.getByTestId('cat21-funding-picker-pick');
  // The coin is never chosen by itself: the person picks it.
  await expect(pick).toBeVisible(requestReady);
  await expect(approve).toBeDisabled();
  const onCard = page.getByTestId('cat21-funding-picker-asset');
  await expect(onCard).toHaveCount(1);
  await expect(page.getByTestId('cat21-funding-picker-asset-label')).toHaveText(COIN.countLabel);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await expectFits(page, width);
    await capture(page, `counted-coin-card-${width}`);
  }

  await pick.click();
  const box = page.getByTestId('cat21-asset-consent-checkbox');
  await expect(box).toBeVisible(requestReady);
  await expect(box).not.toBeChecked();
  await expect(approve).toBeDisabled();

  const label = page.getByTestId('cat21-asset-consent-count-label');
  const rows = page.getByTestId('cat21-asset-consent-count-rows');
  await expect(label).toHaveText(COIN.countLabel);
  await expect(rows).toBeHidden();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await expectFits(page, width);
    await capture(page, `counted-consent-closed-${width}`);
  }

  // By the keyboard, as well as by a click.
  await label.focus();
  await page.keyboard.press('Enter');
  await expect(rows).toBeVisible();
  await expect(page.getByTestId('cat21-asset-consent-count-row')).toHaveCount(
    COIN.inscriptionIds.length
  );
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await expectFits(page, width);
    const area = await rows.evaluate(node => ({
      height: node.clientHeight,
      content: node.scrollHeight,
      width: node.clientWidth,
      contentWidth: node.scrollWidth,
    }));
    expect(area.content).toBeGreaterThan(area.height);
    expect(area.height).toBeLessThanOrEqual(200);
    expect(area.contentWidth).toBeLessThanOrEqual(area.width);
    // The rows scroll inside their own area, and start at the first one again.
    const scrolled = await rows.evaluate(node => {
      node.scrollTop = node.scrollHeight;
      const reached = node.scrollTop;
      node.scrollTop = 0;
      return reached;
    });
    expect(scrolled).toBeGreaterThan(0);
    await box.scrollIntoViewIfNeeded();
    await expect(box).toBeInViewport();
    await approve.scrollIntoViewIfNeeded();
    await expect(approve).toBeInViewport();
    await capture(page, `counted-consent-open-${width}`);
  }

  await box.check();
  await expect(approve).toBeEnabled();
});
