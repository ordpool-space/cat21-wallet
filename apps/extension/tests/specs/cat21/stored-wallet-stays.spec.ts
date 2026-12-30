import { type BrowserContext, type Page, type Request, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { HomePage } from '@tests/page-object-models/home.page';
import { OnboardingPage } from '@tests/page-object-models/onboarding.page';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { RouteUrls } from '@shared/route-urls';

import { test } from '../../fixtures/fixtures';

/**
 * Two real tabs of the built extension over one storage. The storage is read in the service
 * worker, which writes none of what is compared.
 */

/** BIP39 reference vectors, public. */
const firstWords =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const otherWords = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

async function worker(context: BrowserContext) {
  let [background] = context.serviceWorkers();
  if (!background) background = await context.waitForEvent('serviceworker');
  return background;
}
async function readStored(context: BrowserContext) {
  return (await worker(context)).evaluate(async () => {
    const root = (await chrome.storage.local.get('persist:root'))['persist:root'];
    return {
      wallets: root?.softwareKeys?.ids ?? [],
      keys: JSON.stringify(root?.softwareKeys ?? null),
    };
  });
}
/**
 * Opened with `chrome.tabs.create`, as the wallet opens its own tabs. The routes of the context
 * answer its requests, also one that is under way when the tab closes.
 */
async function openTab(context: BrowserContext, search = '') {
  const opened = context.waitForEvent('page');
  await (
    await worker(context)
  ).evaluate(async query => {
    await chrome.tabs.create({ url: chrome.runtime.getURL(`index.html${query}`) });
  }, search);
  const page = await opened;
  const underWay = new Set<Request>();
  page.on('request', request => void underWay.add(request));
  page.on('requestfinished', request => void underWay.delete(request));
  page.on('requestfailed', request => void underWay.delete(request));
  await page.waitForLoadState();
  return { page, underWay, home: new HomePage(page), onboarding: new OnboardingPage(page) };
}
async function openTabWithoutWallet(context: BrowserContext, search = '') {
  const tab = await openTab(context, search);
  await expect(tab.page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
  // Whatever settings a new wallet starts with, the monitor opens no WebSocket in this test.
  await tab.page.evaluate(() => window.debug.keepNotificationsOff());
  return tab;
}
/**
 * A tab opened with `?waits` is not told of the storage or by the other tabs. The browser tells a
 * tab after the write, and a busy or frozen one later still, so a person can click before that.
 */
async function holdNewsForWaitingTabs(context: BrowserContext) {
  await context.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:' || location.search !== '?waits') return;
    chrome.storage.onChanged.addListener = () => undefined;
    chrome.runtime.onMessage.addListener = () => undefined;
  });
}
async function unlock(page: Page) {
  await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  await new HomePage(page).waitForHomePageReady();
}
async function toPassword(page: Page) {
  await page.getByTestId(OnboardingSelectors.SignUpBtn).click();
  await page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
  await page.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn).click();
  await page.getByTestId(OnboardingSelectors.NewPasswordInput).fill(TEST_PASSWORD);
  await expect(page.getByTestId(OnboardingSelectors.SetPasswordBtn)).toBeEnabled();
}

/** "Forgot password?" with another Secret Key, up to the question about the stored wallet. */
async function toQuestion({ page, onboarding }: { page: Page; onboarding: OnboardingPage }) {
  await page.evaluate(route => {
    window.location.hash = `#${route}`;
  }, RouteUrls.ForgotPassword);
  await onboarding.enterMnemonicKey(otherWords);
  await page.getByTestId(OnboardingSelectors.SignInBtn).click();
}
async function goOn(page: Page) {
  await expect(page.getByRole('button', { name: 'Remove and restore' })).toBeVisible();
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.getByRole('button', { name: 'Remove and restore' }).click();
}
async function replaceWallet(tab: { page: Page; onboarding: OnboardingPage }) {
  await toQuestion(tab);
  await goOn(tab.page);
  await tab.onboarding.setPassword();
}

// Here, so that it counts for the start of the browser too.
test.slow();
test.beforeEach(async ({ extensionId, globalPage }) => {
  await globalPage.setupAndUseApiCalls(extensionId);
});

const ways = {
  'Create new wallet': async ({ page }: { page: Page }) => {
    await page.getByTestId(OnboardingSelectors.SignUpBtn).click();
  },
  'Use existing key': async ({ page, onboarding }: { page: Page; onboarding: OnboardingPage }) => {
    await onboarding.signInMnemonicKey(otherWords);
    await page.getByTestId(OnboardingSelectors.SignInBtn).click();
  },
};
for (const [name, take] of Object.entries(ways)) {
  test(`a stored wallet stays when a tab opened before it takes "${name}"`, async ({ context }) => {
    await holdNewsForWaitingTabs(context);
    const older = await openTabWithoutWallet(context, '?waits');
    const maker = await openTabWithoutWallet(context);
    await maker.onboarding.signInExistingUser(firstWords);
    const stored = await readStored(context);
    expect(stored.wallets).toHaveLength(1);

    // It shows the page it was opened with.
    await expect(older.page.getByText('A wallet is already stored in this browser.')).toHaveCount(
      0
    );
    await take(older);
    await expect(older.page.getByText('A wallet is already stored in this browser.')).toBeVisible();
    expect(await readStored(context)).toEqual(stored);
    expect([older.page.isClosed(), maker.page.isClosed()]).toEqual([false, false]);
    await maker.home.lock();
    await unlock(maker.page);
  });
}

