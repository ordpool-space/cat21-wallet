import { type CDPSession, type Page, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { mockPlainSendAccount, paymentCoin } from '@tests/mocks/mock-plain-send-account';
import { HomePage } from '@tests/page-object-models/home.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { closeOnceAnswered } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';

/**
 * "Lock" loads the window anew, so only the history of a real browser tells where a password
 * leads after it. The answers for the account come from routes.
 */
test.setTimeout(150_000);

/**
 * The addresses of the window's history, up to the one that is open: as the browser has them,
 * which the page has to agree with.
 */
async function visited(page: Page, session: CDPSession) {
  const { currentIndex, entries } = await session.send('Page.getNavigationHistory');
  const urls = entries.slice(0, currentIndex + 1).map(({ url }) => url);
  expect(
    await page.evaluate(
      'navigation.entries().slice(0, navigation.currentEntry.index + 1).map(({ url }) => url)'
    )
  ).toEqual(urls);
  return urls.map(url => new URL(url).hash.slice(1) || '/');
}

/** Opened as the wallet opens its own windows. */
async function openWindow(from: Page, file: string) {
  const opened = from.context().waitForEvent('page');
  await from.evaluate(async url => {
    if (url === 'index.html') await chrome.tabs.create({ url });
    else await chrome.windows.create({ url, type: 'popup', width: 390, height: 640 });
  }, file);
  const page = await opened;
  return { page, homePage: new HomePage(page) };
}

/** Whether the browser session has the key, and whether the password is asked for. */
async function readDoor(page: Page) {
  return {
    hasKey: await page.evaluate(
      async () => 'encryptionKey' in (await chrome.storage.session.get('encryptionKey'))
    ),
    asks: await page.getByTestId(SettingsSelectors.EnterPasswordInput).isVisible(),
  };
}
const closed = { hasKey: false, asks: true };
const open = { hasKey: true, asks: false };

interface Place {
  path: string;
  /** Drawn on this page and on no other. */
  mark: string;
  open(page: Page, homePage: HomePage): Promise<void>;
  lock(page: Page, homePage: HomePage): Promise<void>;
}
const places: Record<string, Place> = {
  'the home page': {
    path: '/',
    mark: HomePageSelectors.TokensTabBtn,
    open: () => Promise.resolve(),
    lock: (_, homePage) => homePage.lock(),
  },
  'the settings': {
    path: '/settings',
    mark: SettingsSelectors.SettingsPage,
    async open(page, homePage) {
      await homePage.clickSettingsButton();
      await page.getByTestId(SettingsSelectors.SettingsMenuItem).click();
      await page.waitForURL('**#/settings');
    },
    async lock(page) {
      const button = page.getByTestId(SettingsSelectors.LockListItem);
      await Promise.all([page.waitForEvent('load'), button.click()]);
    },
  },
  // Its menu is hidden at the width of the popup.
  'the choice of what to send': {
    path: '/send',
    mark: SendCryptoAssetSelectors.ChooseAssetToSendPage,
    async open(page) {
      await page.getByTestId(HomePageSelectors.SendCryptoAssetBtn).click();
      await page.waitForURL('**#/send');
    },
    lock: (_, homePage) => homePage.lock(),
  },
};

async function expectOpen(
  page: Page,
  session: CDPSession,
  { path, mark }: Place,
  before: string[]
) {
  await page.waitForURL(url => url.hash === `#${path}`, { timeout: 30_000 });
  await expect(page.getByTestId(mark)).toBeVisible();
  expect(await readDoor(page)).toEqual(open);
  expect(await visited(page, session)).toEqual(before);
}

for (const [file, slowdowns] of [
  ['action-popup.html', [1, 6]],
  ['index.html', [1]],
] as const)
  for (const slowdown of slowdowns)
    for (const [name, place] of Object.entries(places)) {
      if (file === 'action-popup.html' && place.path === '/send') continue;
      test(`the wallet opens after Lock with one password: ${name} in ${file}, processor ${slowdown}x slower`, async ({
        context,
        page: first,
        extensionId,
        onboardingPage,
      }) => {
        await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
        await first.goto(`chrome-extension://${extensionId}/index.html`);
        await onboardingPage.signInWithTestAccount(extensionId);

        const { page, homePage } = await openWindow(first, file);
        if (file === 'action-popup.html') await page.setViewportSize({ width: 390, height: 600 });
        const session = await context.newCDPSession(page);
        await session.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
        await homePage.waitForHomePageReady();
        await closeOnceAnswered(first);
        if (file === 'action-popup.html')
          expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([390, 600]);

        await place.open(page, homePage);
        // The address changes before the page is drawn, and each page has a menu of its own.
        await expect(page.getByTestId(place.mark)).toBeVisible();
        const before = await visited(page, session);
        const field = page.getByTestId(SettingsSelectors.EnterPasswordInput);
        const button = page.getByTestId(SettingsSelectors.UnlockWalletBtn);

        await place.lock(page, homePage);
        await field.waitFor();
        expect(await readDoor(page)).toEqual(closed);
        expect(await visited(page, session)).toEqual([...before.slice(0, -1), '/unlock']);
        await field.fill(TEST_PASSWORD);
        await button.click();
        await expectOpen(page, session, place, before);

        // A wrong password leaves the page as it is, for the right one.
        await place.lock(page, homePage);
        await field.fill('another password');
        await button.click();
        await expect(page.getByText('The password you entered is invalid')).toBeVisible();
        expect(await readDoor(page)).toEqual(closed);
        await field.fill(TEST_PASSWORD);
        await button.click();
        await expectOpen(page, session, place, before);
        // An empty window stays: on Linux the browser ends with its last one, and the fixtures
        // still ask it.
        await context.newPage();
        await closeOnceAnswered(page);
      });
    }
