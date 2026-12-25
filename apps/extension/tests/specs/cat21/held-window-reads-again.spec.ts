import { type BrowserContext, type Page, expect } from '@playwright/test';
import {
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';
import { requestReady } from '../../fixtures/request-ready';

/**
 * A window that holds its button for want of funds, after a failed read or over
 * a coin that is not checked yet, reads that part again every 15 seconds. It
 * says why it waits the whole time, and opens by itself with the answer.
 */
type Coins = Parameters<typeof mockPlainSendAccount>[1];

const MINT_RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
/** Two repeats and the reads they start. */
const BY_ITSELF = { timeout: 45_000 };

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

async function capture(page: Page, name: string) {
  fs.mkdirSync(outDir, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(outDir, `${name}.png`), animations: 'disabled' });
}

/** What the network does with the reads of the account and of its coins' content. */
interface Network {
  coinReadsFail: boolean;
  /** The ords do not know this coin yet. */
  unknownCoin: string | null;
  /** Every content read, by outpoint. */
  contentReads: string[];
}

async function routeNetwork(context: BrowserContext): Promise<Network> {
  const network: Network = { coinReadsFail: false, unknownCoin: null, contentReads: [] };
  await context.route('**/api/address/**', route =>
    network.coinReadsFail
      ? route.fulfill({ status: 503, body: 'Service Unavailable' })
      : route.fallback()
  );
  await context.route(
    url => url.hostname === 'ord.ordpool.space' && url.pathname.startsWith('/output/'),
    route => {
      const outpoint = decodeURIComponent(new URL(route.request().url()).pathname.slice(8));
      network.contentReads.push(outpoint);
      return outpoint === network.unknownCoin
        ? route.fulfill({ status: 404, body: 'unknown output' })
        : route.fallback();
    }
  );
  return network;
}

function outpointOf({ txid, vout }: Coins[number]) {
  return `${txid}:${vout}`;
}

async function openMintDialog(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  await page.getByTestId('cat21-mint-form').waitFor();
  await page.locator('[name="recipient"]').fill(MINT_RECIPIENT);
  await page.locator('[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-mint-form-submit').click();
  return page.getByTestId('cat21-confirmation-approve');
}

let coins: Coins;
let network: Network;

test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
  test.setTimeout(180_000);
  coins = [];
  await mockPlainSendAccount(context, coins);
  network = await routeNetwork(context);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
});

test('the send form after a read of the coins that failed', async ({ page, extensionId }) => {
  await page.goto(`chrome-extension://${extensionId}/index.html#/send/btc`);
  const submit = page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn);
  await expect(submit).toHaveText('No bitcoin to spend', requestReady);

  network.coinReadsFail = true;
  const reason = page.getByTestId(SendCryptoAssetSelectors.BtcBalanceUnknown);
  await expect(reason).toBeVisible(BY_ITSELF);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(submit).toBeDisabled();
  await capture(page, 'send-form-coins-unread');

  coins.push(paymentCoin('aa', 100_000));
  network.coinReadsFail = false;
  await expect(submit).toBeEnabled(BY_ITSELF);
  await expect(submit).toHaveText('Continue');
  await expect(reason).toHaveCount(0);
});

test("a site's send request after a read of the coins that failed", async ({ context, page }) => {
  const { popup, approve, close, seeToEnd } = await openSendRequest(context, page, 70_000);
  await expect(popup.getByText('Available balance insufficient')).toBeVisible(requestReady);

  network.coinReadsFail = true;
  const reason = popup.getByTestId(SendCryptoAssetSelectors.PlainSendChecking);
  await expect(reason).toContainText('could not read this account’s coins', BY_ITSELF);
  await expect(popup.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(approve).toHaveCount(0);
  await capture(popup, 'site-request-coins-unread');

  coins.push(paymentCoin('aa', 100_000));
  network.coinReadsFail = false;
  await expect(approve).toBeVisible(BY_ITSELF);
  await seeToEnd();
  await expect(approve).toBeEnabled(BY_ITSELF);
  await close();
});

test("a site's send request with a new coin the index does not know yet", async ({
  context,
  page,
}) => {
  const small = paymentCoin('a1', 5_000);
  const fresh = paymentCoin('aa', 100_000);
  coins.push(small);
  const { popup, approve, close, seeToEnd } = await openSendRequest(context, page, 70_000);
  await expect(popup.getByText('Available balance insufficient')).toBeVisible(requestReady);

  network.unknownCoin = outpointOf(fresh);
  coins.push(fresh);
  await expect(popup.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOut)).toBeVisible(BY_ITSELF);
  await expect(popup.getByTestId(SendCryptoAssetSelectors.PlainSendKeptOutRetry)).toBeVisible();
  await expect(approve).toHaveCount(0);
  await capture(popup, 'site-request-coin-unchecked');

  network.unknownCoin = null;
  await expect(approve).toBeVisible(BY_ITSELF);
  await seeToEnd();
  await expect(approve).toBeEnabled(BY_ITSELF);
  // The coin whose answer is in is not asked about again.
  expect(network.contentReads.filter(read => read === outpointOf(small))).toHaveLength(1);
  await close();
});

test('a mint with a new coin the index does not know yet', async ({ page, extensionId }) => {
  const approve = await openMintDialog(page, extensionId);
  await expect(page.getByTestId('cat21-funding-notice-insufficient')).toBeVisible(requestReady);

  const fresh = paymentCoin('aa', 100_000);
  network.unknownCoin = outpointOf(fresh);
  coins.push(fresh);
  const reason = page.getByText('What these coins carry could not be checked');
  await expect(reason).toBeVisible(BY_ITSELF);
  await expect(approve).toBeDisabled();
  await capture(page, 'mint-coin-unchecked');

  network.unknownCoin = null;
  await expect(approve).toBeEnabled(BY_ITSELF);
  await expect(reason).toHaveCount(0);
});

test('a mint whose funds are found by a read the next one fails after', async ({
  context,
  page,
  extensionId,
}) => {
  const approve = await openMintDialog(page, extensionId);
  await expect(page.getByTestId('cat21-funding-notice-insufficient')).toBeVisible(requestReady);

  const fresh = paymentCoin('aa', 100_000);
  let answers = 0;
  await context.route(`**/api/address/${fresh.address}/utxo`, route => {
    if (coins.length > 0) answers += 1;
    if (answers === 2) network.coinReadsFail = true;
    return route.fallback();
  });
  coins.push(fresh);
  const reason = page.getByTestId('cat21-funding-notice-unavailable');
  await expect(reason).toBeVisible(BY_ITSELF);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(approve).toBeDisabled();
  await capture(page, 'mint-coins-unread');

  network.coinReadsFail = false;
  await expect(approve).toBeEnabled(BY_ITSELF);
  await expect(reason).toHaveCount(0);
});
