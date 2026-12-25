// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: a page shows an address, or asks for one, only of a wallet that this window stored
 *         or read at its start, and that is still the stored one. A window whose wallet is not
 *         keeps the way to its Secret Key
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import {
  type OpenApp,
  addressLike,
  addressesDrawn,
  addressesOf,
  addressesStored,
  asked,
  browser,
  btcTx,
  closeApp,
  copied,
  crashedPages,
  drawn,
  ended,
  expectHomePage,
  heard,
  lockedApp,
  makeWords,
  messages,
  newBrowser,
  noteWhatIsLeft,
  openApp,
  opened,
  otherWords,
  password,
  paste,
  quiet,
  restoreOther,
  storeWords,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InternalMethods } from '@shared/message-types';
import { RouteUrls } from '@shared/route-urls';

function stateFor(path: string) {
  return path === RouteUrls.IncreaseBtcFee ? { state: { btcTx } } : undefined;
}
async function visitAll({ router }: OpenApp, look: () => void = () => undefined) {
  for (const path of addressesOf(router)) {
    await act(() => router.navigate(path, stateFor(path)));
    await ended();
    look();
    if (!path.startsWith(`/${RouteUrls.Receive}`)) continue;
    // Opened from the home page, which then stays behind it.
    await act(() => router.navigate(path, { state: { backgroundLocation: { pathname: '/' } } }));
    await ended();
    look();
  }
  await quiet();
}
describe('what counts as an address', () => {
  it('is not a salt or an encrypted Secret Key, whatever hex digits it has', async () => {
    const salt = 'bc1f09bc1abc0d4e';
    const encryptedSecretKey = `7abc1${'bc1ade'.repeat(8)}0bc1`;
    await browser.local.put({ 'persist:root': { salt, encryptedSecretKey } });
    expect(JSON.stringify(browser.local.all())).toContain(encryptedSecretKey);
    expect(addressesStored()).toEqual([]);
  });

  // Of BIP84, BIP86 and BIP32, and as a QR code has the first one.
  it.each([
    'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
    'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
    'BC1QCR8TE4KR609GCAWUTMRZA0J4XV80JY8Z306FYU',
    'xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8',
    'SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7',
  ])('is %s, in the storage and in the page', async address => {
    await browser.local.put({ 'persist:root': { address } });
    expect(addressesStored()).toEqual([address]);
    const page = document.createElement('p');
    page.textContent = address;
    document.body.append(page);
    expect(addressesDrawn()).toEqual([address]);
    page.remove();
  });
});

