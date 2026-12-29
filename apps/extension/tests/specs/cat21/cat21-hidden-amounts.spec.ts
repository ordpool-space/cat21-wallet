import { type Page, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { requestReady } from '@tests/fixtures/request-ready';
import {
  mockPendingBitcoinTransactions,
  mockPendingNativeSegwitBtcTx,
} from '@tests/mocks/mock-btc-txs';
import {
  PAYMENT_ADDRESS,
  coinAt,
  mockCoinContents,
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { mockTransactionReads, signedBtcTx } from '@tests/mocks/signed-btc-tx';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import { amountsIn } from '@tests/unit/amounts-in';
import fs from 'node:fs';
import path from 'node:path';

import { test } from '../../fixtures/fixtures';

/* Every page with a balance of the account, once with the amounts shown and once hidden. */

const outDir =
  process.env.CAT21_UX_CAPTURE_DIR ??
  path.join(import.meta.dirname, '../../../playwright-report/ux-capture');

// Real answer of https://api.ordpool.space, captured 2026-12-08 with curl:
// /api/v1/historical-price?currency=USD&timestamp=1796677204 at 21:41:30Z. The page of bitcoin
// asks for it.
const capturedHistoricalPrice =
  '{"prices":[{"time":1796677200,"USD":47714}],"exchangeRates":{"USDEUR":0.92,"USDGBP":0.77,"USDCAD":1.43,"USDCHF":0.86,"USDAUD":1.52,"USDJPY":161.27}}';

/** Which of `amounts` the page has anywhere: in its HTML, its text or its fields. */
async function amountsOn(page: Page, amounts: string[]) {
  const written = await page.evaluate(() => [
    document.documentElement.outerHTML,
    document.body.innerText,
    ...[...document.querySelectorAll('input, textarea')].map(field =>
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : ''
    ),
  ]);
  return amountsIn(written, amounts);
}

interface Balance {
  /** The balance of the account, in every unit a page has it in. */
  amounts: string[];
  isHidden: boolean;
}

/** Pictures of the page at every width. The page has the balance if it is shown, else nowhere. */
async function capture(page: Page, name: string, { amounts, isHidden }: Balance) {
  const [inBitcoin = ''] = amounts;
  async function check() {
    if (!isHidden) return expect.poll(() => amountsOn(page, amounts)).toContain(inBitcoin);
    await expect(page.getByText('***').filter({ visible: true }).first()).toBeVisible();
    expect(await amountsOn(page, amounts)).toEqual([]);
  }
  fs.mkdirSync(outDir, { recursive: true });
  // The end of the entrance animations.
  await page.addStyleTag({ content: '* { opacity: 1 !important }' });
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 760 });
    await check();
    const file = path.join(outDir, `${name}-${isHidden ? 'hidden' : 'shown'}-${width}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    await check();
  }
}

async function hideAmounts(page: Page) {
  await page.getByTestId(SettingsSelectors.SettingsMenuBtn).click();
  await page.getByTestId(SettingsSelectors.TogglePrivacy).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(SettingsSelectors.TogglePrivacy)).toHaveCount(0);
  await expect(page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText)).toHaveText(
    '***'
  );
}

test.setTimeout(240_000);

/** The dollars Home names for the whole account, as the search takes them. */
async function dollarsOnHome(page: Page) {
  const total = page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText);
  await expect(total).toHaveText(/^\$[\d,]+\.\d{2}$/u, requestReady);
  const dollars = Number((await total.innerText()).replace(/[$,]/gu, ''));
  expect(dollars).toBeGreaterThan(0);
  return String(dollars);
}

test('Home, the accounts, the page of bitcoin and a send hide the balance', async ({
  context,
  extensionId,
  homePage,
  onboardingPage,
  page,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 5_100_000)]);
  await context.route('**/api/v1/historical-price**', route =>
    route.fulfill({ contentType: 'application/json', body: capturedHistoricalPrice })
  );
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const row = page
    .getByTestId(HomePageSelectors.AssetList)
    .getByTestId(CoreAssetSelectors.BtcAsset);
  await expect(row).toContainText('0.051', requestReady);
  const amounts = ['0.051', '5100000', await dollarsOnHome(page)];

  for (const isHidden of [false, true]) {
    if (isHidden) await hideAmounts(page);
    const balance = { amounts, isHidden };
    await capture(page, 'hide-amounts-home', balance);

    // The list names each account in dollars alone.
    await page.getByTestId(SettingsSelectors.SigningAccountCard).click();
    await expect(
      page.getByTestId(SettingsSelectors.SwitchAccountItemIndex.replace('[index]', '0'))
    ).toContainText(isHidden ? '***' : '$');
    await capture(page, 'hide-amounts-accounts', balance);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await row.click();
    await expect(page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount)).toHaveText(
      isHidden ? '*** BTC' : '0.051 BTC',
      requestReady
    );
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsPrice)).toContainText('$');
    await capture(page, 'hide-amounts-bitcoin-page', balance);
    await page.getByTestId(TokenDetailsSelectors.TokenDetailsBackButton).click();
    await expect(row).toBeVisible();

    await homePage.goToSendFromTransfer();
    const choice = page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage);
    const bitcoin = choice.getByTestId(CoreAssetSelectors.BtcAsset);
    await expect(bitcoin).toBeVisible(requestReady);
    await capture(page, 'hide-amounts-choose-asset', balance);
    await bitcoin.click();
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible(requestReady);
    await expect(page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn)).toHaveText(
      'Continue',
      requestReady
    );
    await capture(page, 'hide-amounts-send-form', balance);
    await waitForOpenRequests(page, []);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await expect(row).toBeVisible(requestReady);
  }
  await waitForOpenRequests(page, []);
});

test('"Increase fee" hides the balance and keeps what the transaction pays', async ({
  context,
  extensionId,
  homePage,
  onboardingPage,
  page,
}) => {
  const signed = await signedBtcTx(mockPendingNativeSegwitBtcTx);
  const { tx } = signed;
  const spent = tx.vin.map(({ txid, vout, prevout }, vin) => ({
    ...coinAt(PAYMENT_ADDRESS, 'b2', prevout.value),
    txid,
    vout,
    spentBy: { txid: tx.txid, vin },
  }));
  const coins = [...spent, paymentCoin('a1', 5_100_000)];
  await mockPlainSendAccount(context, coins);
  await mockPendingBitcoinTransactions(page, [tx]);
  await mockTransactionReads(page, [signed]);
  await mockCoinContents(context, coins);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);

  const amounts: string[] = [];
  for (const isHidden of [false, true]) {
    if (isHidden) await hideAmounts(page);
    await homePage.clickActivityTab();
    await page.getByText('Increase fee', { exact: true }).click(requestReady);
    const line = page.getByRole('dialog').getByText(/^Balance:/u);
    await expect(line).toHaveText(isHidden ? 'Balance: ***' : /^Balance: \d/u, requestReady);
    await expect(page.getByTestId('increase-fee-new-fee')).toContainText(/New fee: \d/u);
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).not.toHaveValue('');
    if (!isHidden) amounts.push((await line.innerText()).replace(/[^\d.]/gu, ''));
    await capture(page, 'hide-amounts-increase-fee', { amounts, isHidden });
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await expect(page.getByTestId(HomePageSelectors.ActivityTabBtn)).toBeVisible(requestReady);
  }
  await waitForOpenRequests(page, []);
});

test('the send request of a site hides the balance and keeps its total', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 5_100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  const amounts = ['0.051', '5100000', await dollarsOnHome(page)];
  await waitForOpenRequests(page, []);

  for (const isHidden of [false, true]) {
    if (isHidden) {
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await hideAmounts(page);
      await waitForOpenRequests(page, []);
    }
    const { popup, approve, close } = await openSendRequest(context, page, 31_000);
    await expect(approve).toBeVisible(requestReady);
    expect(await amountsOn(popup, ['0.00031'])).toEqual(['0.00031']);
    await capture(popup, 'hide-amounts-send-request', { amounts, isHidden });
    await close();
  }
});
