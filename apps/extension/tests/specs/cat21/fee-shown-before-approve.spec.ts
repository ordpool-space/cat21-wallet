import { type BrowserContext, type Page, expect } from '@playwright/test';
import { TEST_ACCOUNT_1_TAPROOT_ADDRESS } from '@tests/mocks/constants';
import {
  RECIPIENT,
  catCoin,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

/**
 * A mint, a transfer and a bid in the built wallet: Approve is on only while
 * the window shows the cost with its fee. Until then the window says why, and
 * Cancel works.
 */
const CAT_NUMBER = 42;
/** Two repeats of a window that reads again, and the reads they start. */
const BY_ITSELF = { timeout: 45_000 };

/** What the network answers now. */
interface Reads {
  coins: boolean;
  /** The cat by its id, which the window reads; the form asks by number. */
  cat: boolean;
}

async function mockAccountWithCat(context: BrowserContext, catAddress: string): Promise<Reads> {
  const cat = catCoin('c4', catAddress);
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000), cat]);
  const reads: Reads = { coins: true, cat: true };
  await context.route('**/api/address/**', route =>
    reads.coins ? route.fallback() : route.fulfill({ status: 404, body: 'Not Found' })
  );
  await context.route(
    // The window reads the cat, and where it is on its coin.
    url => url.hostname === 'ord.cat21.space' && /^\/(cat|inscription)\//u.test(url.pathname),
    route => {
      const isByNumber = route.request().url().endsWith(`/cat/${CAT_NUMBER}`);
      if (!isByNumber && !reads.cat) return route.fulfill({ status: 404, body: 'Not Found' });
      return route.fulfill({
        json: {
          id: `${cat.txid}i0`,
          number: CAT_NUMBER,
          satpoint: `${cat.txid}:${cat.vout}:0`,
          address: cat.address,
          content_type: null,
          height: cat.height,
          fee: 1_000,
          weight: 500,
          value: cat.value,
          block_hash: 'ab'.repeat(32),
          timestamp: 1_720_000_000,
        },
      });
    }
  );
  // The cat is not listed.
  await context.route('**/api/v1/asks/cat/**', route =>
    route.fulfill({ status: 404, body: 'Not Found' })
  );
  return reads;
}

async function openMint(page: Page) {
  await page.getByTestId('cat21-mint-form').waitFor();
  await page.locator('[name="recipient"]').fill(TEST_ACCOUNT_1_TAPROOT_ADDRESS);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-mint-form-submit').click();
}

async function openTransfer(page: Page) {
  await page.locator('[name="catNumber"]').fill(String(CAT_NUMBER));
  await page.locator('[name="recipient"]').fill(RECIPIENT);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-transfer-form-submit').click();
}

async function openBid(page: Page) {
  const askLink = `catNumber=${CAT_NUMBER}&askPrice=50000&payTo=${RECIPIENT}`;
  await page.locator('[name="buyTarget"]').fill(askLink);
  await page.getByTestId('cat21-buy-lookup').click();
  await page.getByTestId('cat21-buy-target-ready').waitFor();
  await page.locator('[name="bidSats"]').fill('50000');
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-buy-form-submit').click();
}

const windows = [
  { name: 'a mint', path: 'cat21-mint', open: openMint, late: 'coins' },
  { name: 'a transfer', path: 'cat21-transfer', open: openTransfer, late: 'cat' },
  { name: 'a bid', path: 'cat21-buy', open: openBid, late: 'cat' },
] as const;

for (const { name, path, open, late } of windows) {
  test(`${name}: first the fee, then Approve`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    test.setTimeout(120_000);
    // The cat of a bid is the seller's.
    const catAddress = path === 'cat21-buy' ? RECIPIENT : TEST_ACCOUNT_1_TAPROOT_ADDRESS;
    const reads = await mockAccountWithCat(context, catAddress);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    reads[late] = false;
    await page.goto(`chrome-extension://${extensionId}/index.html#/${path}`);
    await open(page);

    const approve = page.getByTestId('cat21-confirmation-approve');
    const costLine = page.getByTestId('cat21-cost-line');
    await expect(page.getByTestId('cat21-funding-notice-unavailable')).toBeVisible(requestReady);
    await expect(approve).toBeDisabled();
    await expect(costLine).toHaveCount(0);
    await expect(page.getByTestId('cat21-confirmation-reject')).toBeEnabled();

    reads[late] = true;
    await expect(approve).toBeEnabled(BY_ITSELF);
    await expect(costLine).toContainText(/\d+\ssat/u);
  });
}
