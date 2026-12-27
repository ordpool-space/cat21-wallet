import { type BrowserContext, type Page, expect } from '@playwright/test';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import {
  TEST_ACCOUNT_SECRET_KEY,
  getPublicTestWalletState,
  getTestSoftwareAccountDefaultWalletState,
  makeLedgerTestAccountWalletState,
  publicTestFingerprint,
} from '@tests/page-object-models/onboarding.page';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { noticedStarts, startSentences, stoppedStarts } from '@tests/unit/start-states';

import { copiedWalletOf } from '@shared/storage/wallet-copy';
import { WALLET_NOTES_KEY, noNotes } from '@shared/storage/wallet-notes';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import { followRequests, waitForOpenRequests } from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';
import { buildWithSecondCopy } from '../../fixtures/second-copy-build';
import { takeUxPicture } from '../../fixtures/ux-picture';

/*
 * The second copy of the stored wallet in the real browser: its storage, its database, its locks,
 * a window and the service worker. The build is a copy of the finished one with the switch on.
 */
const build = buildWithSecondCopy();
test.use({ extensionPath: build.extensionPath });
test.beforeAll(() => build.make());
test.afterAll(() => build.remove());

const ROOT = 'persist:root';
const silentFlag = 'spec-copy-silent';
const sizes = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];

type Root = Record<string, unknown>;
interface InBrowser {
  root?: Root;
  notes?: unknown;
  record?: { version: number; wallet: unknown; gone: string[] };
}

const another: Root = getTestSoftwareAccountDefaultWalletState();
const ledger: Root = makeLedgerTestAccountWalletState(['bitcoin']);
/** What the fixture stores before the first page: settings, and no wallet. */
const noWallet: Root = {
  settings: { isNotificationsEnabled: false },
  _persist: { version: 3, rehydrated: true },
};
function idOf(root: Root) {
  const id = walletIdOf(root);
  if (typeof id !== 'string') throw new Error('The state of the test holds no wallet');
  return id;
}
function copyOf(root: Root | null, gone: string[] = []) {
  return { version: 1, wallet: root && copiedWalletOf(root), gone };
}

function workerOf(context: BrowserContext) {
  const worker = context
    .serviceWorkers()
    .find(({ url }) => url().startsWith('chrome-extension://'));
  if (!worker) throw new Error('The extension has no service worker');
  return worker;
}

/** Puts exactly this into the browser, while no window of the wallet is open. */
async function lay(context: BrowserContext, { root = noWallet, notes, record }: InBrowser) {
  await workerOf(context).evaluate(
    async ({ entries, record }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('cat21-wallet-copy');
        request.onupgradeneeded = () => request.result.createObjectStore('copy');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error(request.error?.message));
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('copy', 'readwrite');
        if (record) transaction.objectStore('copy').put(record, 'wallet');
        else transaction.objectStore('copy').delete('wallet');
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(new Error(transaction.error?.message));
      });
      database.close();
      await chrome.storage.session.clear();
      await chrome.storage.local.clear();
      await chrome.storage.local.set(entries);
    },
    {
      entries: { [ROOT]: root, ...(notes !== undefined && { [WALLET_NOTES_KEY]: notes }) },
      record,
    }
  );
}

async function inBrowser(context: BrowserContext) {
  const { entries, record } = await workerOf(context).evaluate(async () => {
    const record = await new Promise<unknown>((resolve, reject) => {
      const request = indexedDB.open('cat21-wallet-copy');
      request.onupgradeneeded = () => request.result.createObjectStore('copy');
      request.onerror = () => reject(new Error(request.error?.message));
      request.onsuccess = () => {
        const database = request.result;
        const read = database.transaction('copy').objectStore('copy').get('wallet');
        read.onerror = () => reject(new Error(read.error?.message));
        read.onsuccess = () => {
          database.close();
          resolve(read.result);
        };
      };
    });
    return { entries: await chrome.storage.local.get(null), record };
  });
  const root: unknown = entries[ROOT];
  return { id: walletIdOf(root), notes: entries[WALLET_NOTES_KEY], record, root };
}

/** While the flag is set, the database of the copy fails in the pages of the wallet. */
async function letCopyFail(context: BrowserContext) {
  await context.addInitScript(flag => {
    if (location.protocol !== 'chrome-extension:' || localStorage.getItem(flag) === null) return;
    const open = IDBFactory.prototype.open;
    Object.defineProperty(IDBFactory.prototype, 'open', {
      value(this: IDBFactory, name: string, version?: number) {
        if (name === 'cat21-wallet-copy') throw new DOMException('IO error', 'UnknownError');
        return open.call(this, name, version);
      },
    });
  }, silentFlag);
}
async function setCopySilent(page: Page, isSilent: boolean) {
  await page.evaluate(
    ({ flag, isSilent }) =>
      isSilent ? localStorage.setItem(flag, 'yes') : localStorage.removeItem(flag),
    { flag: silentFlag, isSilent }
  );
}

