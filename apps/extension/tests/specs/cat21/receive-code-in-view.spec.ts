import { type BrowserContext, type Locator, type Page, expect } from '@playwright/test';
import { followRequests, waitForOpenRequests } from '@tests/fixtures/close-once-answered';
import { takeUxPicture } from '@tests/fixtures/ux-picture';
import {
  TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  TEST_ACCOUNT_1_TAPROOT_ADDRESS,
} from '@tests/mocks/constants';
import type { OnboardingPage } from '@tests/page-object-models/onboarding.page';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { RouteUrls } from '@shared/route-urls';

import { test } from '../../fixtures/fixtures';

/**
 * Who is asked for an address shows its QR code or reads it out: both are in view as the page
 * opens, above the button at the end of the window and above the fade over it.
 */

test.setTimeout(120_000);

const receivePages = [
  {
    name: 'bitcoin',
    route: RouteUrls.ReceiveBtc,
    title: 'Receive BTC',
    firstNote: 'For bitcoin only.',
    address: TEST_ACCOUNT_1_NATIVE_SEGWIT_ADDRESS,
  },
  {
    name: 'cat',
    route: RouteUrls.ReceiveBtcTaproot,
    title: 'Receive a CAT-21 cat',
    firstNote: 'This wallet only indexes cats',
    address: TEST_ACCOUNT_1_TAPROOT_ADDRESS,
  },
];
type ReceivePage = (typeof receivePages)[number];

/** The window behind the icon of the browser, and a narrower one. */
const smallWindows = [
  { width: 390, height: 600 },
  { width: 360, height: 600 },
];

interface Wallet {
  context: BrowserContext;
  extensionId: string;
  onboardingPage: OnboardingPage;
  page: Page;
}
async function openWallet({ context, extensionId, onboardingPage, page }: Wallet) {
  followRequests(context);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
}

interface OpenedAt {
  context: BrowserContext;
  extensionId: string;
  file: string;
  size: { width: number; height: number };
  shown: ReceivePage;
}
/** The receive page in a page of its own, which has its size before the wallet opens in it. */
async function openAt({ context, extensionId, file, size, shown }: OpenedAt) {
  const page = await context.newPage();
  await page.setViewportSize(size);
  await page.goto(`chrome-extension://${extensionId}/${file}#/${shown.route}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: shown.title, exact: true })).toHaveCount(1);
  await expect(sheet.getByTestId(SharedComponentsSelectors.AddressDisplayer)).toHaveText(
    shown.address
  );
  await waitForOpenRequests(page, []);
  return page;
}

/** The upper edge of the fade that the footer draws over what stands above it, from its shadows. */
function upperEdgeOfFade(footer: Locator) {
  return footer.evaluate(found => {
    const shadows = getComputedStyle(found).boxShadow.matchAll(
      /(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px/gu
    );
    const reach = [...shadows].map(
      ([, , y, blur, spread]) => Number(y) - Number(blur) - Number(spread)
    );
    if (!reach.length) throw new Error('the footer has no shadow');
    return found.getBoundingClientRect().top + Math.min(...reach);
  });
}

/** How far the part of the sheet around the element is scrolled. */
function scrolledBy(element: Locator) {
  return element.evaluate(found => {
    let area = found.parentElement;
    while (area && getComputedStyle(area).overflowY !== 'auto') area = area.parentElement;
    if (!area) throw new Error('nothing around the address scrolls');
    return area.scrollTop;
  });
}

/** At which of the points, the centre and just inside each corner, something else is on top. */
function coveredAt(element: Locator) {
  return element.evaluate(found => {
    const { bottom, left, right, top } = found.getBoundingClientRect();
    const points = [
      { at: 'centre', x: (left + right) / 2, y: (top + bottom) / 2 },
      { at: 'top left', x: left + 2, y: top + 2 },
      { at: 'top right', x: right - 2, y: top + 2 },
      { at: 'bottom left', x: left + 2, y: bottom - 2 },
      { at: 'bottom right', x: right - 2, y: bottom - 2 },
    ];
    return points
      .filter(({ x, y }) => !found.contains(document.elementFromPoint(x, y)))
      .map(({ at }) => at);
  });
}

async function edgesOf(element: Locator) {
  const box = await element.boundingBox();
  if (!box) throw new Error('the element has no place in the window');
  return { top: box.y, bottom: box.y + box.height, width: box.width };
}

/** The page opens unscrolled, and the code and the address are whole, uncovered and above the fade. */
async function expectCodeAndAddressInView(page: Page, { firstNote }: ReceivePage) {
  const sheet = page.getByRole('dialog');
  const footer = sheet.getByRole('button', { name: 'Copy address' }).locator('xpath=..');
  const notes = sheet.getByRole('status');
  // The icons of the sheet have no such style.
  const code = sheet.locator('svg[style*="max-width"]');
  const address = sheet.getByTestId(SharedComponentsSelectors.AddressDisplayer);

  expect(await scrolledBy(address), 'the page opens unscrolled').toBe(0);
  await expect(notes.getByText(firstNote), 'the first note is in view').toBeInViewport({
    ratio: 1,
  });
  await expect(code, 'the code is in view').toBeInViewport({ ratio: 1 });
  await expect(address, 'the address is in view').toBeInViewport({ ratio: 1 });

  const fade = await upperEdgeOfFade(footer);
  const [notesAt, codeAt, addressAt] = [
    await edgesOf(notes),
    await edgesOf(code),
    await edgesOf(address),
  ];
  expect(fade - codeAt.bottom, 'the code ends above the fade').toBeGreaterThanOrEqual(0);
  expect(fade - addressAt.bottom, 'the address ends above the fade').toBeGreaterThanOrEqual(0);

  expect(codeAt.width, 'the size of the code').toBeGreaterThanOrEqual(132);
  // The view box counts in modules. A reader needs four of them in white around the code.
  const modules = Number((await code.getAttribute('viewBox'))?.split(' ')[2]);
  expect(codeAt.top - notesAt.bottom, 'the white above the code').toBeGreaterThanOrEqual(
    (4 * codeAt.width) / modules
  );
  // The line of the address adds the rest of the white.
  expect(addressAt.top - codeAt.bottom, 'the white below the code').toBeGreaterThanOrEqual(14);

  expect(await coveredAt(code), 'nothing covers the code').toEqual([]);
  expect(await coveredAt(address), 'nothing covers the address').not.toContain('centre');
}

for (const shown of receivePages) {
  for (const size of smallWindows) {
    const place = `${size.width}x${size.height}`;
    test(`the ${shown.name} page shows its QR code and address at ${place}`, async ({
      context,
      extensionId,
      onboardingPage,
      page: first,
    }) => {
      await openWallet({ context, extensionId, onboardingPage, page: first });
      const page = await openAt({ context, extensionId, file: 'action-popup.html', size, shown });
      await takeUxPicture(page, `receive-code-${shown.name}-${place}`);
      await expectCodeAndAddressInView(page, shown);
    });
  }
}
