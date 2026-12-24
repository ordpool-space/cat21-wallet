import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import { followRequests, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { requestReady } from '@tests/fixtures/request-ready';
import { readReview, shownBtc, textOf } from '@tests/fixtures/shown-send';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  TEST_PASSWORD,
} from '@tests/mocks/constants';
import {
  mockPendingBitcoinTransactions,
  mockPendingNativeSegwitBtcTx,
} from '@tests/mocks/mock-btc-txs';
import {
  RECIPIENT,
  catCoin,
  mockCoinContents,
  mockPlainSendAccount,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { mockMixedUtxoRequests } from '@tests/mocks/mock-utxos';
import { GlobalPage } from '@tests/page-object-models/global.page';
import { HomePage } from '@tests/page-object-models/home.page';
import type { SendPage } from '@tests/page-object-models/send.page';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { writeFile } from 'node:fs/promises';

import { test } from '../../fixtures/fixtures';

/**
 * A page of the wallet in a full tab opens again after the wallet is unlocked.
 * Every step leaves the page's text, its address, its place in the history and
 * a picture in the report, whether the test passes or not.
 */
test.setTimeout(90_000);

/** No step waits longer than this unless it names its own limit. */
test.beforeEach(({ context }) => {
  context.setDefaultTimeout(10_000);
  context.setDefaultNavigationTimeout(15_000);
});

const AMOUNT_SATS = 20_000;
const CAT_NUMBER = 42;

function walletUrl(extensionId: string, route = '') {
  return `chrome-extension://${extensionId}/index.html${route}`;
}

function passwordInput(page: Page) {
  return page.getByTestId(SettingsSelectors.EnterPasswordInput);
}

/** Keeps what the page is now, under the number and the name of the step. */
async function keepRecord(page: Page, step: string) {
  const info = test.info();
  const name = `${info.attachments.length}-${step.replaceAll(' ', '-')}`;
  const record = page.isClosed()
    ? { isClosed: true }
    : await page.evaluate(() => {
        const state: unknown = history.state;
        const isObject = typeof state === 'object' && state !== null;
        const content: unknown = isObject && 'usr' in state ? state.usr : null;
        return {
          isClosed: false,
          address: location.hash,
          historyLength: history.length,
          place: isObject && 'idx' in state ? state.idx : null,
          // The names of what the page was opened with.
          content: typeof content === 'object' && content !== null ? Object.keys(content) : [],
          text: document.body.innerText,
        };
      });
  const recordPath = info.outputPath(`${name}.json`);
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  await info.attach(name, { path: recordPath, contentType: 'application/json' });
  if (page.isClosed()) return;
  const picturePath = info.outputPath(`${name}.png`);
  await page.screenshot({ path: picturePath, animations: 'disabled' });
  await info.attach(name, { path: picturePath, contentType: 'image/png' });
}

/** Runs `check` and keeps what the page is at its end, also when it fails. */
async function checkAndRecord(page: Page, step: string, check: () => Promise<void>) {
  try {
    await check();
  } finally {
    await keepRecord(page, step);
  }
}

async function enterPassword(page: Page) {
  await passwordInput(page).fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  await expect(passwordInput(page)).toHaveCount(0, { timeout: 15_000 });
}

/** The person locks the wallet in the menu of this page and unlocks it again. */
async function lockFromMenuAndUnlock(page: Page) {
  await keepRecord(page, 'before the lock');
  await waitForOpenRequests(page, []);
  await new HomePage(page).lock();
  await checkAndRecord(page, 'locked', () => expect(passwordInput(page)).toBeVisible());
  await enterPassword(page);
}

async function openWalletWindow(context: BrowserContext, extensionId: string) {
  const other = await context.newPage();
  await other.goto(walletUrl(extensionId));
  await other.getByTestId(HomePageSelectors.HomePageContainer).waitFor();
  return other;
}

async function lockIn(other: Page) {
  await waitForOpenRequests(other, []);
  await new HomePage(other).lock();
  await expect(passwordInput(other)).toBeVisible();
}

/**
 * Another window of the wallet locks it, and this page, which stays open, is
 * loaded again. It then asks for the password or shows its `content`. The
 * person unlocks where the wallet asks: here, or else in the other window, and
 * then this page is loaded once more.
 */
async function lockFromAnotherWindowAndUnlock(page: Page, other: Page, content: Locator) {
  await keepRecord(page, 'before the lock');
  await waitForOpenRequests(page, []);
  await page.evaluate(() => {
    window.close = () => undefined;
  });
  await lockIn(other);
  await keepRecord(page, 'locked in another window');
  await page.reload();
  await checkAndRecord(page, 'locked and loaded again', () =>
    expect(passwordInput(page).or(content).first()).toBeVisible({ timeout: 15_000 })
  );
  const asksHere = await passwordInput(page).isVisible();
  test.info().annotations.push({ type: 'unlocked in', description: asksHere ? 'page' : 'other' });
  await enterPassword(asksHere ? page : other);
  if (!asksHere) await page.reload();
}

/** Opens the fee page of a send. */
async function openFeePage(page: Page, sendPage: SendPage) {
  await new HomePage(page).sendButton.click();
  await sendPage.selectBtcAndGoToSendForm();
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
  await sendPage.recipientInput.fill(RECIPIENT);
  await sendPage.amountInput.fill((AMOUNT_SATS / 1e8).toFixed(8));
  await sendPage.previewSendTxButton.click();
  await expect(highFee(sendPage)).toBeVisible();
}

function highFee(sendPage: SendPage) {
  return sendPage.feesListItem.filter({ hasText: 'High' });
}

async function openReview(sendPage: SendPage) {
  await highFee(sendPage).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
}

/** The fee page, and behind it a review of the send the person typed. */
async function expectFeePageOfTheSend(page: Page, sendPage: SendPage) {
  await checkAndRecord(page, 'unlocked', () =>
    expect(highFee(sendPage)).toBeVisible({ timeout: 15_000 })
  );
  await openReview(sendPage);
  const recipient = await textOf(sendPage.confirmationDetailsRecipient);
  expect(recipient.replaceAll(' ', '')).toBe(`To${RECIPIENT}`);
  expect((await readReview(page)).sending).toBe(shownBtc(AMOUNT_SATS));
}

test.describe('a page of a send opens again after the wallet is unlocked', () => {
  test.beforeEach(async ({ context, extensionId, onboardingPage, page, sendPage }) => {
    await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
    await page.goto(walletUrl(extensionId));
    await onboardingPage.signInWithTestAccount(extensionId);
    await openFeePage(page, sendPage);
  });

  test('the fee page', async ({ page, sendPage }) => {
    await lockFromMenuAndUnlock(page);
    await expectFeePageOfTheSend(page, sendPage);
  });

  test('the review page, at its fees', async ({ page, sendPage }) => {
    await openReview(sendPage);
    await lockFromMenuAndUnlock(page);
    await expectFeePageOfTheSend(page, sendPage);
  });

  test('the "Sent" page', async ({ context, extensionId, page, sendPage }) => {
    await openReview(sendPage);
    await sendPage.clickInfoCardButton();
    await page.waitForURL('**/sent/btc/*', { timeout: 20_000 });
    const rows = page.getByTestId(SharedComponentsSelectors.InfoCardRowValue);
    await expect(rows.filter({ hasText: shownBtc(AMOUNT_SATS) })).toBeVisible();
    const shown = await rows.allInnerTexts();

    const other = await openWalletWindow(context, extensionId);
    await lockFromAnotherWindowAndUnlock(page, other, rows);
    await checkAndRecord(page, 'unlocked', () =>
      expect(rows).toHaveText(shown, { timeout: 15_000 })
    );
    expect((await textOf(page.locator('body'))).replaceAll(' ', '')).toContain(RECIPIENT);
  });

  test('the error page', async ({ context, extensionId, page, sendPage }) => {
    await context.route(
      url => url.pathname.endsWith('/api/tx'),
      route => route.fulfill({ status: 400, body: 'min relay fee not met' })
    );
    await openReview(sendPage);
    await sendPage.clickInfoCardButton();
    await page.waitForURL('**/send/btc/error', { timeout: 20_000 });
    await expect(sendPage.broadcastErrorTitle).toBeVisible();
    // The title, the sentence below it and the reason of the error.
    const message = sendPage.broadcastErrorTitle.locator('..');
    const shown = await message.innerText();

    const other = await openWalletWindow(context, extensionId);
    await lockFromAnotherWindowAndUnlock(page, other, message);
    await checkAndRecord(page, 'unlocked', () =>
      expect(message).toHaveText(shown, { timeout: 15_000, useInnerText: true })
    );
  });
});

test('"Increase fee" opens again after the wallet is unlocked', async ({
  context,
  extensionId,
  globalPage,
  homePage,
  onboardingPage,
  page,
}) => {
  const pending = mockPendingNativeSegwitBtcTx;
  const coins = pending.vin.map(({ txid, vout, prevout }) => ({
    txid,
    vout,
    value: prevout.value,
    height: 810_200,
    address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
    inscribed: false,
  }));
  /** The pending transaction and its coins, for one window. */
  async function answerReads(target: Page) {
    await mockMixedUtxoRequests(
      target,
      coins.map(coin => ({ ...coin, value: String(coin.value), path: "m/84'/0'/0'/0/0" }))
    );
    await mockPendingBitcoinTransactions(target, [pending]);
  }
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithTestAccount(extensionId);
  await answerReads(page);
  await mockCoinContents(context, coins);

  await homePage.clickActivityTab();
  const increaseFee = page.getByText('Increase fee');
  await expect(increaseFee).toBeVisible(requestReady);
  await increaseFee.click();
  const feeInput = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
  await expect(feeInput).toBeVisible(requestReady);

  // The sheet covers the menu, so another window locks the wallet.
  const other = await context.newPage();
  await new GlobalPage(other).routeApiCalls();
  await answerReads(other);
  await other.goto(walletUrl(extensionId));
  await other.getByTestId(HomePageSelectors.HomePageContainer).waitFor();
  await lockFromAnotherWindowAndUnlock(page, other, feeInput);
  await checkAndRecord(page, 'unlocked', () => expect(feeInput).toBeVisible(requestReady));
});

test.describe('a page of a cat opens again after the wallet is unlocked', () => {
  const cat = catCoin('c4', TEST_ACCOUNT_1_TAPROOT_ADDRESS);

  test.beforeEach(async ({ context, extensionId, onboardingPage, page }) => {
    await mockPlainSendAccount(context, [paymentCoin('a1', 100_000), cat]);
    await context.route('https://ord.cat21.space/address/*', route =>
      route.fulfill({
        json: { cats: route.request().url().endsWith(cat.address) ? [`${cat.txid}i0`] : [] },
      })
    );
    await context.route(
      url => url.hostname === 'ord.cat21.space' && /^\/(cat|inscription)\//u.test(url.pathname),
      route =>
        route.fulfill({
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
        })
    );
    // The cat is not listed.
    await context.route('**/api/v1/asks/cat/**', route =>
      route.fulfill({ status: 404, body: 'Not Found' })
    );
    await page.goto(walletUrl(extensionId));
    await onboardingPage.signInWithTestAccount(extensionId);
    await page.goto(walletUrl(extensionId, '#/cat21-list'));
  });

  const forms = [
    { name: 'the send form', button: 'transfer', form: 'cat21-transfer-form' },
    { name: 'the sell form', button: 'list', form: 'cat21-create-ask-form' },
  ];
  for (const { name, button, form } of forms) {
    test(`${name}, with the cat it was opened for`, async ({ context, extensionId, page }) => {
      await page.getByTestId(`cat21-list-${button}-${cat.txid}`).click();
      const catNumber = page.getByTestId(form).locator('[name="catNumber"]');
      await expect(catNumber).toHaveValue(String(CAT_NUMBER));

      // The page has no menu, so another window locks the wallet.
      const other = await openWalletWindow(context, extensionId);
      await lockFromAnotherWindowAndUnlock(page, other, catNumber);
      await checkAndRecord(page, 'unlocked', () =>
        expect(catNumber).toHaveValue(String(CAT_NUMBER), { timeout: 15_000 })
      );
    });
  }
});

test('the way back does not lead over the password', async ({
  context,
  extensionId,
  homePage,
  onboardingPage,
  page,
}) => {
  await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(walletUrl(extensionId));
  await onboardingPage.signInWithTestAccount(extensionId);
  await homePage.sendButton.click();
  // A page with a menu that a locked wallet does not show.
  const choice = page.getByTestId(SendCryptoAssetSelectors.ChooseAssetToSendPage);
  await expect(choice).toBeVisible();

  // Each step is taken whatever the one before it showed.
  await lockFromMenuAndUnlock(page);
  await checkAndRecord(page, 'unlocked', () => expect.soft(choice).toBeVisible());
  await page.goBack();
  await checkAndRecord(page, 'one step back', () =>
    expect.soft(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible()
  );
  for (const step of ['two steps back', 'three steps back']) {
    await page.goBack();
    await checkAndRecord(page, step, () => expect.soft(passwordInput(page)).toHaveCount(0));
  }
});

const tabs = [
  { name: 'a tab at its first page', route: null },
  { name: 'a tab that went on to a second page', route: '#/cat21-mint' },
];
for (const { name, route } of tabs) {
  test(`${name}, when another window locks the wallet`, async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
    await page.goto(walletUrl(extensionId));
    await onboardingPage.signInWithTestAccount(extensionId);
    const tab = await openWalletWindow(context, extensionId);
    if (route !== null) {
      await tab.goto(walletUrl(extensionId, route));
      await tab.getByTestId('cat21-mint-form').waitFor();
    }
    await waitForOpenRequests(tab, []);
    await keepRecord(tab, 'before the lock');

    await lockIn(page);
    await keepRecord(tab, 'locked in another window');
    if (!tab.isClosed()) {
      await tab.reload();
      await checkAndRecord(tab, 'locked and loaded again', () =>
        expect(passwordInput(tab)).toBeVisible()
      );
    }
  });
}