async function openWallet(page: Page, extensionId: string) {
  await page.goto('about:blank');
  await page.goto(`chrome-extension://${extensionId}/index.html`);
}
function buttonsOf(page: Page) {
  return page.getByRole('button').allTextContents();
}
async function removeWallet(page: Page, name = 'Remove wallet') {
  await page.getByRole('button', { name }).click();
  await page.getByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox).click();
  await page.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable).click();
  await page.getByTestId(SettingsSelectors.BtnSignOutActuallyDeleteWallet).click();
}
async function unlock(page: Page) {
  // A wallet from its copy has the default settings, and so notifications on.
  await page.evaluate(() => window.debug.keepNotificationsOff());
  await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
  await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
  // The key is stretched from the password first. That can last longer than an expectation waits.
  await page.getByTestId(HomePageSelectors.HomePageContainer).waitFor();
}
/** The page as a person sees it, in every size: nothing is cut off at the side. */
async function takeInEverySize(page: Page, name: string) {
  for (const size of sizes) {
    await page.setViewportSize(size);
    const tooWide = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(tooWide, `${name} at ${size.width}`).toBeLessThanOrEqual(0);
    await takeUxPicture(page, `second-copy-${name}-${size.width}`);
  }
}
function pictureName(name: string) {
  return name.toLowerCase().replace(/[^a-z]+/gu, '-');
}

let own: Root;
test.beforeEach(async ({ context, extensionId, globalPage, page }) => {
  test.slow();
  own = await getPublicTestWalletState();
  followRequests(context);
  await letCopyFail(context);
  await globalPage.setupAndUseApiCalls(extensionId);
  await expect(page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
  await waitForOpenRequests(page, []);
});

test('an installation is noted, and nothing is in the copy', async ({ context }) => {
  await expect
    .poll(async () => (await inBrowser(context)).notes)
    .toEqual({ ...noNotes, isEmptyOnPurpose: true });
  expect((await inBrowser(context)).record).toBeUndefined();
});

test.describe('a start that stops', () => {
  for (const [name, state] of Object.entries(stoppedStarts)) {
    test(`says why and changes nothing: ${name}`, async ({ context, extensionId, page }) => {
      const damaged = {
        ...own,
        softwareKeys: {
          ids: [publicTestFingerprint],
          entities: { [publicTestFingerprint]: { type: 'software', id: publicTestFingerprint } },
        },
      };
      const root = { wallet: own, ledger, damaged, none: noWallet }[state.stored];
      const notes = {
        none: undefined,
        'names the stored wallet gone': { ...noNotes, gone: [idOf(own)] },
        unreadable: { gone: 'no list' },
      }[state.notes];
      const copied = { none: undefined, own, another, silent: another }[state.copy];
      await setCopySilent(page, state.copy === 'silent');
      await page.goto('about:blank');
      await lay(context, { root, notes, record: copied && copyOf(copied) });
      const before = await inBrowser(context);

      await openWallet(page, extensionId);
      await expect(page.getByRole('alert')).toHaveText(startSentences[state.sentence]);
      await expect.poll(() => buttonsOf(page)).toEqual(state.buttons);
      await takeInEverySize(page, `stop-${pictureName(name)}`);
      expect(await inBrowser(context)).toEqual(before);
    });
  }
});

test.describe('a start that opens and says something', () => {
  for (const [name, state] of Object.entries(noticedStarts)) {
    test(name, async ({ context, extensionId, page }) => {
      const isSilent = state.copy === 'silent';
      await setCopySilent(page, isSilent);
      await page.goto('about:blank');
      await lay(context, { root: isSilent ? own : noWallet, record: copyOf(own) });

      await openWallet(page, extensionId);
      const notice = page.getByTestId(isSilent ? 'wallet-copy-not-read' : 'wallet-came-back');
      await expect(notice).toHaveText(startSentences[state.sentence]);
      await expect(page.getByTestId(SettingsSelectors.EnterPasswordInput)).toBeVisible();
      await takeInEverySize(page, `notice-${pictureName(name)}-locked`);
      expect((await inBrowser(context)).id).toBe(idOf(own));

      await unlock(page);
      await expect(notice).toHaveText(startSentences[state.sentence]);
      await takeInEverySize(page, `notice-${pictureName(name)}-home`);
      await notice.getByRole('button', { name: 'Close' }).click();
      await expect(notice).toHaveCount(0);
      await waitForOpenRequests(page, []);

      // The one that came back is not said again. A silent copy is, while it is silent.
      await openWallet(page, extensionId);
      await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
      await expect(notice).toHaveCount(isSilent ? 1 : 0);
    });
  }
});

test('a wallet a person restores is in the copy, and comes back once the storage is lost', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await onboardingPage.signInExistingUser();
  const { id, notes, record, root } = await inBrowser(context);
  expect(notes).toEqual(noNotes);
  // The encrypted key and its salt, and nothing else.
  expect(record).toEqual({ version: 1, wallet: copiedWalletOf(root), gone: [] });
  expect(id).toEqual(expect.any(String));
  await waitForOpenRequests(page, []);
  await page.goto('about:blank');
  await workerOf(context).evaluate(() => chrome.storage.local.clear());

  await openWallet(page, extensionId);
  await expect(page.getByTestId('wallet-came-back')).toHaveText(startSentences.E);
  // Locked, although the browser still had the unlock of before.
  await expect(page.getByTestId(SettingsSelectors.EnterPasswordInput)).toBeVisible();
  expect((await inBrowser(context)).id).toBe(id);
  await unlock(page);
});

