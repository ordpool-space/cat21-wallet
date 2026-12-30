import { type Locator, type Page, expect } from '@playwright/test';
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
import { amountsIn, amountsNamedIn } from '@tests/unit/amounts-in';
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
  /** Every amount a place named while the balance was shown, collected as the test goes. */
  named: Set<string>;
  isHidden: boolean;
}

interface Picture {
  name: string;
  /** Every place that names the balance; the first one is scrolled into view. */
  places: [Locator, ...Locator[]];
  height: number;
}

/**
 * Pictures of the page at every width. Each place has the balance if it is shown. If it is
 * hidden, each has the stars, and nothing a place named before is anywhere on the page. The
 * places are looked at one by one, because Home stays behind a dialog with amounts of its own.
 */
async function capture(
  page: Page,
  { name, places, height }: Picture,
  { amounts, named, isHidden }: Balance
) {
  async function check() {
    for (const place of places) {
      await expect(place).toBeVisible();
      if (isHidden) {
        await expect(place).toContainText('***');
        continue;
      }
      await expect
        .poll(async () => amountsIn([await place.innerText()], amounts), `the amount in ${name}`)
        .not.toEqual([]);
      const namedHere = amountsNamedIn(await place.innerText());
      expect(namedHere, `the amounts ${name} names`).not.toEqual([]);
      namedHere.forEach(amount => named.add(amount));
    }
    if (isHidden) expect(await amountsOn(page, [...new Set([...amounts, ...named])])).toEqual([]);
  }
  fs.mkdirSync(outDir, { recursive: true });
  // The end of the entrance animations.
  await page.addStyleTag({ content: '* { opacity: 1 !important }' });
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height });
    await check();
    await places[0].scrollIntoViewIfNeeded();
    const file = path.join(outDir, `${name}-${isHidden ? 'hidden' : 'shown'}-${width}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    await check();
  }
}

const dollarsAboveZero = /\$(?!0\.00)[\d,]+\.\d{2}/u;

/** The dollars `place` names, as the search takes them. */
async function dollarsIn(place: Locator) {
  await expect(place).toContainText(dollarsAboveZero, requestReady);
  const [dollars = ''] = dollarsAboveZero.exec(await place.innerText()) ?? [];
  expect(dollars).not.toBe('');
  return String(Number(dollars.replace(/[$,]/gu, '')));
}

/** The dollars Home names for the whole account. */
async function dollarsOnHome(page: Page) {
  return dollarsIn(page.getByTestId(SharedComponentsSelectors.AccountCardBalanceDollars));
}

/**
 * Hides the balance Home shows. After a reload that balance is read anew, behind the wallet's
 * limiter for address requests, which the scan of the account's addresses can hold for seconds.
 */
async function hideAmounts(page: Page) {
  await dollarsOnHome(page);
  await page.getByTestId(SettingsSelectors.SettingsMenuBtn).click();
  await page.getByTestId(SettingsSelectors.TogglePrivacy).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(SettingsSelectors.TogglePrivacy)).toHaveCount(0);
  await expect(page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText)).toHaveText(
    '***'
  );
}

test.setTimeout(240_000);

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

  const home: [Locator, ...Locator[]] = [
    page.getByTestId(SharedComponentsSelectors.AccountCardBalanceText),
    page.getByTestId(HomePageSelectors.AvailableBalance),
    row,
  ];
  const overview = page.getByTestId(TokenDetailsSelectors.TokenOverviewAmount);
  const bitcoinPage: [Locator, ...Locator[]] = [
    overview,
    page.getByTestId(TokenDetailsSelectors.TokenOverviewFiatAmount),
    page.getByRole('button').filter({ hasText: /^Native Segwit/u }),
  ];

  const named = new Set<string>();
  let accountDollars = '';
  for (const isHidden of [false, true]) {
    if (isHidden) await hideAmounts(page);
    const balance = { amounts, named, isHidden };
    await capture(page, { name: 'hide-amounts-home', places: home, height: 760 }, balance);

    // The list names each account in bitcoin, with the dollars below.
    await page.getByTestId(SettingsSelectors.SigningAccountCard).click();
    const account = page.getByTestId(
      SettingsSelectors.SwitchAccountItemIndex.replace('[index]', '0')
    );
    if (!isHidden) accountDollars = await dollarsIn(account);
    await expect(account).toContainText(isHidden ? '***' : '0.05100000 BTC', requestReady);
    // Shown, the item has to name exactly these amounts; hidden, no amount is on the page.
    await capture(
      page,
      { name: 'hide-amounts-accounts', places: [account], height: 760 },
      { ...balance, amounts: isHidden ? amounts : ['0.051', accountDollars] }
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await row.click();
    await expect(overview).toHaveText(isHidden ? '***' : '0.05100000 BTC', requestReady);
    await expect(page.getByTestId(TokenDetailsSelectors.TokenDetailsPrice)).toContainText('$');
    // Tall enough for the balance of each address type, which stands below the price.
    await capture(
      page,
      { name: 'hide-amounts-bitcoin-page', places: bitcoinPage, height: 1400 },
      balance
    );
    await page.getByTestId(TokenDetailsSelectors.TokenDetailsBackButton).click();
    await expect(row).toBeVisible();

    await homePage.goToSendFromTransfer();
    const choice = page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage);
    const bitcoin = choice.getByTestId(CoreAssetSelectors.BtcAsset);
    await expect(bitcoin).toBeVisible(requestReady);
    await capture(
      page,
      { name: 'hide-amounts-choose-asset', places: [bitcoin], height: 760 },
      balance
    );
    await bitcoin.click();
    await expect(page.getByTestId(SendCryptoAssetSelectors.SendForm)).toBeVisible(requestReady);
    await expect(page.getByTestId(SendCryptoAssetSelectors.PreviewSendTxBtn)).toHaveText(
      'Continue',
      requestReady
    );
    const available = page.getByText('Available balance', { exact: true }).locator('../..');
    await capture(
      page,
      { name: 'hide-amounts-send-form', places: [available], height: 760 },
      balance
    );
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
  const named = new Set<string>();
  for (const isHidden of [false, true]) {
    if (isHidden) await hideAmounts(page);
    await homePage.clickActivityTab();
    await page.getByText('Increase fee', { exact: true }).click(requestReady);
    const line = page.getByRole('dialog').getByText(/^Balance:/u);
    await expect(line).toHaveText(isHidden ? 'Balance: ***' : /^Balance: \d/u, requestReady);
    await expect(page.getByTestId('increase-fee-new-fee')).toContainText(/New fee: \d/u);
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).not.toHaveValue('');
    if (!isHidden) {
      await dollarsIn(line);
      amounts.push(...amountsNamedIn(await line.innerText()));
      expect(amounts).toHaveLength(2);
    }
    await capture(
      page,
      { name: 'hide-amounts-increase-fee', places: [line], height: 760 },
      { amounts, named, isHidden }
    );
    await waitForOpenRequests(page, []);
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
  const named = new Set<string>();
  await waitForOpenRequests(page, []);

  for (const isHidden of [false, true]) {
    if (isHidden) {
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await hideAmounts(page);
      await waitForOpenRequests(page, []);
    }
    const { popup, approve, close } = await openSendRequest(context, page, 31_000);
    await expect(approve).toBeVisible(requestReady);
    expect(await amountsOn(popup, ['31000'])).toEqual(['31000']);
    const account = popup.locator('section').filter({ hasText: 'With account' });
    // The balance has dollars once the price is read, which waits behind no limiter.
    await waitForOpenRequests(popup, []);
    if (!isHidden) await expect(account).toContainText(dollarsAboveZero, requestReady);
    await capture(
      popup,
      { name: 'hide-amounts-send-request', places: [account], height: 760 },
      { amounts, named, isHidden }
    );
    await close();
  }
});
