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
const requestWindow = { width: 390, height: 756 };
/** A page zoomed by the browser has a smaller window. */
function viewsOf(opened: typeof small) {
  function zoomed(zoom: number) {
    return { width: Math.floor(opened.width / zoom), height: Math.floor(opened.height / zoom) };
  }
  return [
    { name: 'a small window', fontSize: '100%', size: small },
    { name: 'text at 200 %', fontSize: '200%', size: small },
    { name: 'lines of parts of a pixel', fontSize: '101.3%', size: small },
    { name: 'the page at 110 %', fontSize: '100%', size: zoomed(1.1) },
    { name: 'the page at 200 %', fontSize: '100%', size: zoomed(2) },
  ];
}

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
  seeToEnd?(): Promise<void>;
  close(): Promise<unknown>;
}
interface Fixtures {
  context: BrowserContext;
  page: Page;
  sendPage: SendPage;
  extensionId: string;
}

const CLEAN_SATS = 100_000;
/** The review of this amount is as short as one gets. */
const SHORT_REVIEW_SATS = 70_000;
/** What it leaves after the fee of 425 sats is too small to come back: a line more. */
const LONGER_REVIEW_SATS = CLEAN_SATS - 425 - 293;

async function openReviewOf(
  amountSats: number,
  { page, sendPage, extensionId }: Fixtures
): Promise<Opened> {
  await page.setViewportSize(small);
  await page.goto(`chrome-extension://${extensionId}/popup.html#/send/btc`);
  await sendPage.waitForSendPageReady();
  await expect(sendPage.previewSendTxButton).toHaveText('Continue', requestReady);
  await sendPage.recipientInput.fill(RECIPIENT);
  await sendPage.amountInput.fill((amountSats / 1e8).toFixed(8));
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

function openReview(fixtures: Fixtures) {
  return openReviewOf(LONGER_REVIEW_SATS, fixtures);
}

async function openTransfer({ context, page }: Fixtures): Promise<Opened> {
  const { popup, approve, close, seeToEnd } = await openSendRequest(context, page, 70_000);
  await expect(approve).toBeVisible(requestReady);
  return {
    page: popup,
    button: approve,
    bar: popup.locator('footer'),
    sentence: popup.getByText('Scroll down to see the whole request.'),
    end: popup.getByTestId(EndOfRequestSelectors.SendTransfer),
    region: null,
    seeToEnd,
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

const messageShot = 'message-request';
const pages = [
  { name: 'the send review', shot: 'send-review', open: openReview, opens: small },
  {
    name: "a site's send request",
    shot: 'send-request',
    open: openTransfer,
    opens: requestWindow,
  },
  {
    name: "a site's message request",
    shot: messageShot,
    open: openMessage,
    opens: requestWindow,
  },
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

/** Turns the wheel over the page once, until the page has taken the turn. */
async function turnWheel(page: Page) {
  await page.mouse.move(100, 200);
  const taken = page.evaluate(
    () => new Promise<void>(resolve => addEventListener('wheel', () => resolve(), { once: true }))
  );
  // The listener stands once the page has answered another question after it.
  await nextFrames(page);
  await page.mouse.wheel(0, 200);
  await taken;
  await nextFrames(page);
}

/** Turns the wheel over the page until its end moves no further. */
async function turnWheelToEnd({ page, end }: Opened) {
  await expect(async () => {
    const before = await topOf(end);
    await turnWheel(page);
    expect(await topOf(end)).toBe(before);
  }).toPass({ timeout: 15_000 });
}

/** The page opens above its end, so the wheel moves it before it can stand still. */
async function turnWheelFromStart(opened: Opened) {
  const start = await topOf(opened.end);
  await expect(async () => {
    await turnWheel(opened.page);
    expect(await topOf(opened.end)).toBeLessThan(start);
  }).toPass({ timeout: 15_000 });
  await turnWheelToEnd(opened);
}

/** How often the button was off, or no longer there, in this many frames. */
function framesOff(button: Locator, frames: number) {
  return button.evaluate(
    (element, count) =>
      new Promise<number>(resolve => {
        let [seen, off] = [0, 0];
        function look() {
          if (!element.isConnected || element.matches(':disabled')) off += 1;
          seen += 1;
          if (seen === count) resolve(off);
          else requestAnimationFrame(look);
        }
        look();
      }),
    frames
  );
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

// A request names every coin that it keeps out, so it is higher than the window it opens in.
const keptOut = { tag: '@kept-out', coins: ['b2', 'c3', 'd4', 'e5'] };

let sent: string[];

test.beforeEach(async ({ context, extensionId, onboardingPage, page }, { tags }) => {
  sent = await mockPlainSendAccount(context, [
    paymentCoin('a1', CLEAN_SATS),
    ...(tags.includes(keptOut.tag) ? keptOut.coins : []).map(tag =>
      paymentCoin(tag, 200_000, true)
    ),
  ]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
});

for (const { name, shot, open, opens } of pages) {
  for (const { name: view, fontSize, size } of viewsOf(opens)) {
    test(
      `${name} is read to its end with the wheel at ${view}`,
      { tag: keptOut.tag },
      async ({ context, page, sendPage, extensionId }) => {
        const opened = await open({ context, page, sendPage, extensionId });
        const { button, sentence, close } = opened;
        await opened.page.setViewportSize(size);
        await opened.page.addStyleTag({ content: `html { font-size: ${fontSize} }` });
        await expect(sentence).toBeVisible(requestReady);
        await expect(button).toBeDisabled();
        if (view === 'a small window') await takeUxPicture(opened.page, `${shot}-to-read-390`);

        // In a window too low for it, the review scrolls together with its button.
        const isButtonBesideLines =
          shot === 'send-review' ? size.height > 400 : shot !== messageShot;
        if (isButtonBesideLines) await expect(button).toBeInViewport({ ratio: 1 });

        await turnWheelFromStart(opened);
        await expect(button).toBeEnabled();
        await expect(sentence).toHaveCount(0);
        await turnWheelToEnd(opened);
        expect(await linesUnderBar(opened)).toEqual([]);
        if (!isButtonBesideLines) await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport({ ratio: 1 });
        if (view === 'a small window') await takeUxPicture(opened.page, `${shot}-read-390`);
        await close();
      }
    );
  }

  test(
    `${name} is read to its end with the keyboard`,
    { tag: keptOut.tag },
    async ({ context, page, sendPage, extensionId }) => {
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
      await expect(button).toBeInViewport({ ratio: 1 });
      await expect(sentence).toHaveCount(0);
      await close();
    }
  );
}

const thatFit = [
  {
    name: 'the send review',
    shot: 'send-review',
    size: small,
    open: (fixtures: Fixtures) => openReviewOf(SHORT_REVIEW_SATS, fixtures),
  },
  {
    name: "a site's send request",
    shot: 'send-request',
    size: requestWindow,
    open: openTransfer,
  },
];

for (const { name, shot, size, open } of thatFit) {
  test(`${name} whose lines all fit the window asks for no scrolling`, async ({
    context,
    page,
    sendPage,
    extensionId,
  }) => {
    const opened = await open({ context, page, sendPage, extensionId });
    const { button, sentence, close } = opened;
    await opened.page.setViewportSize(size);
    await expect(button).toBeEnabled(requestReady);
    await expect(sentence).toHaveCount(0);
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(await linesUnderBar(opened)).toEqual([]);
    await takeUxPicture(opened.page, `${shot}-fits-390`);
    await close();
  });
}

test('the send review with a line more than fits asks for it, the button in view', async ({
  context,
  page,
  sendPage,
  extensionId,
}) => {
  const opened = await openReview({ context, page, sendPage, extensionId });
  const { button, sentence, end, region } = opened;
  await expect(sentence).toBeInViewport({ ratio: 1 });
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(button).toBeDisabled();
  // The last line counts with its lower edge: with 3 pixels of it below the edge it is unseen.
  async function scrollShortOfEnd(pixels: number) {
    const below = await topOf(end);
    await region?.evaluate(
      (part, [mark, rest]) => {
        part.scrollTop += Math.ceil(mark - part.getBoundingClientRect().bottom) - rest;
      },
      [below, pixels]
    );
    await nextFrames(page);
  }
  await scrollShortOfEnd(3);
  await expect(sentence).toBeVisible();
  await expect(button).toBeDisabled();
  await scrollShortOfEnd(0);
  await expect(button).toBeEnabled();
  await expect(button).toBeInViewport({ ratio: 1 });
});

test("a site's send request that fits only without the sentence stays free once it is", async ({
  context,
  page,
  sendPage,
  extensionId,
}) => {
  test.slow();
  const opened = await openTransfer({ context, page, sendPage, extensionId });
  const { page: popup, button, bar, sentence, end, close } = opened;
  const feeRow = popup.getByRole('button').filter({ hasText: 'sats/vB' });
  const save = popup.getByText('Save', { exact: true });

  /** The page as it opens, in a window of this height. */
  async function openAt(height: number) {
    await expect(button).toBeEnabled(requestReady);
    await feeRow.click();
    await expect(save).toBeVisible();
    await popup.setViewportSize({ width: requestWindow.width, height });
    await save.click();
    await expect(button).toBeVisible(requestReady);
  }

  await popup.setViewportSize(requestWindow);
  await expect(button).toBeEnabled(requestReady);
  await popup.evaluate(() => scrollTo(0, 0));
  const fitsFrom = Math.ceil(
    (await topOf(end)) + (await bar.evaluate(footer => footer.getBoundingClientRect().height))
  );
  // The sentence takes 20 pixels and 12 below it. The last height is in the middle.
  for (const more of [-6, -2, 2, 6, 10, 14, 18, 22, 26, 30, 34, 38, 16]) {
    await openAt(fitsFrom + more);
    if (more < 0) {
      await expect(sentence).toBeInViewport({ ratio: 1 });
      await opened.seeToEnd?.();
    }
    await expect(button).toBeEnabled();
    await expect(sentence).toHaveCount(0);
    expect(await framesOff(button, 90), `${more} pixels more than it needs`).toBe(0);
    await expect(sentence).toHaveCount(0);
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  expect(sent).toEqual([]);
  await button.click();
  await expect.poll(() => sent.length).toBe(1);
  await close();
});