test('beside another wallet the person sees the words, removes the stored one, and the other comes back', async ({
  context,
  extensionId,
  page,
}) => {
  await page.goto('about:blank');
  await lay(context, { root: own, record: copyOf(another) });
  await openWallet(page, extensionId);
  await page.getByTestId('stored-wallet-view-secret-key').click();
  await takeInEverySize(page, 'words-password');
  await page.getByLabel('Enter your password').fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  // The key is stretched from the password first. That can last longer than an expectation waits.
  await page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).waitFor();
  await page.getByTestId(SettingsSelectors.ShowSecretKeyBtn).click();
  await expect(page.getByTestId(OnboardingSelectors.SecretKey)).toHaveText(
    TEST_ACCOUNT_SECRET_KEY.split(' ')
  );
  // The words of the tests, which are public.
  await takeInEverySize(page, 'words-shown');
  expect(
    await workerOf(context).evaluate(() => chrome.storage.session.get(null))
  ).not.toHaveProperty('encryptionKey');

  await page.getByRole('button', { name: 'Remove wallet' }).click();
  await takeInEverySize(page, 'remove-sheet');
  await page.getByTestId(SettingsSelectors.SignOutConfirmHasBackupCheckbox).click();
  await page.getByTestId(SettingsSelectors.SignOutConfirmPasswordDisable).click();
  await page.getByTestId(SettingsSelectors.BtnSignOutActuallyDeleteWallet).click();
  await expect(page.getByTestId('wallet-came-back')).toHaveText(startSentences.E);
  await expect(page.getByTestId(SettingsSelectors.EnterPasswordInput)).toBeVisible();
  const { id, notes, record } = await inBrowser(context);
  expect(id).toBe(idOf(another));
  expect(notes).toEqual({ ...noNotes, gone: [idOf(own)] });
  expect(record).toEqual(copyOf(another, [idOf(own)]));
});

test('a wallet beside notes nobody can read is removed for good', async ({
  context,
  extensionId,
  page,
}) => {
  await page.goto('about:blank');
  await lay(context, { root: own, notes: { gone: [1, idOf(another)] }, record: copyOf(own) });
  await openWallet(page, extensionId);
  await expect(page.getByRole('alert')).toHaveText(startSentences.unreadable);
  await removeWallet(page);
  await expect(page.getByTestId(OnboardingSelectors.SignUpBtn)).toBeVisible();
  const gone = [idOf(another), idOf(own)];
  const { id, notes, record } = await inBrowser(context);
  expect({ id, notes }).toEqual({ id: null, notes: { ...noNotes, gone, isEmptyOnPurpose: true } });
  expect(record).toEqual(copyOf(null, gone));
});

test('without any trace of a wallet the person says that none is here, and restores one', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  await setCopySilent(page, true);
  await page.goto('about:blank');
  await lay(context, {});
  await openWallet(page, extensionId);
  const goOn = page.getByTestId('no-wallet-here-go-on');
  await expect(goOn).toBeDisabled();
  await page.getByTestId('no-wallet-here-tick').check();
  await expect(goOn).toBeEnabled();
  await takeInEverySize(page, 'no-wallet-ticked');
  await goOn.click();
  await onboardingPage.signInExistingUser();
  const { notes, record } = await inBrowser(context);
  expect(notes).toEqual({ ...noNotes, isBesideUnknownCopy: true });
  expect(record).toBeUndefined();

  // The copy answers again, and the wallet gets its own.
  await waitForOpenRequests(page, []);
  await setCopySilent(page, false);
  await openWallet(page, extensionId);
  await expect(page.getByTestId(HomePageSelectors.HomePageContainer)).toBeVisible();
  const after = await inBrowser(context);
  expect(after.notes).toEqual(noNotes);
  expect(after.record).toEqual({
    version: 1,
    wallet: copiedWalletOf(after.root),
    gone: [],
  });
});

