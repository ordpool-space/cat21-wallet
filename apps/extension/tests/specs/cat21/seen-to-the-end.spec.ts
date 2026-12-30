import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import {
  closeOnceAnswered,
  passTime,
  waitForOpenRequests,
} from '@tests/fixtures/close-once-answered';
import { requestReady } from '@tests/fixtures/request-ready';
import { openTestSite } from '@tests/fixtures/test-site';
import { isTextInside } from '@tests/fixtures/text-inside';
import {
  RECIPIENT,
  mockPlainSendAccount,
  noteSignedBefore,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import type { SendPage } from '@tests/page-object-models/send.page';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { connectSite } from '../../fixtures/connected-site';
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
  /** Opens the same page anew, unread and in a window of this size. */
  openAgain?(size: typeof small): Promise<void>;
  close(): Promise<unknown>;
}
interface Fixtures {
  context: BrowserContext;
  page: Page;
  sendPage: SendPage;
  extensionId: string;
}

const CLEAN_SATS = 100_000;
const cleanCoin = paymentCoin('a1', CLEAN_SATS);
/** The review of this amount is as short as one gets. */
const SHORT_REVIEW_SATS = 70_000;
/** What it leaves after the fee of 425 sats is too small to come back: a line more. */
const LONGER_REVIEW_SATS = CLEAN_SATS - 425 - 293;

function setFontSize(page: Page, fontSize: string) {
  return page.evaluate(size => {
    document.documentElement.style.fontSize = size;
  }, fontSize);
}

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
  async function chooseFee() {
    await sendPage.feesListItem.filter({ hasText: 'High' }).click();
    await expect(sendPage.confirmationDetails).toBeVisible();
  }
  await chooseFee();
  const region = page.getByRole('region', { name: 'Transaction' });
  return {
    page,
    button: sendPage.infoCardButton,
    bar: region.locator('xpath=following-sibling::*[1]'),
    sentence: page.getByText('Scroll down to see the whole transaction.'),
    end: page.getByTestId(SendCryptoAssetSelectors.ConfirmationDetailsEnd),
    region,
    async openAgain(size) {
      await page.setViewportSize(small);
      await setFontSize(page, '100%');
      await page.goBack();
      await expect(sendPage.confirmationDetails).toHaveCount(0);
      await page.setViewportSize(size);
      await chooseFee();
    },
    close: () => Promise.resolve(),
  };
}

function openReview(fixtures: Fixtures) {
  return openReviewOf(LONGER_REVIEW_SATS, fixtures);
}

async function openTransfer({ context, page }: Fixtures): Promise<Opened> {
  const { popup, approve, close, seeToEnd } = await openSendRequest(context, page, 70_000);
  await expect(approve).toBeVisible(requestReady);
  const save = popup.getByText('Save', { exact: true });
  return {
    page: popup,
    button: approve,
    bar: popup.locator('footer'),
    sentence: popup.getByText('Scroll down to see the whole request.'),
    end: popup.getByTestId(EndOfRequestSelectors.SendTransfer),
    region: null,
    seeToEnd,
    // The way back from the page of the fees opens the request anew.
    async openAgain(size) {
      await popup.setViewportSize(requestWindow);
      await setFontSize(popup, '100%');
      await popup.getByRole('button').filter({ hasText: 'sats/vB' }).click();
      await expect(save).toBeVisible();
      await popup.setViewportSize(size);
      await popup.evaluate(() => scrollTo(0, 0));
      await save.click();
      await expect(approve).toBeVisible(requestReady);
    },
    close,
  };
}

