import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import { closeOnceAnswered } from '@tests/fixtures/close-once-answered';
import { requestReady } from '@tests/fixtures/request-ready';
import {
  RECIPIENT,
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import type { SendPage } from '@tests/page-object-models/send.page';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { test } from '../../fixtures/fixtures';
import { takeUxPicture } from '../../fixtures/ux-picture';

/**
 * A page that approves a send or a message at a small window: every line of it can be
 * read above the buttons, and the button turns on once the end was in the window.
 */
const small = { width: 390, height: 600 };
// A page zoomed by the browser has a smaller window: the one a request opens in, 390 x 756.
const views = [
  { name: 'a small window', fontSize: '100%', size: small },
  { name: 'text at 200 %', fontSize: '200%', size: small },
  { name: 'lines of parts of a pixel', fontSize: '101.3%', size: small },
  { name: 'the page at 110 %', fontSize: '100%', size: { width: 354, height: 687 } },
  { name: 'the page at 200 %', fontSize: '100%', size: { width: 195, height: 378 } },
];

// Signing in and the coin scan each take a while on a busy machine.
test.setTimeout(120_000);

interface Opened {
  page: Page;
  /** What approves, the element it stands in, and why it is off. */
  button: Locator;
  bar: Locator;
  sentence: Locator;
  end: Locator;
  /** The part that scrolls, when it is not the page itself. */
  region: Locator | null;
  close(): Promise<unknown>;
}
interface Fixtures {
  context: BrowserContext;
  page: Page;
  sendPage: SendPage;
  extensionId: string;
}

async function openReview({ page, sendPage, extensionId }: Fixtures): Promise<Opened> {
  await page.setViewportSize(small);
  await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', requestReady);
  await sendPage.recipientInput.fill(RECIPIENT);
  await sendPage.amountInput.fill('0.0007');
  await sendPage.previewSendTxButton.click();
  await sendPage.feesListItem.filter({ hasText: 'High' }).click();
  await expect(sendPage.confirmationDetails).toBeVisible();
  const region = page.getByRole('region', { name: 'Transaction' });
  return {
    page,
    button: sendPage.infoCardButton,
    bar: region.locator('xpath=following-sibling::*[1]'),
    sentence: page.getByText('Scroll down to see the whole transaction.'),
    end: page.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd),
    region,
    close: () => Promise.resolve(),
  };
}

async function openTransfer({ context, page }: Fixtures): Promise<Opened> {
  const { popup, approve, close } = await openSendRequest(context, page, 70_000);
  await expect(approve).toBeVisible(requestReady);
  return {
    page: popup,
    button: approve,
    bar: popup.locator('footer'),
    sentence: popup.getByText('Scroll down to see the whole request.'),
    end: popup.getByTestId(EndOfRequestSelectors.SendTransfer),
    region: null,
    close,
  };
}

async function openMessage({ context, page }: Fixtures): Promise<Opened> {
  await page.goto('localhost:3000', { waitUntil: 'networkidle' });
  const message = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}`).join('\n');
  const popupOpens = context.waitForEvent('page');
  const answer = page.evaluate<unknown>(
    `window.LeatherProvider.request('signMessage', ${JSON.stringify({ message })}).catch(error => error)`
  );
  const popup = await popupOpens;
  const button = popup.getByRole('button', { name: 'Sign', exact: true });
  await expect(button).toBeVisible(requestReady);
  return {
    page: popup,
    button,
    bar: button.locator('..'),
    sentence: popup.getByText('Scroll down to see the whole request.'),
    end: popup.getByTestId(EndOfRequestSelectors.SignMessage),
    region: null,
    async close() {
      await closeOnceAnswered(popup);
      return await answer;
    },
  };
}

const pages = [
  { name: 'the send review', shot: 'send-review', open: openReview },
  { name: "a site's send request", shot: 'send-request', open: openTransfer },
  { name: "a site's message request", shot: 'message-request', open: openMessage },
];

/** The frame after the next, by when the page knows what is in its window. */
function nextFrames(page: Page) {
  return page.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
}

function topOf(element: Locator) {
  return element.evaluate(part => part.getBoundingClientRect().top);
}

/** Turns the wheel over the page until its end moves no further. */
async function turnWheelToEnd({ page, end }: Opened) {
  await page.mouse.move(100, 200);
  await expect(async () => {
    const before = await topOf(end);
    await page.mouse.wheel(0, 200);
    await nextFrames(page);
    expect(await topOf(end)).toBe(before);
  }).toPass({ timeout: 15_000 });
}

/** The lines above the end whose lower edge is below the upper edge of the bar. */
async function linesUnderBar({ bar, end }: Opened) {
  const endOfPage = await end.elementHandle();
  return bar.evaluate((buttons, last) => {
    if (!last) throw new Error('The page has no end');
    const barTop = buttons.getBoundingClientRect().top;
    const under: string[] = [];
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const isAbove = text.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (!isAbove || buttons.contains(text)) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      if ([...range.getClientRects()].some(({ bottom }) => bottom > barTop))
        under.push(text.textContent ?? '');
    }
    return under;
  }, endOfPage);
}

test.beforeEach(async ({ context, extensionId, onboardingPage, page }) => {
  // A request names every coin that it keeps out, so it is higher than the window it opens in.
  await mockPlainSendAccount(context, [
    paymentCoin('a1', 100_000),
    ...['b2', 'c3', 'd4', 'e5'].map(tag => paymentCoin(tag, 200_000, true)),
  ]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
});

for (const { name, shot, open } of pages) {
  for (const { name: view, fontSize, size } of views) {
    test(`${name} is read to its end with the wheel at ${view}`, async ({
      context,
      page,
      sendPage,
      extensionId,
    }) => {
      const opened = await open({ context, page, sendPage, extensionId });
      const { button, sentence, close } = opened;
      await opened.page.setViewportSize(size);
      await opened.page.addStyleTag({ content: `html { font-size: ${fontSize} }` });
      await expect(sentence).toBeVisible(requestReady);
      await expect(button).toBeDisabled();
      if (view === 'a small window') await takeUxPicture(opened.page, `${shot}-to-read-390`);

      await turnWheelToEnd(opened);
      await expect(button).toBeEnabled();
      await expect(sentence).toHaveCount(0);
      await turnWheelToEnd(opened);
      expect(await linesUnderBar(opened)).toEqual([]);
      if (view === 'a small window') await takeUxPicture(opened.page, `${shot}-read-390`);
      await close();
    });
  }

  test(`${name} is read to its end with the keyboard`, async ({
    context,
    page,
    sendPage,
    extensionId,
  }) => {
    const opened = await open({ context, page, sendPage, extensionId });
    const { button, region, sentence, close } = opened;
    const { keyboard } = opened.page;
    await opened.page.setViewportSize(small);
    await expect(sentence).toBeVisible(requestReady);
    if (region) {
      await expect(async () => {
        await keyboard.press('Tab');
        await expect(region).toBeFocused({ timeout: 100 });
      }).toPass({ timeout: 15_000 });
    }
    await keyboard.press('End');
    await expect(button).toBeEnabled();
    await expect(sentence).toHaveCount(0);
    await close();
  });
}
