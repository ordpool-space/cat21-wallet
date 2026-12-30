import { type BrowserContext, type Page, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { GlobalPage } from '@tests/page-object-models/global.page';
import { HomePage } from '@tests/page-object-models/home.page';
import {
  OnboardingPage,
  TEST_ACCOUNT_SECRET_KEY,
  publicTestFingerprint,
} from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { walletIdOf } from '@shared/storage/wallet-of-window';

import {
  closeOnceAnswered,
  followRequests,
  unlessClosed,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * A window writes only the wallet it was opened with. Two real windows of the built
 * extension share the browser's storage; the storage is read in the service worker, which
 * writes none of what is compared.
 */

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4822/';
/**
 * Opening a wallet turns the password into a key first, storing one does it twice: to encrypt,
 * and to check that the password opens it. A busy machine takes over three seconds for each.
 */
const afterPassword = { timeout: 60_000 };
/** The BIP39 test vector of sixteen bytes 0x7f, public. */
const otherSecretKey =
  'legal winner thank year wave sausage worth useful legal winner thank yellow';

/** The wallet as it is stored: its name, its key and its accounts as text. */
async function readStored(context: BrowserContext) {
  const worker =
    context.serviceWorkers().find(found => found.url().startsWith('chrome-extension://')) ??
    (await context.waitForEvent('serviceworker'));
  const { root, ...stored } = await worker.evaluate(async () => {
    const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
    return {
      root,
      wallets: root?.softwareKeys?.ids ?? [],
      key: JSON.stringify(root?.softwareKeys ?? null),
      accounts: JSON.stringify(root?.chains?.stx ?? null),
    };
  });
  return { ...stored, id: walletIdOf(root) };
}

/**
 * Windows that hear nothing: neither a message of the wallet nor what the browser tells of
 * the storage. The popup and every page opened with `?deaf` are such windows.
 */
async function deafenWindows(context: BrowserContext) {
  await context.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:') return;
    if (location.pathname !== '/popup.html' && location.search !== '?deaf') return;
    chrome.runtime.onMessage.addListener = () => undefined;
    chrome.storage.onChanged.addListener = () => undefined;
  });
}

async function openWindow(context: BrowserContext, extensionId: string, search = '') {
  const page = await context.newPage();
  await new GlobalPage(page).routeApiCalls();
  await page.goto(`chrome-extension://${extensionId}/index.html${search}`);
  return { page, home: new HomePage(page), onboarding: new OnboardingPage(page) };
}

/** Something a person changes in a window, which it stores with its whole state. */
function raiseAccounts(page: Page, fingerprint: string, index: number) {
  return page.evaluate(
    ([name, highest]) => window.debug.setHighestAccountIndex(String(name), Number(highest)),
    [fingerprint, index]
  );
}

async function openSite(context: BrowserContext) {
  await connectSite(context, siteUrl);
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);
  return {
    async signMessage(message: string) {
      const popupOpens = context.waitForEvent('page');
      const answer: Promise<unknown> = site.evaluate(
        `window.Cat21Provider.request('signMessage', ${JSON.stringify({ message })}).catch(error => error)`
      );
      const popup = await popupOpens;
      const sign = popup.getByRole('button', { name: 'Sign', exact: true });
      await expect(sign).toBeVisible();
      return { popup, sign, answer };
    },
  };
}