test('a tab opened before a wallet was stored says so by itself', async ({ context }) => {
  const older = await openTabWithoutWallet(context);
  const maker = await openTabWithoutWallet(context);
  await maker.onboarding.signInExistingUser(firstWords);
  const stored = await readStored(context);
  expect(stored.wallets).toHaveLength(1);

  await expect(older.page.getByText('A wallet is already stored in this browser.')).toBeVisible();
  await expect(older.page.getByTestId(OnboardingSelectors.SignUpBtn)).toHaveCount(0);
  await expect(older.page.getByTestId(OnboardingSelectors.SignInLink)).toHaveCount(0);
  await older.page.getByRole('button', { name: 'Open it' }).click();
  await older.home.waitForHomePageReady();
  expect(await readStored(context)).toEqual(stored);
});

test('a stored wallet stays through "Forgot password?" until another one is stored', async ({
  context,
}) => {
  const maker = await openTabWithoutWallet(context);
  await maker.onboarding.signInExistingUser(firstWords);
  const other = await openTab(context);
  await other.home.waitForHomePageReady();
  const stored = await readStored(context);

  const { page } = maker;
  await toQuestion(maker);
  await expect(
    page.getByText('This Secret Key belongs to a different wallet than the one stored')
  ).toBeVisible();
  expect(await readStored(context)).toEqual(stored);
  await goOn(page);
  await expect(page.getByTestId(OnboardingSelectors.NewPasswordInput)).toBeVisible();
  expect(await readStored(context)).toEqual(stored);

  await maker.onboarding.setPassword();
  await maker.home.waitForHomePageReady();
  const next = await readStored(context);
  expect(next.wallets).toHaveLength(1);
  expect(next.wallets).not.toEqual(stored.wallets);
  // It may be the last place that shows the wallet before.
  expect(other.page.isClosed()).toBe(false);
  await maker.home.lock();
  await unlock(page);
  expect(await readStored(context)).toEqual(next);
});

test('another Secret Key entered in a new window of a locked wallet needs both ticks first', async ({
  context,
}) => {
  const maker = await openTabWithoutWallet(context);
  await maker.onboarding.signInExistingUser(firstWords);
  await maker.home.lock();
  const stored = await readStored(context);
  expect(stored.wallets).toHaveLength(1);

  const { page, onboarding } = await openTab(context);
  await expect(page.getByTestId(SettingsSelectors.EnterPasswordInput)).toBeVisible();
  await page.getByText('Forgot password?').click();
  await onboarding.enterMnemonicKey(otherWords);
  await page.getByTestId(OnboardingSelectors.SignInBtn).click();

  const goesOn = page.getByRole('button', { name: 'Remove and restore' });
  await expect(goesOn).toBeDisabled();
  const ticks = page.getByRole('checkbox');
  await expect(ticks).toHaveCount(2);
  for (const only of [0, 1]) {
    await ticks.nth(only).check();
    await expect(goesOn).toBeDisabled();
    await ticks.nth(only).uncheck();
  }
  await expect(page.getByTestId(OnboardingSelectors.NewPasswordInput)).toHaveCount(0);
  expect(await readStored(context)).toEqual(stored);

  await ticks.nth(0).check();
  await ticks.nth(1).check();
  await goesOn.click();
  await expect(page.getByTestId(OnboardingSelectors.NewPasswordInput)).toBeVisible();
  // It gives way when the new password is set, not before.
  expect(await readStored(context)).toEqual(stored);
});

