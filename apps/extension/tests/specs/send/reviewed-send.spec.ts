import { type Locator, expect } from '@playwright/test';
import { waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { isTextInside } from '@tests/fixtures/text-inside';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import {
  RECIPIENT,
  mockPlainSendAccount,
  noteSignedBefore,
  paidFee,
  paymentCoin,
  readOnlyPosted,
} from '@tests/mocks/mock-plain-send-account';
import type { SendPage } from '@tests/page-object-models/send.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { test } from '../../fixtures/fixtures';
import { readReview, shownBtc } from '../../fixtures/shown-send';
import { takeUxPicture } from '../../fixtures/ux-picture';

/**
 * The review of a send in the popup page: it says before the button when one of its
 * coins was signed for before, and it belongs to the unlock it was signed in. After
 * the wallet was locked and unlocked the form is there with the same recipient and
 * amount. A review that was loaded again sends nothing and says so, and "Start again"
 * leads to the fee page, from where exactly one newly signed transaction goes out. When
 * its outcome is unknown, the page after it says so.
 *
 * The coins, the ords' answers for them, the fee rates and the broadcast are
 * answered by routes; the transaction is the one the wallet signed and posted.
 */
const coins = [paymentCoin('a1', 100_000)];
const AMOUNT_SATS = 70_000;

// Signing in, the coin scan and the review each take a while on a busy machine.
test.setTimeout(150_000);

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
});

/** Fills in the send in the popup page, up to its review. */
async function reviewSend(sendPage: SendPage, extensionId: string) {
  await waitForOpenRequests(sendPage.page, []);
  await sendPage.page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 15_000 });
  await sendPage.recipientInput.fill(RECIPIENT);
  await sendPage.amountInput.fill((AMOUNT_SATS / 1e8).toFixed(8));
  await sendPage.previewSendTxButton.click();
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
}

/** Scrolls to every line of `part` in turn, and names those that cannot be read then. */
function linesOutOfReach(part: Locator) {
  return part.evaluate(region => {
    const missed: string[] = [];
    const texts = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const holder = text.parentElement;
      if (!holder || holder.closest('[aria-hidden]') || !text.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      for (let line = 0; line < range.getClientRects().length; line++) {
        region.scrollIntoView({ block: 'start' });
        const first = range.getClientRects()[line];
        const box = region.getBoundingClientRect();
        region.scrollTop += first.top + first.height / 2 - box.top - box.height / 2;
        const { x, y, width, height, bottom, right } = range.getClientRects()[line];
        const met = document.elementFromPoint(x + width / 2, y + height / 2);
        const isWhole =
          y >= box.top - 1 &&
          bottom <= Math.min(box.bottom, innerHeight) + 1 &&
          x >= -1 &&
          right <= document.documentElement.clientWidth + 1;
        if (!isWhole || !met || !holder.contains(met)) missed.push(`${text.textContent} (${line})`);
      }
    }
    return missed;
  });
}

test('a send reviewed before the wallet was locked starts again', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  homePage,
  sendPage,
}) => {
  const sent = await mockPlainSendAccount(context, coins);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await reviewSend(sendPage, extensionId);

  const passwordInput = page.getByTestId(SettingsSelectors.EnterPasswordInput);
  await homePage.lock();
  await passwordInput.fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  // The wallet reads its coins anew after an unlock. The form of a send offers
  // "Continue" once it knows them.
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 60_000 });
  await expect(passwordInput).toBeHidden();
  await expect(sendPage.recipientInput).toHaveValue(RECIPIENT);
  expect(Number(await sendPage.amountInput.inputValue())).toBe(AMOUNT_SATS / 1e8);
  expect(sent).toEqual([]);

  await sendPage.previewSendTxButton.click();
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  const reviewUrl = page.url();
  await page.reload();
  await expect(sendPage.confirmationDetails).toBeVisible();
  // The coins are read anew here too: the form tells when the wallet knows them, and the
  // way back leads to the page that was reviewed.
  await page.evaluate(() => (window.location.hash = '#/send/btc'));
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', { timeout: 60_000 });
  await page.goBack();
  await expect(sendPage.confirmationDetails).toBeVisible();
  expect(page.url()).toBe(reviewUrl);
  await sendPage.clickInfoCardButton();
  await expect(
    page.getByText(
      'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.'
    )
  ).toBeVisible();
  await expect(sendPage.infoCardButton).toBeDisabled();
  expect(sent).toEqual([]);

  await page.getByRole('button', { name: 'Start again' }).click();
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  const review = await readReview(page);
  await sendPage.clickInfoCardButton();

  const posted = await readOnlyPosted(sent);
  const fee = paidFee(sent[0], coins);
  expect(posted.outputs[0]).toEqual({ address: RECIPIENT, sats: AMOUNT_SATS });
  expect(review).toMatchObject({
    sending: shownBtc(AMOUNT_SATS),
    fee: shownBtc(fee),
    totalSpend: shownBtc(AMOUNT_SATS + fee),
  });
});