/*
 * What the calls of `wallet-copy.ts` rely on when one of them ends too late: the browser itself
 * puts the database calls of a window and of the service worker in one order.
 */
type Place = Pick<Page, 'evaluateHandle'>;
const wrote = { version: 1, wallet: null, gone: ['written last'] };

/** Holds the database open, so a deletion has to wait. */
function hold(place: Place) {
  return place.evaluateHandle(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('cat21-wallet-copy');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error(request.error?.message));
    });
    return { release: () => database.close() };
  });
}
/** Answers once the deletion waits. */
function deleteLate(place: Place) {
  return place.evaluateHandle(async () => {
    const request = indexedDB.deleteDatabase('cat21-wallet-copy');
    const done = new Promise<string>((resolve, reject) => {
      request.onsuccess = () => resolve('deleted');
      request.onerror = () => reject(new Error(request.error?.message));
    });
    await new Promise<void>(resolve => {
      request.onblocked = () => resolve();
    });
    return { done };
  });
}
/** Asks for the write and does not wait for it. */
function startWrite(place: Place) {
  return place.evaluateHandle(record => {
    let isMadeAnew = false;
    const done = new Promise<boolean>((resolve, reject) => {
      const request = indexedDB.open('cat21-wallet-copy');
      request.onupgradeneeded = () => {
        isMadeAnew = true;
        request.result.createObjectStore('copy');
      };
      request.onerror = () => reject(new Error(request.error?.message));
      request.onsuccess = () => {
        const transaction = request.result.transaction('copy', 'readwrite', {
          durability: 'strict',
        });
        transaction.objectStore('copy').put(record, 'wallet');
        transaction.onabort = () => reject(new Error(transaction.error?.message));
        transaction.oncomplete = () => {
          request.result.close();
          resolve(isMadeAnew);
        };
      };
    });
    return { done };
  }, wrote);
}
/** A write whose transaction is open, and which puts its record only when it is told to. */
function writeLate(place: Place) {
  return place.evaluateHandle(async record => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('cat21-wallet-copy');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error(request.error?.message));
    });
    const transaction = database.transaction('copy', 'readwrite', { durability: 'strict' });
    const records = transaction.objectStore('copy');
    let isReleased = false;
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onabort = () => reject(new Error(transaction.error?.message));
    });
    await new Promise<void>(resolve => {
      // A transaction without a request ends, so it asks until it is released.
      function ask() {
        records.get('wallet').onsuccess = () => {
          resolve();
          if (isReleased) records.put(record, 'wallet');
          else ask();
        };
      }
      ask();
    });
    return {
      done,
      release() {
        isReleased = true;
      },
    };
  }, wrote);
}
/** Answers once the read was asked for, which is not yet once it is answered. */
function startRead(place: Place) {
  return place.evaluateHandle(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('cat21-wallet-copy');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error(request.error?.message));
    });
    const request = database.transaction('copy').objectStore('copy').get('wallet');
    const done = new Promise<unknown>((resolve, reject) => {
      request.onerror = () => reject(new Error(request.error?.message));
      request.onsuccess = () => {
        database.close();
        resolve(request.result);
      };
    });
    return { done };
  });
}

test.describe('a call to the copy that ends late', () => {
  for (const late of ['window', 'service worker'] as const) {
    test(`a deletion of the ${late} takes no record that was written after it`, async ({
      context,
      extensionId,
      page,
    }) => {
      await page.goto('about:blank');
      await lay(context, { root: own, record: copyOf(own) });
      // A page of the extension that runs nothing of the wallet.
      await page.goto(`chrome-extension://${extensionId}/manifest.json`);
      const worker = workerOf(context);
      const [first, second] = late === 'window' ? [page, worker] : [worker, page];

      const held = await hold(first);
      const deletion = await deleteLate(first);
      const write = await startWrite(second);
      await held.evaluate(({ release }) => release());
      expect(await deletion.evaluate(({ done }) => done)).toBe('deleted');
      // The write waited for the deletion: it found no database.
      expect(await write.evaluate(({ done }) => done)).toBe(true);
      expect((await inBrowser(context)).record).toEqual(wrote);
    });

    test(`a write of the ${late} is what the next read finds`, async ({
      context,
      extensionId,
      page,
    }) => {
      await page.goto('about:blank');
      await lay(context, { root: own, record: copyOf(own) });
      await page.goto(`chrome-extension://${extensionId}/manifest.json`);
      const worker = workerOf(context);
      const [first, second] = late === 'window' ? [page, worker] : [worker, page];

      const write = await writeLate(first);
      const read = await startRead(second);
      await write.evaluate(({ release }) => release());
      await write.evaluate(({ done }) => done);
      expect(await read.evaluate(({ done }) => done)).toEqual(wrote);
    });
  }
});