test.describe('a wallet that ends in another window', () => {
  test('a removed one stays removed, and its window shows none', async ({
    context,
    extensionId,
    globalPage,
    onboardingPage,
    page,
  }) => {
    test.slow();
    followRequests(context);
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithPublicTestWallet(extensionId);
    const second = await openWindow(context, extensionId);
    await second.home.waitForHomePageReady();
    expect(await readStored(context)).toMatchObject({
      id: expect.any(String),
      wallets: [publicTestFingerprint],
    });

    // Signing out can close the other window.
    await waitForOpenRequests(page, []);
    await second.home.signOut();
    await expect(second.page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
    // The browser closes the window, or the window shows no page of that wallet any more.
    await expect
      .poll(
        async () =>
          (await unlessClosed(page, () => page.getByTestId('old-window').isVisible())) ?? true
      )
      .toBe(true);
    const stored = await readStored(context);
    expect(stored.id).toBeNull();
    expect(stored.wallets).toEqual([]);
  });

  for (const [name, secretKey] of [
    ['another wallet', otherSecretKey],
    ['the same Secret Key again', TEST_ACCOUNT_SECRET_KEY],
  ]) {
    test(`${name}: a window that heard nothing writes and signs nothing`, async ({
      context,
      extensionId,
      globalPage,
      onboardingPage,
      page,
    }) => {
      test.setTimeout(180_000);
      followRequests(context);
      await deafenWindows(context);
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithPublicTestWallet(extensionId);
      const before = await readStored(context);
      const older = await openWindow(context, extensionId, '?deaf');
      await older.home.waitForHomePageReady();
      const site = await openSite(context);
      const request = await site.signMessage('for the wallet before');

      const newer = await openWindow(context, extensionId);
      await newer.home.waitForHomePageReady();
      // Signing out can close the first window too.
      await waitForOpenRequests(page, []);
      await newer.home.signOut();
      await newer.onboarding.signInExistingUser(secretKey);
      await expect.poll(async () => (await readStored(context)).id).not.toBe(before.id);
      // The search for accounts writes once more when it ends: its note goes.
      await expect
        .poll(async () => (await readStored(context)).accounts, { timeout: 60_000 })
        .not.toContain('isSearchOpen');
      const stored = await readStored(context);
      expect(stored.wallets).toHaveLength(1);

      // The request of the older window: nothing is signed, and the site hears it once.
      await request.sign.click();
      await expect(
        request.popup
          .getByTestId('old-window')
          .getByText(/Then close this window and start again on the site/u)
      ).toBeVisible();
      await closeOnceAnswered(request.popup);
      const refused = await request.answer;
      expect(refused).toHaveProperty('error');
      expect(refused).not.toHaveProperty('result');

      // The older window asks to store its state and finds the other wallet. It stays, shows
      // its own Secret Key for its password, and opens the stored wallet once it is reloaded.
      const loads: string[] = [];
      older.page.on('load', () => loads.push('load'));
      await raiseAccounts(older.page, publicTestFingerprint, 7);
      const notice = older.page.getByTestId('old-window');
      await expect(notice).toBeVisible();
      await expect(older.page.getByTestId(HomePageSelectors.HomePageContainer)).toHaveCount(0);
      await notice.getByRole('button', { name: 'View Secret Key' }).click();
      await notice.getByLabel('Enter your password').first().fill(TEST_PASSWORD);
      await notice.getByRole('button', { name: 'Continue' }).click();
      await expect(notice.getByTestId(OnboardingSelectors.SecretKey).first()).toBeVisible(
        afterPassword
      );
      expect(await readStored(context)).toEqual(stored);
      expect(loads).toEqual([]);
      await notice.getByRole('button', { name: 'Reload' }).click();
      await expect(older.page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
      expect(await readStored(context)).toMatchObject({ id: stored.id, key: stored.key });

      // The newer window still writes and signs.
      const [fingerprint] = stored.wallets;
      await raiseAccounts(newer.page, fingerprint, 5);
      await expect
        .poll(async () => (await readStored(context)).accounts)
        .toContain('"highestAccountIndex":5');
      // The connection went with the wallet before.
      await connectSite(context, siteUrl);
      const next = await site.signMessage('for the wallet now');
      await next.sign.click();
      expect(await next.answer).toHaveProperty('result.signature');
    });
  }
});

test.describe('a window that was opened before there was a wallet', () => {
  test('leaves the wallet another one made, on every way to one of its own', async ({
    context,
    extensionId,
    globalPage,
  }) => {
    test.setTimeout(180_000);
    await deafenWindows(context);
    await globalPage.setupAndUseApiCalls(extensionId);
    const welcome = await openWindow(context, extensionId, '?deaf');
    await expect(welcome.page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
    const password = await openWindow(context, extensionId, '?deaf');
    await password.page.getByTestId(OnboardingSelectors.SignUpBtn).click();
    await password.page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
    await password.page.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn).click();
    const input = password.page.getByTestId(OnboardingSelectors.NewPasswordInput);
    await input.fill(TEST_PASSWORD);
    await expect(password.page.getByTestId(OnboardingSelectors.SetPasswordBtn)).toBeEnabled();

    const maker = await openWindow(context, extensionId);
    await maker.onboarding.signInExistingUser();
    await expect.poll(async () => (await readStored(context)).id).toEqual(expect.any(String));
    const { id, key } = await readStored(context);

    await password.page.getByTestId(OnboardingSelectors.SetPasswordBtn).click();
    await expect(
      password.page.getByText('This Secret Key was not saved in this browser.').first()
    ).toBeVisible(afterPassword);
    expect(await readStored(context)).toMatchObject({ id, key });

    await welcome.page.getByTestId(OnboardingSelectors.SignUpBtn).click();
    await expect(
      welcome.page.getByText('A wallet is already stored in this browser.')
    ).toBeVisible();
    expect(await readStored(context)).toMatchObject({ id, key });
    await welcome.page.getByRole('button', { name: 'Open it' }).click();
    await expect(welcome.page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
    expect(await readStored(context)).toMatchObject({ id, key });
  });

  test('keeps a new Secret Key on the screen until the person goes on', async ({
    context,
    extensionId,
    globalPage,
  }) => {
    test.slow();
    await globalPage.setupAndUseApiCalls(extensionId);
    const writer = await openWindow(context, extensionId);
    await writer.page.getByTestId(OnboardingSelectors.SignUpBtn).click();
    await writer.page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
    const words = await writer.page.getByTestId(OnboardingSelectors.SecretKey).allInnerTexts();
    expect(words).toHaveLength(24);

    const maker = await openWindow(context, extensionId);
    await maker.onboarding.signInExistingUser();
    await expect(writer.page.getByTestId('old-window')).toBeVisible();
    expect(await writer.page.getByTestId(OnboardingSelectors.SecretKey).allInnerTexts()).toEqual(
      words
    );
    // These words are stored nowhere, so no button of the notice leads away from them.
    await expect(writer.page.getByRole('button', { name: 'Show Secret Key' })).toBeVisible();
    await expect(writer.page.getByRole('button', { name: 'Reload' })).toHaveCount(0);
    await writer.page.reload();
    await expect(writer.page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
  });
});

test('a Secret Key on the screen goes when the wallet is locked in another window', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  page,
  settingsPage,
}) => {
  test.slow();
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  const second = await openWindow(context, extensionId);
  await second.home.waitForHomePageReady();
  await settingsPage.openViewSecretKeyPage();
  await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  await expect(page.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn)).toBeVisible(
    afterPassword
  );

  await waitForOpenRequests(page, []);
  const isClosed = page.waitForEvent('close');
  await second.home.lock();
  await isClosed;
  await expect(second.page.getByTestId(SettingsSelectors.EnterPasswordInput)).toBeVisible();
});

test('"Forgot password?" changes nothing before the new password is set', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  homePage,
  page,
}) => {
  test.slow();
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
  await homePage.lock();
  const before = await readStored(context);

  const { page: other, onboarding } = await openWindow(context, extensionId);
  await other.getByText('Forgot password?').click();
  await onboarding.enterMnemonicKey(otherSecretKey);
  await other.getByTestId(OnboardingSelectors.SignInBtn).click();
  await expect(other.getByText(/^This Secret Key belongs to a different wallet/u)).toBeVisible();
  const [secretKey, password] = await other.getByRole('checkbox').all();
  await secretKey.click();
  await password.click();
  await other.getByRole('button', { name: 'Remove and restore' }).click();
  await expect(other.getByTestId(OnboardingSelectors.NewPasswordInput)).toBeVisible();
  await closeOnceAnswered(other);

  expect(await readStored(context)).toEqual(before);
  await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible(afterPassword);
});

test('a stored wallet opens with its password in two windows and keeps its bytes', async ({
  context,
  extensionId,
  globalPage,
  onboardingPage,
  homePage,
  page,
}) => {
  test.slow();
  followRequests(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await onboardingPage.signInWithTestAccount(extensionId);
  await homePage.lock();
  await waitForOpenRequests(page, []);
  await page.goto('about:blank');
  const { id, key } = await readStored(context);
  expect(id).toEqual(expect.any(String));

  const windows = await Promise.all([1, 2].map(() => openWindow(context, extensionId)));
  for (const { page: opened } of windows) {
    await opened.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
    await opened.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
    await expect(opened.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible(
      afterPassword
    );
    await closeOnceAnswered(opened);
  }
  expect(await readStored(context)).toMatchObject({ id, key });
});
