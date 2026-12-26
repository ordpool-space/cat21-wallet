// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, its store, its pages and the signer behind them, and the check
 *         of the service worker before it notes the coins of a signed transaction
 * Faked:  chrome, the network (it has the one coin of the request and refuses the rest), argon2
 * Proves: a window that missed that the wallet was locked gives no signature away, says why, and asks for
 *         the password
 */
import '@tests/unit/jsdom-bytes';

import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';

import { bytesToHex } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import {
  type OpenApp,
  ROOT,
  answered,
  browser,
  closeApp,
  heard,
  lockedApp,
  nothingSent,
  openApp,
  passwordField,
  pathOfWindow,
  served,
  unlock,
  words,
} from '@tests/unit/app-window';
import { esploraTransaction, sentTransaction } from '@tests/unit/esplora-tx-fetch';
import { describe, expect, it } from 'vitest';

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
    heard.length = 0;
    browser.stopTelling();
    await lockElsewhere();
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
    await browser.chromeStorage.session.set({
      encryptionKey: 'the key of the next unlock',
      [UNLOCKED_KEY]: true,
      [UNLOCK_ID_KEY]: 'the next unlock',
    });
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

async function sessionSigner({ store }: OpenApp) {
  const { queryClient } = await import('@app/common/persistence');
  const { useCat21SessionSigner } = await import(
    '@app/common/cat21-orderbook/use-cat21-session-signer'
  );
  return renderHook(() => useCat21SessionSigner(), {
    wrapper: ({ children }) => (
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>{children}</MemoryRouter>
        </QueryClientProvider>
      </Provider>
    ),
  }).result.current;
}

async function signIn(app: OpenApp) {
  const { signBip322 } = await sessionSigner(app);
  return signBip322('sign in to the orderbook');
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
      await expect(assertMayPost()).rejects.toThrow();
    }
  );

  it('gets it from a window of an open wallet', async () => {
    await openWallet();
    const { assertMayPost } = await sessionSigner(await openApp('/popup.html#/'));
    await expect(assertMayPost()).resolves.toBeUndefined();
  });
});
