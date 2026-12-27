// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, its store, its pages and the signer behind them, and the check
 *         of the service worker before it notes the coins of a signed transaction
 * Faked:  chrome, the network (it has the one coin of the request and refuses the rest, and the orderbook
 *         answers where a test says so), cat21-ord's two answers for an ask, argon2
 * Proves: a window that missed that the wallet was locked gives no signature and no Secret Key away, and asks
 *         for the password; it says why where a signature was asked for
 */
import '@tests/unit/jsdom-bytes';

import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  type OpenApp,
  ROOT,
  answered,
  browser,
  closeApp,
  drawn,
  heard,
  lockedApp,
  makeWords,
  noteWhatIsLeft,
  nothingSent,
  openApp,
  password,
  passwordField,
  pathOfWindow,
  served,
  ways as storageWays,
  unlock,
  words,
} from '@tests/unit/app-window';
import { esploraTransaction, sentTransaction } from '@tests/unit/esplora-tx-fetch';
import { answerAtOnce } from '@tests/unit/password-worker';
import { openWindow, scrollToEnd, scrollUp } from '@tests/unit/scrolled-window';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requestKeyParam } from '@shared/messaging/answer-on-window-close';
import { RouteUrls } from '@shared/route-urls';
import { UNLOCKED_KEY, UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

const sessionOfUnlock = ['encryptionKey', UNLOCKED_KEY, UNLOCK_ID_KEY];

/** What the lock of another window does: the session loses the key, and the open windows hear of it. */
async function lockElsewhere() {
  const { walletIdOf } = await import('@shared/storage/wallet-of-window');
  const { inMemoryKeyActions } = await import('@app/store/in-memory-key/in-memory-key.actions');
  const listeners = [...heard];
  await browser.chromeStorage.session.remove(sessionOfUnlock);
  const message = {
    method: inMemoryKeyActions.lockWallet.type,
    payload: { walletId: walletIdOf(browser.local.all()[ROOT]) },
  };
  for (const listener of listeners) listener(message, {}, () => undefined);
}

/** The wallet is locked, and neither a message nor the storage tells this window. */
async function lockUnheard() {
  heard.length = 0;
  browser.stopTelling();
  await lockElsewhere();
}

async function unlockElsewhere() {
  await browser.chromeStorage.session.set({
    encryptionKey: 'the key of the next unlock',
    [UNLOCKED_KEY]: true,
    [UNLOCK_ID_KEY]: 'the next unlock',
  });
}

/** How a window misses the lock. Each opens the window at the address and has the wallet locked. */
const ways: Record<string, (address: string) => Promise<OpenApp>> = {
  // It has read the key and does not listen yet.
  async 'while it starts'(address) {
    const { session } = browser.chromeStorage;
    const { get } = session;
    let isLocked = false;
    session.get = async (...parts: Parameters<typeof get>) => {
      const found = await get(...parts);
      if (!isLocked && [parts[0]].flat().includes('encryptionKey')) {
        isLocked = true;
        await lockElsewhere();
      }
      return found;
    };
    const app = await openApp(address);
    expect(isLocked).toBe(true);
    return app;
  },
  async 'because nothing tells it'(address) {
    const app = await openApp(address);
    await lockUnheard();
    return app;
  },
  // Such as one that cannot close.
  async 'no, but stays open'(address) {
    const app = await openApp(address);
    await lockElsewhere();
    return app;
  },
  async 'and that it was unlocked again'(address) {
    const app = await ways['because nothing tells it'](address);
    await unlockElsewhere();
    return app;
  },
};

const key = HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive("m/84'/0'/0'/0/0");
if (!key.publicKey) throw new Error('The key has no public key');
const { script, address } = btc.p2wpkh(key.publicKey);
const amount = 80_000n;
const output = {
  scriptpubkey: bytesToHex(script),
  scriptpubkey_address: address,
  value: Number(amount),
};
const coin = sentTransaction('ab'.repeat(32), [output]);

function psbtHex(sighashType?: number) {
  const tx = new btc.Transaction();
  tx.addInput({ txid: coin, index: 0, witnessUtxo: { script, amount }, sighashType });
  tx.addOutput({ script, amount: 79_000n });
  return bytesToHex(tx.toPSBT());
}

const requestKey = 'the request of the site';

function request(page: string, params: Record<string, string>) {
  const query = new URLSearchParams({
    requestId: '7',
    tabId: '7',
    documentId: 'the page of the site',
    origin: 'https://cat21.space',
    network: 'mainnet',
    [requestKeyParam]: requestKey,
    ...params,
  });
  return `/popup.html#${page}?${query.toString()}`;
}

/** The service worker asks its real condition before it notes the coins. */
async function noteWhileInUse(message: unknown, reply: (answer: unknown) => void) {
  const { assertOrderInUse } = await import('@background/cat21/order-in-use');
  const { walletIdOf } = await import('@shared/storage/wallet-of-window');
  const root = browser.local.all()[ROOT];
  try {
    await assertOrderInUse(Object(message).order, {
      readRoot: () => Promise.resolve(root),
      readUnlockId: () => Promise.resolve(Object(browser.session.all())[UNLOCK_ID_KEY] ?? null),
      readWalletId: () => Promise.resolve(walletIdOf(root)),
    });
    reply({ kind: 'note', refusal: null });
  } catch (error) {
    reply({ kind: 'note', refusal: Object(error).reason });
  }
}

async function openWallet() {
  await lockedApp('/popup.html#/');
  await unlock();
  await closeApp();
  await browser.chromeStorage.session.set({
    [`open-request-${requestKey}`]: {
      frame: { documentId: 'the page of the site', tabId: 7 },
      origin: 'https://cat21.space',
      response: { id: '7', error: { code: 4001, message: 'Closed' } },
      ifUnreadable: {},
    },
  });
  served.network = url => {
    const [, txid] = url.split('/tx/');
    return txid === coin ? esploraTransaction(txid, [output]) : null;
  };
  served.answers = {
    ...nothingSent,
    note: (message, reply) => void noteWhileInUse(message, reply),
    standing: (_, reply) => reply({ kind: 'standing', standing: 'free', unchecked: [] }),
    touched: (_, reply) => reply({ kind: 'touched', held: [], freed: [] }),
  };
}

/** Approves the request on the screen, if the window still shows it, and waits for what comes of it. */
async function approve(name: string) {
  const button = await waitFor(() => {
    const found = screen.queryByRole<HTMLButtonElement>('button', { name });
    expect(found !== null || passwordField() !== null).toBe(true);
    return found;
  });
  if (button === null) return;
  await waitFor(() => {
    for (const box of screen.queryAllByRole<HTMLInputElement>('checkbox'))
      if (box.getAttribute('aria-checked') !== 'true' && !box.checked) fireEvent.click(box);
    expect(button.disabled).toBe(false);
  });
  fireEvent.click(button, { detail: 1 });
  await waitFor(() =>
    expect(answered.length > 0 || screen.queryByTestId('not-signed-notice') !== null).toBe(true)
  );
}

function resultsForSite() {
  return answered.filter(parts => 'result' in Object(parts[1]));
}

const message = request(RouteUrls.RpcSignBip322Message, {
  message: 'I am here',
  paymentType: 'p2wpkh',
});
const payment = request(RouteUrls.RpcSignPsbt, { hex: psbtHex() });
const ask = request(RouteUrls.RpcSignPsbt, {
  hex: psbtHex(btc.SigHash.SINGLE_ANYONECANPAY),
  allowedSighash: String(btc.SigHash.SINGLE_ANYONECANPAY),
});

const requests = [
  { what: 'a message', address: message, button: 'Sign' },
  { what: 'a transaction the site sends', address: payment, button: 'Confirm' },
  { what: 'an ask the site keeps', address: ask, button: 'Confirm' },
];

async function renderInApp<T>({ store }: OpenApp, useIt: () => T) {
  const { queryClient } = await import('@app/common/persistence');
  return renderHook(useIt, {
    wrapper: ({ children }) => (
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{children}</MemoryRouter>
        </QueryClientProvider>
      </Provider>
    ),
  }).result;
}

async function sessionSigner(app: OpenApp) {
  const { useCat21SessionSigner } = await import(
    '@app/common/cat21-orderbook/use-cat21-session-signer'
  );
  return (await renderInApp(app, useCat21SessionSigner)).current;
}

async function signIn(app: OpenApp) {
  const { signBip322 } = await sessionSigner(app);
  return signBip322('sign in to the orderbook', { isSignedAlready: false, openOutcome: null });
}

describe('a window of an open wallet', { timeout: 60_000 }, () => {
  it.each(requests)('signs $what for a site', async ({ address, button }) => {
    await openWallet();
    await openApp(address);
    await approve(button);
    expect(resultsForSite()).toHaveLength(1);
  });

  it('signs in to the orderbook', async () => {
    await openWallet();
    expect(await signIn(await openApp('/popup.html#/'))).not.toBe('');
  });
});

describe.each(Object.entries(ways))(
  'a window that misses the lock: %s',
  { timeout: 60_000 },
  (_, missTheLock) => {
    it.each(requests)('signs $what no more', async ({ address, button }) => {
      await openWallet();
      await missTheLock(address);
      await approve(button);
      expect(resultsForSite()).toEqual([]);
    });

    it('signs in to the orderbook no more', async () => {
      await openWallet();
      const app = await missTheLock('/popup.html#/');
      await expect(signIn(app)).rejects.toThrow();
    });
  }
);

const notSigned = 'The wallet was locked, so nothing was signed.';
const notGiven =
  'The wallet was locked or reloaded after this was signed, so the website got no signature. Start the request again from the site.';

/** What the person sees after a refusal: the password page, and why it is there. */
async function expectPasswordPage(reason: string) {
  await waitFor(() => expect(passwordField()).not.toBeNull());
  expect(screen.getByTestId('not-signed-notice').textContent).toContain(reason);
}

describe('after a lock it missed the window', { timeout: 60_000 }, () => {
  it('asks for the password, says why, and leads back to the message', async () => {
    await openWallet();
    await ways['and that it was unlocked again'](message);
    await approve('Sign');
    await expectPasswordPage(notSigned);
    expect(resultsForSite()).toEqual([]);
    await unlock();
    await approve('Sign');
    expect(resultsForSite()).toHaveLength(1);
    expect(screen.queryByTestId('not-signed-notice')).toBeNull();
  });

  it('has refused the transaction of the site once, and leads to Home', async () => {
    await openWallet();
    await ways['and that it was unlocked again'](payment);
    await approve('Confirm');
    await expectPasswordPage(notSigned);
    expect(answered).toHaveLength(1);
    expect(answered[0][1]).toHaveProperty('error');
    await unlock();
    await waitFor(() => expect(pathOfWindow()).toBe(RouteUrls.Home));
    expect(answered).toHaveLength(1);
  });

  it('gives no signature away that was finished before the lock, and does not deny it', async () => {
    await openWallet();
    await openApp(ask);
    // The last look before the site gets it: the two before are around the signature.
    const { session } = browser.chromeStorage;
    const { get } = session;
    browser.stopTelling();
    let looks = 0;
    session.get = async (...parts: Parameters<typeof get>) => {
      if (parts[0] === UNLOCK_ID_KEY) looks += 1;
      if (looks === 4) await browser.session.put({ [UNLOCK_ID_KEY]: 'the next unlock' });
      return get(...parts);
    };
    await approve('Confirm');
    await expectPasswordPage(notGiven);
    expect(looks).toBe(4);
    expect(resultsForSite()).toEqual([]);
    expect(document.body.textContent).not.toContain('nothing was signed');
  });
});

describe('the orderbook', { timeout: 60_000 }, () => {
  it.each(Object.entries(ways))(
    'gets nothing with a login from before from a window that misses the lock: %s',
    async (_, missTheLock) => {
      await openWallet();
      const { assertMayPost } = await sessionSigner(await missTheLock('/popup.html#/'));
      await expect(assertMayPost(null)).rejects.toThrow();
    }
  );

  it('gets it from a window of an open wallet', async () => {
    await openWallet();
    const { assertMayPost } = await sessionSigner(await openApp('/popup.html#/'));
    await expect(assertMayPost(null)).resolves.toBeUndefined();
  });
});

describe('the page with the Secret Key', { timeout: 60_000 }, () => {
  /** What the browser was asked to copy. */
  const copies: string[] = [];
  beforeEach(() => {
    copies.length = 0;
    // jsdom has none.
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => copies.push(document.querySelector('textarea')?.value ?? '') > 0,
    });
  });

  function wordsOnPage() {
    return screen
      .queryAllByTestId(OnboardingSelectors.SecretKey)
      .map(({ textContent }) => textContent)
      .join(' ');
  }
  const hidden = Array(12).fill('******').join(' ');
  function pressShow() {
    fireEvent.click(screen.getByTestId(SettingsSelectors.ShowSecretKeyBtn));
  }
  function pressCopy() {
    fireEvent.click(screen.getByTestId(SettingsSelectors.CopyKeyToClipboardBtn));
  }

  /** The page asks for the password itself, also while the wallet is open. */
  async function givePassword() {
    answerAtOnce();
    fireEvent.change(await screen.findByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: password },
    });
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await screen.findByTestId(SettingsSelectors.ShowSecretKeyBtn);
    expect(pathOfWindow()).toBe(RouteUrls.ViewSecretKey);
  }
  async function openKeyPage() {
    await openWallet();
    await openApp(`/popup.html#${RouteUrls.ViewSecretKey}`);
    await givePassword();
    expect(wordsOnPage()).toBe(hidden);
  }
  /** The password page of the wallet, not the field of the page itself, and without a reason. */
  async function expectPasswordAsked() {
    // The storage has three seconds to answer.
    await waitFor(
      () => {
        expect(pathOfWindow()).toBe(RouteUrls.Unlock);
        expect(passwordField()).not.toBeNull();
      },
      { timeout: 10_000 }
    );
    expect(screen.queryByTestId('not-signed-notice')).toBeNull();
    expect(wordsOnPage()).toBe('');
  }

  /** Every look at the lock is over then, also one the storage does not answer. */
  async function pastTheLimit() {
    await act(() => new Promise(resolve => setTimeout(resolve, 3_500)));
  }
  async function showWords() {
    await openKeyPage();
    pressShow();
    await waitFor(() => expect(wordsOnPage()).toBe(words));
  }
  function expectWordsStay() {
    expect(pathOfWindow()).toBe(RouteUrls.ViewSecretKey);
    expect(wordsOnPage()).toBe(words);
  }

  /** From now on the storage says nothing about the unlock, until the test has it answer. */
  function holdAnswers() {
    const { session } = browser.chromeStorage;
    const { get } = session;
    const held: (() => Promise<unknown>)[] = [];
    session.get = (...parts: Parameters<typeof get>) =>
      parts[0] === UNLOCK_ID_KEY
        ? new Promise(resolve => held.push(async () => resolve(await get(...parts))))
        : get(...parts);
    return async function answerNow() {
      session.get = get;
      expect(held).toHaveLength(1);
      await act(async () => {
        for (const answer of held) await answer();
      });
    };
  }

  const locks: Record<string, () => Promise<unknown>> = {
    'the wallet was locked': lockUnheard,
    async 'the wallet was locked and unlocked elsewhere'() {
      await lockUnheard();
      await unlockElsewhere();
    },
  };
  const noAnswers: Record<string, () => Promise<unknown>> = {
    'the session cannot be read'() {
      const { session } = browser.chromeStorage;
      const { get } = session;
      session.get = (...parts: Parameters<typeof get>) =>
        parts[0] === UNLOCK_ID_KEY ? Promise.reject(new Error('no answer')) : get(...parts);
      return Promise.resolve();
    },
    'the session never answers'() {
      holdAnswers();
      return Promise.resolve();
    },
  };
  const changes = { ...locks, ...noAnswers };

  it('shows and copies the words of an open wallet', async () => {
    await openKeyPage();
    pressShow();
    await waitFor(() => expect(wordsOnPage()).toBe(words));
    pressCopy();
    await waitFor(() => expect(copies).toEqual([words]));
  });

  describe.each(Object.entries(changes))('once %s', (_, change) => {
    it.each([
      ['shows', pressShow],
      ['copies', pressCopy],
    ])('%s no word and asks for the password', async (_what, press) => {
      await openKeyPage();
      await change();
      drawn.length = 0;
      press();
      await expectPasswordAsked();
      noteWhatIsLeft();
      expect(drawn.filter(part => part.includes('winner'))).toEqual([]);
      expect(copies).toEqual([]);
    });
  });

  describe.each(Object.entries(locks))('once %s', (_, change) => {
    it.each([
      ['the window has the focus again', () => fireEvent.focus(window)],
      ['the window is seen again', () => fireEvent(document, new Event('visibilitychange'))],
      ['they are to be copied', pressCopy],
    ])('takes the words away that are shown, when %s', async (_when, comeBack) => {
      await showWords();
      await change();
      comeBack();
      await expectPasswordAsked();
      expect(copies).toEqual([]);
    });
  });

  it.each(Object.entries(noAnswers))(
    'keeps the words that are shown, and copies none, once %s',
    async (_, change) => {
      await showWords();
      await change();
      fireEvent.focus(window);
      await pastTheLimit();
      expectWordsStay();
      pressCopy();
      await pastTheLimit();
      expectWordsStay();
      expect(copies).toEqual([]);
    }
  );

  it.each([
    ['shows', pressShow],
    ['copies', pressCopy],
  ])('%s no word when the session answers after the password is asked', async (_what, press) => {
    await openKeyPage();
    const answerNow = holdAnswers();
    drawn.length = 0;
    press();
    await expectPasswordAsked();
    // The wallet is still in the same unlock, so the late answer is a yes.
    await answerNow();
    await expectPasswordAsked();
    noteWhatIsLeft();
    expect(drawn.filter(part => part.includes('winner'))).toEqual([]);
    expect(copies).toEqual([]);
  });

  it.each([
    ['show', pressShow],
    ['copy', pressCopy],
  ])('keeps words that appear while it still asks whether it may %s them', async (_, press) => {
    await openKeyPage();
    const { session } = browser.chromeStorage;
    const { get } = session;
    let looks = 0;
    // The first look is answered, and the storage is silent from the second on.
    session.get = (...parts: Parameters<typeof get>) => {
      if (parts[0] === UNLOCK_ID_KEY) looks += 1;
      return looks > 1 && parts[0] === UNLOCK_ID_KEY ? new Promise(() => undefined) : get(...parts);
    };
    pressShow();
    press();
    await waitFor(() => expect(wordsOnPage()).toBe(words));
    expect(looks).toBe(2);
    await pastTheLimit();
    expectWordsStay();
    expect(copies).toEqual([]);
  });

  it('keeps the words that are shown when the session tells of the lock too late', async () => {
    await showWords();
    await lockUnheard();
    const answerNow = holdAnswers();
    fireEvent.focus(window);
    await pastTheLimit();
    await answerNow();
    expectWordsStay();
  });

  async function removeElsewhere() {
    await storageWays['was removed']();
    await browser.chromeStorage.session.remove(sessionOfUnlock);
  }
  const otherWallets: Record<string, () => Promise<unknown>> = {
    'was removed': removeElsewhere,
    async 'was removed, with a transaction that may be out'() {
      const { sendNoted } = await import('@app/common/sends-of-window');
      const tx = new btc.Transaction();
      tx.addInput({ txid: coin, index: 0 });
      tx.addOutput({ script, amount: 79_000n });
      const order = { rawTx: bytesToHex(tx.unsignedTx), replacedTxid: null };
      act(() => void sendNoted(order, () => new Promise<never>(() => undefined)));
      await removeElsewhere();
    },
    async 'was removed, which nothing told'() {
      browser.stopTelling();
      await removeElsewhere();
    },
    async 'was replaced, and the other one locked and unlocked,'() {
      await storageWays['was replaced']();
      await browser.chromeStorage.session.remove(sessionOfUnlock);
      await unlockElsewhere();
    },
  };

  it.each(Object.entries(otherWallets))(
    'keeps the words of a wallet that %s elsewhere',
    async (_, change) => {
      await showWords();
      await act(async () => void (await change()));
      fireEvent.focus(window);
      await pastTheLimit();
      expectWordsStay();
      pressCopy();
      await pastTheLimit();
      expectWordsStay();
      expect(copies).toEqual([]);

      // Hidden by the person they are given again for the password alone, which the notice asks for.
      pressShow();
      expect(wordsOnPage()).toBe(hidden);
      pressShow();
      await pastTheLimit();
      expect(pathOfWindow()).toBe(RouteUrls.ViewSecretKey);
      expect(wordsOnPage()).toBe(hidden);
      expect(screen.getByRole('button', { name: 'View Secret Key' })).toBeDefined();
    }
  );

  // Removed, then another wallet is stored; the wallet of this window is not the one that is locked.
  it.each(Object.entries(otherWallets).filter(([name]) => !name.includes('nothing told')))(
    'takes the words of a wallet that %s elsewhere at the next lock, and gives them for its password',
    async (_, change) => {
      await showWords();
      await act(async () => void (await change()));
      await act(() => storageWays['was replaced']());
      await act(lockElsewhere);
      await waitFor(() => expect(wordsOnPage()).toBe(''));

      fireEvent.click(await screen.findByRole('button', { name: 'View Secret Key' }));
      answerAtOnce();
      fireEvent.change(await screen.findByLabelText('Enter your password'), {
        target: { value: password },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(await screen.findByTestId(SettingsSelectors.ShowSecretKeyBtn));
      expect(wordsOnPage()).toBe(words);
    }
  );

  it('gives the words of a wallet that was replaced elsewhere without a lock', async () => {
    await showWords();
    await act(() => storageWays['was replaced']());
    // The next unlock follows this one, so nothing was locked in between.
    await unlockElsewhere();
    fireEvent.focus(window);
    await pastTheLimit();
    expectWordsStay();
    pressCopy();
    await waitFor(() => expect(copies).toEqual([words]));
  });

  it('keeps the words a person has shown who leaves the window and comes back', async () => {
    await openKeyPage();
    pressShow();
    await waitFor(() => expect(wordsOnPage()).toBe(words));
    const { session } = browser.chromeStorage;
    const { get } = session;
    let looks = 0;
    session.get = async (...parts: Parameters<typeof get>) => {
      const found = await get(...parts);
      if (parts[0] === UNLOCK_ID_KEY) looks += 1;
      return found;
    };
    fireEvent.focus(window);
    await waitFor(() => expect(looks).toBe(1));
    pressCopy();
    await waitFor(() => expect(copies).toEqual([words]));
    expect(wordsOnPage()).toBe(words);
  });

  it('is there again after the password, and shows the words', async () => {
    await openKeyPage();
    await changes['the wallet was locked and unlocked elsewhere']();
    pressShow();
    await expectPasswordAsked();
    await unlock();
    expect(pathOfWindow()).toBe(RouteUrls.ViewSecretKey);
    await givePassword();
    pressShow();
    await waitFor(() => expect(wordsOnPage()).toBe(words));
  });

  const sentence = 'Scroll down to see all words.';
  function backupButton() {
    return screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.BackUpSecretKeyBtn);
  }
  /** The last word is not in the window. */
  async function showInSmallWindow() {
    pressShow();
    await waitFor(() => expect(wordsOnPage()).toBe(words));
    // The window answers after the words are drawn.
    await screen.findByText(sentence);
    expect(backupButton().disabled).toBe(true);
  }
  function expectFree() {
    expect(backupButton().disabled).toBe(false);
    expect(screen.queryByText(sentence)).toBeNull();
  }

  it.each([
    ['were seen to the end', true],
    ['were not seen to the end', false],
  ])(
    'lets a person go on with one more scroll after the password, when words were taken away that %s',
    async (_what, wereSeen) => {
      await openKeyPage();
      openWindow({ isInView: false });
      await showInSmallWindow();
      if (wereSeen) {
        act(scrollToEnd);
        expectFree();
        act(scrollUp);
      }
      await changes['the wallet was locked']();
      fireEvent.focus(window);
      await expectPasswordAsked();

      await unlock();
      await givePassword();
      expect(wordsOnPage()).toBe(hidden);
      expect(backupButton().disabled).toBe(true);
      expect(screen.queryByText(sentence)).toBeNull();
      await showInSmallWindow();
      act(scrollToEnd);
      expectFree();
      fireEvent.click(backupButton());
      await waitFor(() => expect(pathOfWindow()).toBe(RouteUrls.Home));
    }
  );

  it('waits for the last word also beside the notice of a wallet that was removed elsewhere', async () => {
    await openKeyPage();
    openWindow({ isInView: false });
    await showInSmallWindow();
    await act(async () => void (await otherWallets['was removed']()));
    await screen.findByRole('button', { name: 'View Secret Key' });
    expectWordsStay();
    expect(screen.queryByText(sentence)).not.toBeNull();
    expect(backupButton().disabled).toBe(true);
    act(scrollToEnd);
    expectWordsStay();
    expectFree();
  });

  it.each(Object.entries(changes))(
    'gives the words of a wallet that is not stored yet, also once %s',
    async (_, change) => {
      const app = await openApp('/index.html#/');
      await makeWords(app);
      await app.router.navigate(RouteUrls.BackUpSecretKey);
      await waitFor(() => expect(wordsOnPage()).toBe(hidden));
      await change();
      fireEvent.focus(window);
      pressShow();
      await waitFor(() => expect(wordsOnPage()).toBe(words));
      pressCopy();
      await waitFor(() => expect(copies).toEqual([words]));
      expect(pathOfWindow()).toBe(RouteUrls.BackUpSecretKey);
      fireEvent.click(screen.getByTestId(OnboardingSelectors.BackUpSecretKeyBtn));
      await waitFor(() => expect(pathOfWindow()).toBe(RouteUrls.SetPassword));
    }
  );
});