describe('a Secret Key this window has not stored', { timeout: 180_000 }, () => {
  // First, since the other test proves nothing where the pages show and ask nothing at all.
  it.each([
    { path: '/receive/btc', isDrawn: true },
    { path: '/send/btc', isDrawn: false },
    { path: RouteUrls.IncreaseBtcFee, isDrawn: false },
  ])('has its address at $path once this window has stored it', async ({ path, isDrawn }) => {
    const app = await openApp('/index.html#/');
    await makeWords(app);
    await storeWords(app);
    const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
      '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
    );
    const { address } = getNativeSegwitMainnetAddressFromMnemonic(words)(0);
    // The service worker is told which addresses to watch.
    const watched = messages.filter(message =>
      message.includes(InternalMethods.AddressMonitorUpdated)
    );
    expect(watched.at(-1)).toContain(address);
    // The window went to the home page by itself, which asks for the balance.
    expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
    await expectHomePage();
    await quiet();
    expect(asked.join('\n')).toContain(address);
    // A page that shows and asks nothing of its own, until the pages before it are done.
    await act(() => app.router.navigate(RouteUrls.UnauthorizedRequest));
    await quiet();
    noteWhatIsLeft();
    drawn.length = 0;
    asked.length = 0;
    await quiet();
    expect([addressesDrawn(), asked]).toEqual([[], []]);

    await act(() => app.router.navigate(path, stateFor(path)));
    await quiet();
    expect(app.router.state.location.pathname).toBe(path);
    expect(crashedPages()).toEqual([]);
    if (!isDrawn) {
      expect(asked.join('\n')).toMatch(addressLike);
      return;
    }
    expect(
      (await screen.findByTestId(SharedComponentsSelectors.AddressDisplayer)).textContent
    ).toBe(address);
    expect(addressesDrawn().join('\n')).toContain(address);
  });

  async function makeNew() {
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
    await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
  }
  const ways = {
    'made new': {
      start: () => openApp('/index.html#/'),
      async enter({ router }: OpenApp) {
        await act(() => router.navigate(RouteUrls.Onboarding));
        await makeNew();
      },
      leadsTo: RouteUrls.BackUpSecretKey,
      staysAt: RouteUrls.BackUpSecretKey,
    },
    'entered as an existing one': {
      start: () => openApp('/index.html#/'),
      async enter({ router }: OpenApp) {
        await act(() => router.navigate(RouteUrls.Onboarding));
        fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignInLink));
        await paste(words);
      },
      leadsTo: RouteUrls.SetPassword,
      staysAt: RouteUrls.SetPassword,
    },
    'entered in place of a forgotten password': {
      start: () => lockedApp('/index.html#/'),
      enter: restoreOther,
      leadsTo: RouteUrls.SetPassword,
      // It is dropped as its page is left, and the stored wallet is locked.
      staysAt: RouteUrls.Unlock,
    },
  };

  it.each(Object.entries(ways))(
    'has no address on any page, and nothing leaves with one, when it was %s',
    async (_, { start, enter, leadsTo, staysAt }) => {
      const app = await start();
      const paths = addressesOf(app.router);
      expect(paths).toEqual(
        expect.arrayContaining(['/receive/btc', '/send/btc', '/send/btc/confirm', '/get-addresses'])
      );
      // What the pages ask for without this Secret Key.
      await visitAll(app);
      const askedWithout = new Set(asked);
      noteWhatIsLeft();
      asked.length = 0;
      messages.length = 0;
      drawn.length = 0;

      await enter(app);
      expect(app.router.state.location.pathname).toBe(leadsTo);
      await visitAll(app);

      // In one, so that a page that crashed hides none of the others.
      expect({
        crashed: crashedPages(),
        drawn: addressesDrawn(),
        asked: asked.filter(request => !askedWithout.has(request)),
        sent: messages.filter(message => message.match(addressLike)),
        stored: addressesStored(),
        copied,
      }).toEqual({ crashed: [], drawn: [], asked: [], sent: [], stored: [], copied: [] });
      // Where it is still there, the pages could have shown its addresses.
      await act(() => app.router.navigate(leadsTo));
      expect(app.router.state.location.pathname).toBe(staysAt);
    }
  );

  it('asks for nothing either when the Back button leads to the home page', async () => {
    const app = await openApp('/index.html#/');
    expect(app.router.state.location.pathname).toBe(RouteUrls.Onboarding);
    await makeNew();
    await quiet();
    asked.length = 0;
    opened.visited.length = 0;
    // To the start page, and then to the home page, which leads back to the start page.
    for (const steps of [1, 3]) {
      act(() => window.history.back());
      await waitFor(() => expect(opened.visited.length).toBeGreaterThanOrEqual(steps));
      await ended();
    }
    await quiet();
    expect(opened.visited).toEqual([RouteUrls.Onboarding, RouteUrls.Home, RouteUrls.Onboarding]);
    expect(asked.filter(request => request.match(addressLike))).toEqual([]);
    expect(addressesDrawn()).toEqual([]);
  });
});

const lastWords = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';

