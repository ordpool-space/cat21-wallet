import { type BrowserContext, type Page, expect } from '@playwright/test';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import { CAT_NUMBER, mockCatRecord, stashAcceptedBid } from '@tests/mocks/mock-accepted-bid';
import {
  RECIPIENT,
  catCoin,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

async function capture(page: Page, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled' });
}

type Cat = ReturnType<typeof catCoin>;

/** An account with a cat whose coin the ords know only once `isCoinKnown` is set. */
async function mockAccountWithCat(context: BrowserContext) {
  const cat = catCoin('c4', TEST_ACCOUNT_1_TAPROOT_ADDRESS);
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000), cat]);
  const answers = { isCoinKnown: false };
  await context.route(
    url =>
      /^ord\.(cat21|ordpool)\.space$/u.test(url.hostname) &&
      decodeURIComponent(url.pathname) === `/output/${cat.txid}:${cat.vout}`,
    route =>
      answers.isCoinKnown
        ? route.fallback()
        : route.fulfill({ status: 404, body: 'unknown output' })
  );
  await mockCatRecord(context, cat);
  return { cat, answers };
}

async function openTransfer(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-transfer`);
  await page.locator('[name="catNumber"]').fill(String(CAT_NUMBER));
  await page.locator('[name="recipient"]').fill(RECIPIENT);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-transfer-form-submit').click();
}

async function openAcceptedBid(page: Page, extensionId: string, cat: Cat) {
  const confirmPage = await stashAcceptedBid(page, 'read-again', cat);
  await page.goto(`chrome-extension://${extensionId}/index.html#${confirmPage}`);
}

/** The confirm window reads the cat's coin again when the person asks it to. */
for (const { name, open } of [
  { name: 'transfer', open: openTransfer },
  { name: 'accepted-bid', open: openAcceptedBid },
]) {
  test(`"Try again" reads the cat's coin and takes the tick away: ${name}`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(120_000);
    const { cat, answers } = await mockAccountWithCat(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await open(page, extensionId, cat);

    const approve = page.getByTestId('cat21-confirmation-approve');
    const box = page.getByTestId('cat21-asset-consent-checkbox');
    const tryAgain = page.getByTestId('cat21-cat-unit-try-again');
    await expect(tryAgain).toBeVisible(requestReady);
    // A transfer pays its fee from the wallet's coins. The box comes once they are read, and the
    // read waits for its turn behind the address scan of the sign-in.
    await expect(page.getByTestId('cat21-funding-notice-checking')).toHaveCount(0, requestReady);
    await expect(box).not.toBeChecked();
    await capture(page, `${name}-coin-not-checked`);
    await box.click();
    await expect(approve).toBeEnabled(requestReady);

    await tryAgain.click();
    await expect(box).not.toBeChecked(requestReady);
    await expect(approve).toBeDisabled();

    answers.isCoinKnown = true;
    await tryAgain.click();
    await expect(page.getByTestId('cat21-cat-unit-moves')).toBeVisible(requestReady);
    await expect(box).toHaveCount(0);
    await expect(approve).toBeEnabled(requestReady);
    await capture(page, `${name}-coin-read-again`);
  });
}