async function openMessage({ context, page }: Fixtures): Promise<Opened> {
  await connectSite(context);
  await openTestSite(page);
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

/** How many pixels the part that scrolls to `end` still has below its window. */
function pixelsBelow(end: Locator) {
  return end.evaluate(mark => {
    function isScrolled(part: Element) {
      return (
        part.scrollHeight > part.clientHeight + 1 &&
        ['auto', 'scroll'].includes(getComputedStyle(part).overflowY)
      );
    }
    let part = mark.parentElement;
    while (part && !isScrolled(part)) part = part.parentElement;
    const scrolled = part ?? document.scrollingElement ?? document.documentElement;
    return scrolled.scrollHeight - scrolled.clientHeight - scrolled.scrollTop;
  });
}

/** Turns the wheel over the page, turn by turn, until nothing is left below. */
async function turnWheelToEnd({ page, end }: Opened) {
  await expect
    .poll(
      async () => {
        await turnWheel(page);
        return await pixelsBelow(end);
      },
      { timeout: 15_000, intervals: [0] }
    )
    .toBeLessThanOrEqual(1);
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
/** What the account holds; a spec can change it while a window is open. */
let coins: ReturnType<typeof paymentCoin>[];

test.beforeEach(async ({ context, extensionId, onboardingPage, page }, { tags }) => {
  coins = [
    cleanCoin,
    ...(tags.includes(keptOut.tag) ? keptOut.coins : []).map(tag =>
      paymentCoin(tag, 200_000, true)
    ),
  ];
  sent = await mockPlainSendAccount(context, coins);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  // Every case leaves this page.
  await waitForOpenRequests(page, []);
});

type View = ReturnType<typeof viewsOf>[number];

/** The page is unread at this view, and the wheel takes a person to its end. */
async function readWithWheel(opened: Opened, shot: string, { name, fontSize, size }: View) {
  const { button, sentence } = opened;
  await opened.page.setViewportSize(size);
  await setFontSize(opened.page, fontSize);
  await expect(sentence).toBeVisible(requestReady);
  await expect(button).toBeDisabled();
  if (name === 'a small window') await takeUxPicture(opened.page, `${shot}-to-read-390`);

  // In a window too low for it, the review scrolls together with its button.
  const isButtonBesideLines = shot !== messageShot && size.height > 400;
  if (isButtonBesideLines) await expect(button).toBeInViewport({ ratio: 1 });

  await turnWheelFromStart(opened);
  await expect(button).toBeEnabled();
  await expect(sentence).toHaveCount(0);
  await turnWheelToEnd(opened);
  expect(await linesUnderBar(opened)).toEqual([]);
  if (shot === 'send-review') {
    // The last line is above the shade that lies over the lower edge of the lines (32 pixels).
    const room = (await topOf(opened.bar)) - (await topOf(opened.end));
    expect(room).toBeGreaterThanOrEqual(31);
  }
  if (!isButtonBesideLines) await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ ratio: 1 });
  expect(await isTextInside(button)).toBe(true);
  if (name === 'a small window') await takeUxPicture(opened.page, `${shot}-read-390`);
}

for (const { name, shot, open, opens } of pages.filter(page => page.shot !== messageShot)) {
  test(
    `${name} is read to its end with the wheel at every size`,
    { tag: keptOut.tag },
    async ({ context, page, sendPage, extensionId }) => {
      const opened = await open({ context, page, sendPage, extensionId });
      for (const [index, view] of viewsOf(opens).entries()) {
        await test.step(view.name, async () => {
          if (index > 0) await opened.openAgain?.(opens);
          await readWithWheel(opened, shot, view);
        });
      }
      await opened.close();
    }
  );
}

for (const view of viewsOf(requestWindow)) {
  test(`a site's message request is read to its end with the wheel at ${view.name}`, async ({
    context,
    page,
    sendPage,
    extensionId,
  }) => {
    const opened = await openMessage({ context, page, sendPage, extensionId });
    await readWithWheel(opened, messageShot, view);
    await opened.close();
  });
}