describe('a window whose wallet is not the stored one any more', { timeout: 180_000 }, () => {
  const ROOT = 'persist:root';
  const ID = 'cat21:wallet-generation';
  const nextFingerprint = '0a1b2c3d';
  const nextWallet = {
    active: { account: { fingerprint: nextFingerprint, accountIndex: 0 } },
    wallets: {
      ids: [nextFingerprint],
      entities: { [nextFingerprint]: { fingerprint: nextFingerprint, type: 'software' } },
    },
    softwareKeys: {
      ids: [nextFingerprint],
      entities: {
        [nextFingerprint]: { type: 'software', id: nextFingerprint, encryptedSecretKey: 'ab' },
      },
      salt: 'cd',
    },
  };

  /** What another window does to the storage. */
  const ways = {
    'was replaced': () => browser.local.put({ [ROOT]: nextWallet, [ID]: 'the next one' }),
    'was removed': () => browser.chromeStorage.local.remove([ROOT, ID]),
  };
  /** A message of another window. */
  async function hear(message: object) {
    expect(heard).not.toHaveLength(0);
    act(() => heard.forEach(listener => listener(message, {}, () => undefined)));
    await quiet();
  }
  /** Changes the storage as another window does, and waits until this one says so. */
  async function noticed(change: () => Promise<unknown>) {
    await act(change);
    await screen.findByTestId('old-window');
    await ended();
  }
  async function storedName() {
    const { walletIdOf } = await import('@shared/storage/wallet-of-window');
    return walletIdOf(browser.local.all()[ROOT]);
  }
  async function appWithWallet() {
    const app = await openApp('/index.html#/');
    await makeWords(app);
    await storeWords(app);
    await ended();
    expect(screen.queryByTestId('old-window')).toBeNull();
    const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
    return { ...app, fingerprint: getMnemonicRootKeyFingerprint(words) };
  }
  function buttons() {
    return screen.queryAllByRole('button').map(({ textContent }) => textContent?.trim());
  }
  function addressesOnScreen() {
    return document.body.innerHTML.match(addressLike);
  }
  function wordsOnScreen() {
    const show = screen.queryByRole('button', { name: 'Show key' });
    if (show) fireEvent.click(show);
    return screen
      .getAllByTestId(OnboardingSelectors.SecretKey)
      .map(({ textContent }) => textContent?.trim())
      .join(' ');
  }
  let close: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    close = vi.fn();
    vi.spyOn(window, 'close').mockImplementation(close);
  });

  it.each(Object.entries(ways))(
    'has the notice in place of every page, with no address, once it %s',
    async (_, change) => {
      const app = await appWithWallet();
      await noticed(change);
      noteWhatIsLeft();
      drawn.length = 0;
      const seen = new Set<string>();
      await visitAll(app, () => void seen.add(JSON.stringify(buttons())));
      // No way to copy an address or to open its QR code either.
      expect([...seen]).toEqual([JSON.stringify(['View Secret Key', 'Reload'])]);
      expect({ crashed: crashedPages(), drawn: addressesDrawn(), copied }).toEqual({
        crashed: [],
        drawn: [],
        copied: [],
      });
      expect(close).not.toHaveBeenCalled();
    }
  );

  it.each(
    Object.entries(ways).flatMap(([name, change]) => [
      { name, change, as: 'a page', state: undefined },
      {
        name,
        change,
        as: 'a sheet over the home page',
        state: { backgroundLocation: { pathname: '/' } },
      },
    ])
  )('takes its address off the screen, on $as, when it $name', async ({ change, state }) => {
    const { router } = await appWithWallet();
    await act(() => router.navigate('/receive/btc', state && { state }));
    await ended();
    expect(screen.getByTestId(SharedComponentsSelectors.AddressDisplayer).textContent).toMatch(
      /^bc1q/u
    );
    await noticed(change);
    expect(buttons()).toEqual(['View Secret Key', 'Reload']);
    expect(addressesOnScreen()).toBeNull();
  });

  it.each(Object.entries({ 'is still the stored one': null, ...ways }))(
    'shows the address of an account made in it only while the wallet %s',
    async (_, change) => {
      const { router, store, fingerprint } = await appWithWallet();
      if (change) await noticed(change);
      const { createNewAccount } = await import('@app/store/chains/stx-chain.actions');
      const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
        '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
      );
      const { address } = getNativeSegwitMainnetAddressFromMnemonic(words)(1);
      act(() => void store.dispatch(createNewAccount(fingerprint)));
      expect(store.getState().active.account).toEqual({ fingerprint, accountIndex: 1 });
      await act(() => router.navigate('/receive/btc'));
      await ended();
      const displayed = screen
        .queryAllByTestId(SharedComponentsSelectors.AddressDisplayer)
        .map(({ textContent }) => textContent);
      expect(displayed).toEqual(change ? [] : [address]);
      if (change) expect(addressesOnScreen()).toBeNull();
      const left = JSON.stringify(browser.local.all()[ROOT] ?? null);
      expect(left.includes(fingerprint)).toBe(change === null);
    }
  );

  it.each([0, 1])(
    'stays on its account when the next wallet switches to its account %i',
    async accountIndex => {
      const { router, store, fingerprint } = await appWithWallet();
      await act(ways['was replaced']);
      const { account } = store.getState().active;
      expect(account).toEqual({ fingerprint, accountIndex: 0 });
      await hear({
        method: InternalMethods.AccountChanged,
        payload: { fingerprint: nextFingerprint, accountIndex },
      });
      expect(store.getState().active.account).toEqual(account);
      expect(router.state.location.pathname).toBe(RouteUrls.Home);
      fireEvent.click(screen.getByRole('button', { name: 'View Secret Key' }));
      fireEvent.change(await screen.findByLabelText('Enter your password'), {
        target: { value: password },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('button', { name: 'Show key' }, { timeout: 5_000 });
      expect(wordsOnScreen()).toBe(words);
    }
  );

  it('keeps the words of a new wallet when the stored one switches its account', async () => {
    const { router, store } = await openApp('/index.html#/');
    await act(() => router.navigate(RouteUrls.Onboarding));
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
    await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn);
    const made = wordsOnScreen();
    expect(made.split(' ')).toHaveLength(24);
    const { account } = store.getState().active;
    await act(ways['was replaced']);
    await hear({
      method: InternalMethods.AccountChanged,
      payload: { fingerprint: nextFingerprint, accountIndex: 0 },
    });
    expect(store.getState().active.account).toEqual(account);
    expect(router.state.location.pathname).toBe(RouteUrls.BackUpSecretKey);
    expect(wordsOnScreen()).toBe(made);
    expect(close).not.toHaveBeenCalled();
  });

  async function hearLock(walletId: string | null) {
    const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
    await hear({ method: inMemoryKeyActions.lockWallet.type, walletId });
  }

  it('closes with a lock of its wallet, but not while a typed Secret Key is on the page', async () => {
    const { router } = await appWithWallet();
    await act(() => router.navigate(RouteUrls.ForgotPassword));
    const input = await screen.findByTestId<HTMLInputElement>('mnemonic-input-1');
    fireEvent.change(input, { target: { value: 'letter' } });
    await hearLock(await storedName());
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId<HTMLInputElement>('mnemonic-input-1').value).toBe('letter');
    // The same message closes it once the page is left.
    await act(() => router.navigate(RouteUrls.Home));
    await hearLock(await storedName());
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('stays with words that may not be stored when the wallet stored since is locked', async () => {
    const { router } = await openApp('/index.html#/');
    await act(() => router.navigate(RouteUrls.Onboarding));
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn));
    answerAtOnce();
    fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
      target: { value: password },
    });
    await screen.findByText('Strong');
    const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    // The write fails, and so does the read after it.
    browser.local.before.set('set', () => {
      browser.local.before.set('get', () => Promise.reject(new Error('IO error')));
      return Promise.reject(new Error('IO error'));
    });
    fireEvent.click(button);
    await screen.findByText(
      'This browser did not confirm that your wallet was saved. Make sure you have your Secret Key written down, then close the browser completely and open it again.',
      undefined,
      { timeout: 10_000 }
    );
    const made = wordsOnScreen();
    expect(made.split(' ')).toHaveLength(24);
    browser.local.before.clear();
    await act(ways['was replaced']);
    await hearLock(await storedName());
    expect(close).not.toHaveBeenCalled();
    expect(wordsOnScreen()).toBe(made);
  });

  it.each([
    ['one word', () => type('legal')],
    ['a part of the words', () => enterPart('legal winner thank year')],
    ['a text that is no Secret Key', () => enterPart('some other text')],
    [
      'a word left in its field when the number of words changed',
      async () => {
        await type('legal');
        fireEvent.click(screen.getByText('Have a 12-word Secret Key?'));
        await ended();
        expect(fieldOf(1).value).toBe('legal');
      },
    ],
  ])('advises no reload while %s stands in the fields', async (_, enter) => {
    const another = await walletOfAnotherWindow();
    const { router } = await openApp('/index.html#/');
    await act(() => router.navigate(RouteUrls.Onboarding));
    fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignInLink));
    await screen.findByTestId('mnemonic-input-1');
    await enter();
    const typed = fieldOf(1).value;
    expect(typed).not.toBe('');
    await noticed(() => browser.local.put(another));
    const notice = screen.getByTestId('old-window');
    expect(notice.textContent).toBe(notSaved);
    expect(within(notice).queryAllByRole('button')).toEqual([]);
    expect(document.body.textContent).not.toMatch(/\breload\b/iu);
    expect(fieldOf(1).value).toBe(typed);
    expect(fieldOf(1).closest('[inert]')).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it.each(['is still stored', 'is gone again'])(
    'stores nothing of words submitted all the same, and says so, when the other wallet %s',
    async then => {
      const another = await walletOfAnotherWindow();
      const { router } = await openApp('/index.html#/');
      await act(() => router.navigate(RouteUrls.Onboarding));
      fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignInLink));
      await screen.findByTestId('mnemonic-input-1');
      await type('legal');
      await act(() => browser.local.put(another));
      if (then === 'is gone again') {
        await act(() => browser.chromeStorage.local.remove(Object.keys(another)));
      }
      const before = browser.local.all();
      expect(screen.getByTestId('old-window').textContent).toBe(notSaved);
      await enterPart(words);
      if (then === 'is still stored') {
        expect(screen.getByText('A wallet is already stored in this browser.')).toBeTruthy();
        expect(screen.getByTestId('old-window').textContent).toBe(notSaved);
      } else {
        expect(router.state.location.pathname).toBe(RouteUrls.SetPassword);
        await submitPassword();
        await vi.waitFor(() => expect(screen.queryByTestId('old-window')).toBeNull(), {
          timeout: 10_000,
        });
        expect(document.body.textContent).toContain(
          'This Secret Key was not saved in this browser.'
        );
        expect(screen.getByRole('button', { name: 'Show Secret Key' })).toBeTruthy();
      }
      expect(browser.local.all()).toEqual(before);
      expect(close).not.toHaveBeenCalled();
    }
  );

  /** The state another window stores with a wallet of its own. */
  async function walletOfAnotherWindow() {
    const app = await openApp('/index.html#/');
    await makeWords(app, otherWords);
    await storeWords(app, otherWords);
    await ended();
    const state = browser.local.all();
    await closeApp();
    newBrowser();
    localStorage.clear();
    return state;
  }
  const notSaved =
    'Your wallet was changed in another window.This window will not save the Secret Key you type here. Make sure you have it written down, then open the wallet in a new window.';
  function fieldOf(word: number) {
    return screen.getByTestId<HTMLInputElement>(`mnemonic-input-${word}`);
  }
  async function type(word: string) {
    fireEvent.change(fieldOf(1), { target: { value: word } });
    await ended();
  }
  async function enterPart(part: string) {
    fireEvent.paste(fieldOf(1), { clipboardData: { getData: () => part } });
    await quiet();
  }
  async function submitPassword() {
    answerAtOnce();
    fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
      target: { value: password },
    });
    await screen.findByText('Strong');
    const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
  }
  /** What becomes of the other wallet, what is said then, and what a person does with the words. */
  const cases = {
    'and is gone again': {
      whatNow: 'To use it, open the wallet in a new window and choose "Use existing key".',
      async enter(written: string) {
        const { router } = await openApp(`/index.html#${RouteUrls.SignIn}`);
        await paste(written);
        return router;
      },
    },
    'and stays': {
      whatNow:
        "Another wallet may be stored in this browser, so this one can't be added here now. Keep this Secret Key safe. Do not remove the other wallet unless you have its Secret Key too.",
      async enter(written: string) {
        const { router, store } = await openApp(`/index.html#${RouteUrls.SignIn}`);
        // The page for a Secret Key opens beside no stored wallet, locked or not.
        expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
        answerAtOnce();
        fireEvent.change(await screen.findByTestId(SettingsSelectors.EnterPasswordInput), {
          target: { value: password },
        });
        fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
        await waitFor(() => expect(router.state.location.pathname).not.toBe(RouteUrls.Unlock));
        await ended();
        await act(() => router.navigate(RouteUrls.SignIn));
        await waitFor(() => expect(router.state.location.pathname).toBe(RouteUrls.Home));
        await ended();
        const { inMemoryKeyActions } = await import(
          '@app/store/in-memory-key/in-memory-key.actions'
        );
        act(() => void store.dispatch(inMemoryKeyActions.lockWallet()));
        await waitFor(() => expect(router.state.location.pathname).toBe(RouteUrls.Unlock));
        fireEvent.click(await screen.findByText('Forgot password?'));
        await paste(written);
        for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box);
        fireEvent.click(screen.getByRole('button', { name: 'Remove and restore' }));
        return router;
      },
    },
  };

  it.each(
    Object.entries(cases).flatMap(([then, rest]) =>
      (['made new', 'entered'] as const).map(how => ({ how, then, ...rest }))
    )
  )(
    'lets a person write down words $how that it cannot save, once another wallet is stored $then',
    async ({ how, then, whatNow, enter }) => {
      const another = await walletOfAnotherWindow();
      const { router, store } = await openApp('/index.html#/');
      if (how === 'made new') {
        await act(() => router.navigate(RouteUrls.Onboarding));
        fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
        fireEvent.click(await screen.findByTestId(OnboardingSelectors.BackUpSecretKeyBtn));
      } else {
        await act(() => router.navigate(RouteUrls.SignIn));
        await paste(words);
      }
      expect(router.state.location.pathname).toBe(RouteUrls.SetPassword);
      const { selectActiveWalletKey } = await import(
        '@app/store/in-memory-key/in-memory-key.selectors'
      );
      const own = selectActiveWalletKey(store.getState()) ?? 'no words';

      await act(() => browser.local.put(another));
      if (then === 'and is gone again') {
        await act(() => browser.chromeStorage.local.remove(Object.keys(another)));
      }
      const before = browser.local.all();
      const onlyHere =
        'Your wallet was changed in another window. This Secret Key was not saved in this browser. Write it down now, this window may be the only place that shows it.';
      // It says so before a password is set too, and once after that.
      expect(screen.getAllByText(onlyHere)).toHaveLength(1);
      expect(screen.getByTestId('old-window').textContent).toContain(onlyHere);
      await submitPassword();
      await vi.waitFor(() => expect(screen.queryByTestId('old-window')).toBeNull(), {
        timeout: 10_000,
      });
      expect(screen.getAllByText(onlyHere)).toHaveLength(1);
      expect(browser.local.all()).toEqual(before);
      const leadOut = ['Reload', 'Close', 'Open it'];
      expect(buttons().filter(name => leadOut.includes(String(name)))).toEqual([]);

      fireEvent.click(screen.getByRole('button', { name: 'Show Secret Key' }));
      const written = screen
        .getAllByTestId(OnboardingSelectors.SecretKey)
        .map(({ textContent }) => textContent)
        .join(' ');
      expect(written).toBe(own);
      expect(await screen.findByText(whatNow)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/\breload\b/iu);

      // The way back leaves them within reach.
      fireEvent.click(screen.getByTestId(SharedComponentsSelectors.HeaderBackBtn));
      await ended();
      const notice = within(screen.getByTestId('old-window'));
      fireEvent.click(notice.getByRole('button', { name: 'Show Secret Key' }));
      expect(
        notice
          .getAllByTestId(OnboardingSelectors.SecretKey)
          .map(({ textContent }) => textContent)
          .join(' ')
      ).toBe(own);
      expect(close).not.toHaveBeenCalled();

      await closeApp();
      const next = await enter(written);
      await submitPassword();
      // The home page has the last word on the address once a wallet was set up.
      await vi.waitFor(() => expect(next.state.location.state).toEqual({ fromOnboarding: false }), {
        timeout: 10_000,
      });
      await act(() => next.navigate('/receive/btc'));
      await ended();
      const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
        '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
      );
      const { address } = getNativeSegwitMainnetAddressFromMnemonic(own)(0);
      expect(screen.getByTestId(SharedComponentsSelectors.AddressDisplayer).textContent).toBe(
        address
      );
      const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
      const left = JSON.stringify(browser.local.all()[ROOT]);
      expect(left).toContain(getMnemonicRootKeyFingerprint(own));
      expect(left).not.toContain(getMnemonicRootKeyFingerprint(otherWords));
    }
  );

  it.each(['at the click that answers it', 'before the password', 'with the password'])(
    'keeps the wallet another window stores after the question about its own, %s, and a new window goes on',
    async when => {
      const another = await walletOfAnotherWindow();
      const { router } = await appWithWallet();
      await act(() => router.navigate(RouteUrls.ForgotPassword));
      await screen.findByTestId('mnemonic-input-1');
      await pasteWords(lastWords);
      for (const box of await screen.findAllByRole('checkbox')) fireEvent.click(box);
      const answer = screen.getByRole('button', { name: 'Remove and restore' });
      function storeAnother() {
        return act(() => browser.local.put(another));
      }
      if (when === 'at the click that answers it') {
        await act(async () => {
          const stored = browser.local.put(another);
          fireEvent.click(answer);
          await stored;
        });
      } else {
        fireEvent.click(answer);
      }
      await screen.findByTestId(OnboardingSelectors.NewPasswordInput);
      expect(router.state.location.pathname).toBe(RouteUrls.SetPassword);
      if (when === 'before the password') await storeAnother();
      if (when !== 'with the password') {
        const notice = within(screen.getByTestId('old-window'));
        expect(notice.getByRole('button', { name: 'Show Secret Key' })).toBeTruthy();
        expect(notice.getAllByRole('button')).toHaveLength(1);
      }
      await submitPassword();
      if (when === 'with the password') await storeAnother();
      await screen.findByRole('button', { name: 'Show Secret Key' });
      await vi.waitFor(() => expect(screen.queryByTestId('old-window')).toBeNull(), {
        timeout: 10_000,
      });
      expect(browser.local.all()[ROOT]).toEqual(another[ROOT]);
      expect(browser.local.all()[ID]).toBe(another[ID]);
      fireEvent.click(screen.getByRole('button', { name: 'Show Secret Key' }));
      const written = screen
        .getAllByTestId(OnboardingSelectors.SecretKey)
        .map(({ textContent }) => textContent)
        .join(' ');
      expect(written).toBe(lastWords);
      expect(await screen.findByText(cases['and stays'].whatNow)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/\breload\b/iu);
      expect(close).not.toHaveBeenCalled();

      closeApp();
      const next = await cases['and stays'].enter(written);
      await submitPassword();
      // The home page has the last word on the address once a wallet was set up.
      await vi.waitFor(() => expect(next.state.location.state).toEqual({ fromOnboarding: false }), {
        timeout: 10_000,
      });
      await act(() => next.navigate('/receive/btc'));
      const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
        '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
      );
      expect(
        (await screen.findByTestId(SharedComponentsSelectors.AddressDisplayer)).textContent
      ).toBe(getNativeSegwitMainnetAddressFromMnemonic(lastWords)(0).address);
      const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
      const left = JSON.stringify(browser.local.all()[ROOT]);
      expect(left).toContain(getMnemonicRootKeyFingerprint(lastWords));
      expect(left).not.toContain(getMnemonicRootKeyFingerprint(otherWords));
    }
  );
});