const nothingSentAfter =
  'The wallet was locked or reloaded after this was signed, so nothing was sent. Start again.';
const earlierBid =
  'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.';
const askIsOpen = 'The orderbook did not confirm the ask, so it may or may not be published.';

describe('once something is signed for the orderbook', { timeout: 60_000 }, () => {
  /** What the orderbook was asked about asks and bids, and how it answers. */
  const requested: string[] = [];
  let answer: (method: string) => Promise<{ status: number; data: object }>;
  let axios: typeof import('axios').default;
  let adapter: typeof axios.defaults.adapter;

  beforeEach(async () => {
    requested.length = 0;
    axios = (await import('axios')).default;
    ({ adapter } = axios.defaults);
    axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      if (!/\/api\/v1\/(?:asks|bids)/u.test(String(config.url)))
        return axios.getAdapter(adapter)(config);
      const method = String(config.method).toUpperCase();
      requested.push(`${method} ${config.url}`);
      const { status, data } = await answer(method);
      const response: AxiosResponse = { status, data, statusText: '', headers: {}, config };
      if (status < 400) return response;
      throw new AxiosError('refused', undefined, config, null, response);
    };
  });
  afterEach(() => {
    axios.defaults.adapter = adapter;
  });

  const catId = 'cc'.repeat(32);
  const payTo = String(address);
  const missed = {
    'the wallet was locked': lockUnheard,
    async 'the wallet was locked and unlocked elsewhere'() {
      await lockUnheard();
      await unlockElsewhere();
    },
  };

  /** A window that has read its keys: its account has an address by then. */
  async function openWithKeys() {
    const app = await openApp('/popup.html#/');
    const { useCat21SessionSigner } = await import(
      '@app/common/cat21-orderbook/use-cat21-session-signer'
    );
    const signer = await renderInApp(app, useCat21SessionSigner);
    await waitFor(() => expect(signer.current.ordinalsAddress).not.toBe(''));
    return { app, signer: signer.current };
  }

  /** The password page says what is true: a signature was made, and what became of it. */
  async function expectTold(sentence: string) {
    await expectPasswordPage(sentence);
    expect(screen.getByTestId('not-signed-notice').textContent).not.toContain('nothing was signed');
    if (sentence !== nothingSentAfter)
      expect(screen.getByTestId('not-signed-notice').textContent).not.toContain('nothing was sent');
  }

  describe.each(Object.entries(missed))('and %s', (_, lock) => {
    /** The first login is refused, and the lock falls before the answer is here. */
    function refuseLogin(data: object) {
      return async () => {
        await lock();
        return { status: 401, data };
      };
    }

    it.each([
      ['a bid is not posted', 0, nothingSentAfter],
      ['a bid with an earlier try that may be posted is not called unsent', 1, earlierBid],
    ])('%s', async (_label, open, sentence) => {
      await openWallet();
      const { signer } = await openWithKeys();
      const { ordinalsAddress, signBip322 } = signer;
      const { postBidWithSession } = await import('@background/cat21/cat21-deps-io');
      const beforePosting = vi.fn(() => Promise.resolve());
      const postBid = postBidWithSession({
        // The bid itself is signed before: see `useCat21RpcDeps`.
        signBip322: (text, openOutcome) => signBip322(text, { isSignedAlready: true, openOutcome }),
        beforePosting,
        assertMayPostAgain: null,
        tries: { open },
      });
      await lock();
      await expect(
        postBid({
          network: 'mainnet',
          catTxid: 'bb'.repeat(32),
          catVout: 0,
          cats: [],
          headlineCatNumber: 7,
          bidSats: 30_000,
          buyerOrdinalsAddress: ordinalsAddress,
          buyerPaymentAddress: payTo,
          sellerPaymentAddress: payTo,
          psbtBase64: '',
        })
      ).rejects.toThrow(
        open === 0 ? nothingSentAfter : 'An earlier try of this bid may be posted.'
      );
      await expectTold(sentence);
      expect(beforePosting).not.toHaveBeenCalled();
      expect(requested).toEqual([]);
    });

    it.each([
      ['by the orderbook', { code: 'session-expired' }, nothingSentAfter],
      ['by an answer that is not its own', {}, askIsOpen],
    ])('an ask whose login was refused %s is not posted again', async (_label, data, sentence) => {
      await openWallet();
      const { signer } = await openWithKeys();
      const { ordinalsAddress, signBip322, assertMayPost } = signer;
      const { askPublisher } = await import('@background/cat21/cat21-deps-io');
      const sellerUtxo = { txid: 'ee'.repeat(32), vout: 1 };
      const cat = {
        id: `${catId}i0`,
        number: 7,
        satpoint: `${sellerUtxo.txid}:1:0`,
        content_type: null,
        height: 824_205,
        fee: 40_834,
        weight: 705,
        block_hash: null,
        timestamp: 1_704_315_886,
      };
      const publish = askPublisher({
        ord: {
          fetchCat21: () => Promise.resolve(cat),
          fetchOutput: () => Promise.resolve({ value: 546, indexed: true, cats: [cat.id] }),
        },
        signBip322,
        assertMayPost,
      });
      answer = refuseLogin(data);
      await expect(
        publish({
          network: 'mainnet',
          catId,
          sellerUtxo,
          priceSats: 50_000,
          paymentAddress: payTo,
          ordinalsAddress,
        })
      ).rejects.toThrow(sentence);
      await expectTold(sentence);
      expect(requested).toEqual([expect.stringMatching(/^POST .*\/api\/v1\/asks$/u)]);
    });

    it('an ask whose login was refused is not taken off the orderbook', async () => {
      await openWallet();
      const { app } = await openWithKeys();
      const { useCat21AskFor } = await import('@app/pages/cat21-create-ask/use-cat21-ask');
      answer = () => Promise.resolve({ status: 200, data: { askSats: 50_000, payTo } });
      const ask = await renderInApp(app, () => useCat21AskFor(7));
      await waitFor(() => expect(ask.current.view.step).toBe('listed'));
      requested.length = 0;
      answer = refuseLogin({ code: 'session-expired' });
      act(() => ask.current.unlist());
      await expectTold(askIsOpen);
      // The page of the password is there a moment before the ask says so.
      await waitFor(() => expect(ask.current.view.step).toBe('error'));
      expect(requested).toEqual([expect.stringMatching(/^DELETE .*\/api\/v1\/asks\/cat\/7$/u)]);
    });
  });

  it('an ask is not taken off when the lock falls after the second login', async () => {
    await openWallet();
    const { app, signer } = await openWithKeys();
    const { ordinalsAddress } = signer;
    const { useCat21AskFor } = await import('@app/pages/cat21-create-ask/use-cat21-ask');
    answer = () => Promise.resolve({ status: 200, data: { askSats: 50_000, payTo } });
    const ask = await renderInApp(app, () => useCat21AskFor(7));
    await waitFor(() => expect(ask.current.view.step).toBe('listed'));
    requested.length = 0;
    browser.stopTelling();
    answer = () => {
      // The refused login is dropped; the lock falls once the next one is kept in its place.
      const { session } = browser.chromeStorage;
      const { get } = session;
      session.get = async (...parts: Parameters<typeof get>) => {
        const isLoginKept =
          window.localStorage.getItem(
            `cat21-session-https://backend2.cat21.space-${ordinalsAddress}`
          ) !== null;
        if (isLoginKept) await browser.session.put({ [UNLOCK_ID_KEY]: 'the next unlock' });
        return get(...parts);
      };
      return Promise.resolve({ status: 401, data: {} });
    };
    act(() => ask.current.unlist());
    await expectTold(askIsOpen);
    expect(requested).toEqual([expect.stringMatching(/^DELETE /u)]);
  });
});