test('a tab with another wallet than the stored one stays open, whatever the other tab does', async ({
  context,
}) => {
  const maker = await openTabWithoutWallet(context);
  await maker.onboarding.signInExistingUser(firstWords);
  // Opened after it, so it shows the same wallet.
  const other = await openTab(context);
  await other.home.waitForHomePageReady();
  await replaceWallet(maker);
  await maker.home.waitForHomePageReady();

  // Both wallets have an account 0.
  await maker.home.switchAccount(0);
  await maker.home.lock();
  await unlock(maker.page);
  await maker.home.signOut();
  await expect(maker.page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
  expect((await readStored(context)).wallets).toEqual([]);

  expect(other.page.isClosed()).toBe(false);
  const notice = other.page.getByTestId('old-window');
  await notice.getByRole('button', { name: 'View Secret Key' }).click();
  await notice.getByLabel('Enter your password').fill(TEST_PASSWORD);
  await notice.getByRole('button', { name: 'Continue' }).click();
  await other.page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
  const shown = await other.page.getByTestId(OnboardingSelectors.SecretKey).allTextContents();
  expect(shown.join(' ')).toBe(firstWords);
});

test('the address of the Secret Key in a tab with another wallet shows the way to it', async ({
  context,
}) => {
  const maker = await openTabWithoutWallet(context);
  await maker.onboarding.signInExistingUser(firstWords);
  const other = await openTab(context);
  await other.home.waitForHomePageReady();
  await replaceWallet(maker);
  await maker.home.waitForHomePageReady();

  await other.page.evaluate(route => {
    window.location.hash = `#${route}`;
  }, RouteUrls.ViewSecretKey);
  await expect(other.page).toHaveURL(new RegExp(`#${RouteUrls.ViewSecretKey}$`, 'u'));
  const notice = other.page.getByTestId('old-window');
  await expect(notice.getByRole('button', { name: 'View Secret Key' })).toBeVisible();
  await expect(other.page.getByTestId(SettingsSelectors.EnterPasswordInput)).toHaveCount(0);
});

test('a tab with the same wallet closes when the other one locks it', async ({ context }) => {
  const maker = await openTabWithoutWallet(context);
  await maker.onboarding.signInExistingUser(firstWords);
  const same = await openTab(context);
  await same.home.waitForHomePageReady();
  // No request of the tab is cut off when it closes.
  await expect.poll(() => [...same.underWay].map(request => request.url())).toEqual([]);
  const closes = same.page.waitForEvent('close');
  await maker.home.lock();
  await closes;
  await unlock(maker.page);
});

test('one of two tabs that save in the same moment stores its wallet', async ({ context }) => {
  const tabs = [await openTabWithoutWallet(context), await openTabWithoutWallet(context)];
  for (const { page } of tabs) {
    await page.bringToFront();
    await toPassword(page);
  }
  await Promise.all(
    tabs.map(({ page }) =>
      page.getByTestId(OnboardingSelectors.SetPasswordBtn).evaluate(button => {
        if (!(button instanceof HTMLElement)) throw new Error('The button is no element');
        button.click();
      })
    )
  );
  const refused = 'This Secret Key was not saved in this browser.';
  async function ends() {
    const found = tabs.map(async ({ page }) => {
      // The notice above the page says it too, until the page has said it itself.
      const said = page.getByText(refused).filter({ visible: true });
      if ((await said.count()) > 0) return 'refused';
      return page.url().includes(RouteUrls.SetPassword) ? 'open' : 'stored';
    });
    return (await Promise.all(found)).sort();
  }
  // Check branch: the wallet keeps both places, so the query meets both.
  await expect
    .poll(
      async () =>
        Math.max(...(await Promise.all(tabs.map(({ page }) => page.getByText(refused).count())))),
      {
        timeout: 60_000,
      }
    )
    .toBe(2);
  await expect.poll(ends, { timeout: 60_000 }).toEqual(['refused', 'stored']);
  const stored = await readStored(context);
  expect(stored.wallets).toHaveLength(1);
});

test('a tab that closes while it saves leaves no half wallet, and another one can save', async ({
  context,
}) => {
  const leaving = await openTabWithoutWallet(context);
  await toPassword(leaving.page);
  const closed = leaving.page.waitForEvent('close');
  await leaving.page.getByTestId(OnboardingSelectors.SetPasswordBtn).click();
  await leaving.page.close();
  await closed;
  const { wallets } = await readStored(context);
  expect(wallets).toEqual([]);

  const next = await openTabWithoutWallet(context);
  await next.onboarding.signInExistingUser(firstWords);
  expect((await readStored(context)).wallets).toHaveLength(1);
});

test('a tab that closes while its wallet is being written frees the storage for another one', async ({
  context,
}) => {
  const leaving = await openTabWithoutWallet(context);
  await toPassword(leaving.page);
  // The write of the wallet is held in this tab, inside the lock over the storage.
  const isInPlace = await leaving.page.evaluate(() => {
    const { local } = chrome.storage;
    const set = local.set.bind(local);
    async function hold(items: Record<string, unknown>) {
      if (!JSON.stringify(items).includes('encryptedSecretKey')) return set(items);
      document.documentElement.dataset.write = 'held';
      return new Promise<void>(() => undefined);
    }
    local.set = hold;
    return chrome.storage.local.set === hold;
  });
  expect(isInPlace).toBe(true);
  const before = await readStored(context);
  await leaving.page.getByTestId(OnboardingSelectors.SetPasswordBtn).click();
  await expect(leaving.page.locator('html')).toHaveAttribute('data-write', 'held', {
    timeout: 60_000,
  });
  async function lockHolders() {
    return (await worker(context)).evaluate(async () => {
      const { held = [] } = await navigator.locks.query();
      return held.filter(({ name }) => name === 'cat21-stored-wallet').length;
    });
  }
  expect(await lockHolders()).toBe(1);

  await leaving.page.close();
  await expect.poll(lockHolders).toBe(0);
  expect(before.wallets).toEqual([]);
  expect(await readStored(context)).toEqual(before);

  const next = await openTabWithoutWallet(context);
  await next.onboarding.signInExistingUser(firstWords);
  expect((await readStored(context)).wallets).toHaveLength(1);
  await next.home.lock();
  await unlock(next.page);
});