describe('"Forgot password?" in a new window of a locked wallet', { timeout: 180_000 }, () => {
  /** The wallet has two accounts. */
  async function forgotten() {
    const maker = await openApp('/index.html#/');
    await makeWords(maker);
    await storeWords(maker);
    const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
    const fingerprint = getMnemonicRootKeyFingerprint(words);
    const { createNewAccount } = await import('@app/store/chains/stx-chain.actions');
    act(() => void maker.store.dispatch(createNewAccount(fingerprint)));
    await vi.waitFor(() =>
      expect(JSON.stringify(browser.local.all()['persist:root'])).toContain(
        '"highestAccountIndex":1'
      )
    );
    closeApp();
    const app = await openApp(`/index.html#${RouteUrls.Unlock}`);
    fireEvent.click(await screen.findByText('Forgot password?'));
    await screen.findByTestId('mnemonic-input-1');
    return { ...app, fingerprint };
  }
  async function enterWords(secretKey: string) {
    const input = screen.getByTestId('mnemonic-input-1');
    input.focus();
    fireEvent.paste(input, { clipboardData: { getData: () => secretKey } });
    // Longer than the page waits after a Secret Key was entered.
    await wait(1_000);
  }
  function stored() {
    return JSON.stringify(browser.local.all());
  }
  async function addressAt(router: OpenApp['router']) {
    await act(() => router.navigate('/receive/btc'));
    return (await screen.findByTestId(SharedComponentsSelectors.AddressDisplayer)).textContent;
  }

  it.each([
    ['the password it had', password],
    ['a new password', 'the second passphrase with 9 Words!'],
  ])('asks nothing for the Secret Key it has, and keeps its accounts with %s', async (_, next) => {
    const { router, store, fingerprint } = await forgotten();
    const before = stored();
    await enterWords(words);
    expect(router.state.location.pathname).toBe(RouteUrls.SetPassword);
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(stored()).toBe(before);

    answerAtOnce();
    fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
      target: { value: next },
    });
    await screen.findByText('Strong');
    const button = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    // The home page has the last word on the address once a wallet was set up.
    await vi.waitFor(() => expect(router.state.location.state).toEqual({ fromOnboarding: false }), {
      timeout: 10_000,
    });
    const { getNativeSegwitMainnetAddressFromMnemonic } = await import(
      '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks'
    );
    // A Secret Key that was entered opens with the first account.
    const { address } = getNativeSegwitMainnetAddressFromMnemonic(words)(0);
    expect(await addressAt(router)).toBe(address);
    expect(store.getState().chains.stx[fingerprint].highestAccountIndex).toBe(1);

    // A browser that starts again has the stored wallet alone.
    closeApp();
    newBrowser(browser.local.all());
    const again = await openApp(`/index.html#${RouteUrls.Unlock}`);
    answerAtOnce();
    fireEvent.change(await screen.findByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: next },
    });
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await vi.waitFor(() => expect(again.router.state.location.pathname).toBe(RouteUrls.Home), {
      timeout: 10_000,
    });
    expect(await addressAt(again.router)).toBe(address);
    expect(again.store.getState().wallets.ids).toEqual([fingerprint]);
    expect(again.store.getState().chains.stx[fingerprint].highestAccountIndex).toBe(1);
  });

  it('asks for both ticks before another Secret Key, and what is stored stays until then', async () => {
    const { router } = await forgotten();
    const before = stored();
    await enterWords(otherWords);
    expect(router.state.location.pathname).toBe(RouteUrls.ForgotPassword);
    const goesOn = screen.getByRole<HTMLButtonElement>('button', { name: 'Remove and restore' });
    const ticks = screen.getAllByRole('checkbox');
    expect(ticks).toHaveLength(2);
    expect(goesOn.disabled).toBe(true);
    for (const only of ticks) {
      fireEvent.click(only);
      expect(goesOn.disabled).toBe(true);
      fireEvent.click(goesOn);
      fireEvent.click(only);
    }
    await wait(50);
    expect(router.state.location.pathname).toBe(RouteUrls.ForgotPassword);
    expect(stored()).toBe(before);

    ticks.forEach(tick => fireEvent.click(tick));
    fireEvent.click(goesOn);
    await screen.findByTestId(OnboardingSelectors.NewPasswordInput);
    expect(router.state.location.pathname).toBe(RouteUrls.SetPassword);
    expect(stored()).toBe(before);
  });
});