test('the review says before the button that a coin was signed for before', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  sendPage,
}) => {
  await mockPlainSendAccount(context, coins);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await noteSignedBefore(page, coins);
  await reviewSend(sendPage, extensionId);

  const note = page.getByTestId(SharedComponentsSelectors.SignedBefore);
  await expect(note).toHaveText(
    'This wallet already signed another transaction with this coin. Only one of the two can go through.'
  );
  // Both are on the screen without scrolling, the note above the button.
  await expect(note).toBeInViewport({ ratio: 1 });
  await expect(sendPage.infoCardButton).toBeInViewport({ ratio: 1 });
  const noteBox = await note.boundingBox();
  const buttonBox = await sendPage.infoCardButton.boundingBox();
  expect(noteBox && buttonBox && noteBox.y + noteBox.height <= buttonBox.y).toBe(true);
});

test('every line above a note in large text can be read, and then the button is reached', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  sendPage,
}) => {
  await mockPlainSendAccount(context, coins);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await noteSignedBefore(page, coins);
  await reviewSend(sendPage, extensionId);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });

  await expect(page.getByTestId(SharedComponentsSelectors.SignedBefore)).toBeVisible();
  const region = page.getByRole('region', { name: 'Transaction' });
  expect((await region.boundingBox())?.height).toBeGreaterThanOrEqual(160);
  await takeUxPicture(page, 'send-review-note-large-text-390');
  expect(await linesOutOfReach(region)).toEqual([]);
  // The groups of the address stay whole, and so do the words of the titles.
  const recipient = page.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsRecipient);
  const linesOfPart = await recipient
    .locator('span')
    .evaluateAll(parts => parts.map(part => part.getClientRects().length));
  expect(new Set(linesOfPart)).toEqual(new Set([1]));

  await sendPage.seeToEndOfReview();
  await expect(sendPage.infoCardButton).toBeEnabled();
  await sendPage.infoCardButton.scrollIntoViewIfNeeded();
  await expect(sendPage.infoCardButton).toBeInViewport({ ratio: 1 });
  expect(await isTextInside(sendPage.infoCardButton)).toBe(true);
});

test('a send whose outcome is unknown says so, and leads home only', async ({
  context,
  page,
  extensionId,
  onboardingPage,
  sendPage,
}) => {
  const sent = await mockPlainSendAccount(context, coins);
  await context.route('**/api/tx', async route => {
    sent.push(route.request().postData() ?? '');
    await route.fulfill({ status: 502, body: 'an error, it failed' });
  });
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await reviewSend(sendPage, extensionId);
  await sendPage.clickInfoCardButton();

  await expect(sendPage.broadcastErrorTitle).toHaveText('The transaction may have been sent');
  await expect(
    page.getByText(
      'Check your activity before you try again. If you send again now, you could pay twice.'
    )
  ).toBeInViewport({ ratio: 1 });
  expect(await page.locator('body').innerText()).not.toMatch(/error|unable|failed/iu);
  expect(sent).toHaveLength(1);
  const home = page.getByRole('button', { name: 'Go home' });
  await expect(home).toBeInViewport({ ratio: 1 });
  await takeUxPicture(page, 'outcome-unknown-send-390');
  await home.click();
  await expect(sendPage.broadcastErrorTitle).toBeHidden();
  await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
});