for (const { name, open } of pages) {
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
    await opened.openAgain?.(size);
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
  await opened.openAgain?.(requestWindow);
  await opened.seeToEnd?.();
  await expect(button).toBeEnabled(requestReady);
  await popup.evaluate(() => scrollTo(0, 0));
  const fitsFrom = Math.ceil(
    (await topOf(end)) + (await bar.evaluate(footer => footer.getBoundingClientRect().height))
  );
  // The sentence takes 20 pixels and 12 below it. The last height is in the middle.
  for (const more of [-6, -2, 2, 6, 10, 14, 18, 22, 26, 30, 34, 38, 16]) {
    await opened.openAgain?.({ width: requestWindow.width, height: fitsFrom + more });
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

test("a site's send request asks for scrolling once its window gets too small for it", async ({
  context,
  page,
  sendPage,
  extensionId,
}) => {
  const opened = await openTransfer({ context, page, sendPage, extensionId });
  const { page: popup, button, sentence, close } = opened;
  await opened.openAgain?.({ width: 1280, height: 900 });
  await expect(button).toBeEnabled(requestReady);
  await expect(sentence).toHaveCount(0);

  await popup.setViewportSize(small);
  await expect(sentence).toBeInViewport({ ratio: 1 });
  await expect(button).toBeDisabled();
  await turnWheelFromStart(opened);
  await expect(button).toBeEnabled();
  await expect(sentence).toHaveCount(0);
  await expect(button).toBeInViewport({ ratio: 1 });
  await close();
});

/**
 * A window too low for its lines and its buttons together: a person can read every
 * line in it, and then reach the buttons, approve, and the request is sent.
 */
async function readApproveAndSend(opened: Opened, fontSize: string, shot: string) {
  const { page: popup, button, sentence } = opened;
  await popup.setViewportSize({ width: 195, height: 378 });
  await setFontSize(popup, fontSize);
  await expect(popup.getByTestId(SharedComponentsSelectors.SignedBefore)).toHaveCount(1);
  await expect(sentence).toHaveCount(1, requestReady);
  await expect(button).toBeDisabled();
  await popup.evaluate(() => scrollTo(0, 0));

  await turnWheelFromStart(opened);
  await expect(button).toBeEnabled();
  await expect(sentence).toHaveCount(0);
  expect(await linesUnderBar(opened)).toEqual([]);

  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ ratio: 1 });
  const cancel = popup.getByRole('button', { name: 'Cancel' });
  const [approveBox, cancelBox] = [await button.boundingBox(), await cancel.boundingBox()];
  if (!approveBox || !cancelBox) throw new Error('A button has no place');
  expect(approveBox.y + approveBox.height).toBeLessThan(cancelBox.y);
  expect(cancelBox.x).toBeGreaterThanOrEqual(0);
  expect(cancelBox.x + cancelBox.width).toBeLessThanOrEqual(195);
  await takeUxPicture(popup, `send-request-${shot}-195`);

  expect(sent).toEqual([]);
  await button.click();
  await expect.poll(() => sent.length).toBe(1);
}

for (const { name, shot, fontSize } of [
  { name: 'the page at 200 %', shot: 'note-zoom', fontSize: '100%' },
  { name: 'the page and its text at 200 %', shot: 'note-zoom-text', fontSize: '200%' },
]) {
  test(
    `a site's send request with a note is read, approved and sent at ${name}`,
    { tag: keptOut.tag },
    async ({ context, page, sendPage, extensionId }) => {
      await noteSignedBefore(page, [cleanCoin]);
      const opened = await openTransfer({ context, page, sendPage, extensionId });
      await readApproveAndSend(opened, fontSize, shot);
      await opened.close();
    }
  );
}

test(
  "a site's send request with a note and a changed fee is read, approved and sent at the page at 200 %",
  { tag: keptOut.tag },
  async ({ context, page, sendPage, extensionId }) => {
    const signedBefore = [paymentCoin('f6', 60_000), paymentCoin('a7', 60_000)];
    coins.push(...signedBefore);
    await noteSignedBefore(page, signedBefore);
    // The coin set is read again once it is older than ten seconds.
    await context.clock.install();
    const opened = await openTransfer({ context, page, sendPage, extensionId });
    const { page: popup, button } = opened;

    await popup.getByRole('button').filter({ hasText: 'sats/vB' }).click();
    await expect(popup.getByText('Edit fee')).toBeVisible();
    coins.splice(coins.indexOf(cleanCoin), 1);
    const coinsRead = popup.waitForResponse(answer => /\/address\/.*\/utxo$/.test(answer.url()));
    await passTime(popup, 11_000);
    await popup.getByText('Save', { exact: true }).click();
    await coinsRead;
    // The balance beside the account is the one of the coins read last.
    await expect(popup.getByText('120\u00a0000\u00a0sats').first()).toBeVisible(requestReady);
    await opened.seeToEnd?.();
    await button.click();
    await expect(popup.getByTestId('fee-changed')).toHaveCount(1);
    // The window's entrance animations do not run on the clock the spec moves; this is their end.
    await popup.addStyleTag({ content: '* { opacity: 1 !important }' });
    await expect(popup.getByTestId(SendCryptoAssetSelectors.ChangedFee)).toHaveCount(1);

    await readApproveAndSend(opened, '100%', 'note-changed-zoom');
    await opened.close();
  }
);
