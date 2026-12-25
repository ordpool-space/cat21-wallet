// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: the password page leads to the page that was open before, also from the request of a
 *         site, and what is known of a sent transaction is said again after it
 */
import '@tests/unit/jsdom-bytes';

import { hexToBytes } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  type OpenApp,
  answered,
  browser,
  closeApp,
  closing,
  crashedPages,
  drawn,
  ended,
  expectAsked,
  expectHomePage,
  lockedApp,
  loseKey,
  makeWords,
  messages,
  newBrowser,
  noteWhatIsLeft,
  openApp,
  opened,
  otherWords,
  passwordField,
  quiet,
  reloaded,
  secret,
  served,
  storeWords,
  unlock,
  waitingFeeSats,
  ways,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { describe, expect, it } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

/** The payment address of the first account. */
function firstAddress(phrase: string) {
  const { publicKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(phrase)).derive("m/84'/0'/0'/0/0");
  if (!publicKey) throw new Error('The key has no public key');
  return btc.p2wpkh(publicKey).address ?? '';
}

/** A payment of the first account that waits, with its change as the last output. */
function waitingPayment(phrase: string) {
  const { privateKey, publicKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(phrase)).derive(
    "m/84'/0'/0'/0/0"
  );
  if (!privateKey || !publicKey) throw new Error('The wallet has no key');
  const { script } = btc.p2wpkh(publicKey);
  const tx = new btc.Transaction();
  const witnessUtxo = { script, amount: 80_000n };
  tx.addInput({ txid: 'ab'.repeat(32), index: 1, witnessUtxo });
  tx.addOutputAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 30_000n);
  tx.addOutput({ script, amount: 50_000n - BigInt(waitingFeeSats) });
  tx.sign(privateKey);
  tx.finalize();
  return { rawTx: tx.hex, txid: tx.id };
}

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  it.each(['/index.html#/', '/index.html#/no-such-page', '/popup.html#/'])(
    'asks for the password once at %s, and opens the home page after it',
    async address => {
      const { router } = await lockedApp(address);
      expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
      await unlock();
      expect(opened.visited).toEqual([RouteUrls.Unlock, RouteUrls.Home]);
      await expectHomePage();
    }
  );

  // Without an answer the home page waits for the limits until its time limit.
  it('has the spending limits on the home page, as the service worker reads them', async () => {
    await lockedApp('/index.html#/');
    await unlock();
    await expectHomePage();
    const { queryClient } = await import('@app/common/persistence');
    expect(queryClient.getQueryState(['cat21-agent-limits'])).toMatchObject({
      status: 'success',
      data: { accounts: {}, others: 'none', toCheck: [] },
    });
    expect(messages).toContain(JSON.stringify({ kind: 'read' }));
  });

  it.each([
    `/index.html#${RouteUrls.Settings}`,
    '/index.html#/receive/btc',
    '/index.html#/send/btc',
    `/popup.html#${RouteUrls.Settings}`,
    '/popup.html#/receive/btc',
  ])('asks for the password once at %s, and opens that page after it', async address => {
    const { router } = await lockedApp(address);
    await unlock();
    const page = address.split('#')[1];
    expect(opened.visited).toEqual([RouteUrls.Unlock, page]);
    expect(router.state.location.pathname).toBe(page);
    expect(passwordField()).toBeNull();
    expect(crashedPages()).toEqual([]);
    // The password page has taken the place of the page, and the page its place again. The
    // receive page opened on its own adds an entry itself, to have the home page behind it.
    if (!page.startsWith(`/${RouteUrls.Receive}`))
      expect(window.history.length).toBe(opened.entries);
  });

  it('asks in the popup too, and the send form begun there comes back whole', async () => {
    const begun = { symbol: 'btc', recipient: 'the recipient typed before', amount: '0.0123' };
    const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
    const kept = {
      filledInFor: JSON.stringify([getMnemonicRootKeyFingerprint(words), 0, 'mainnet']),
      form: begun,
    };
    const { walletIdOf } = await import('@shared/storage/wallet-of-window');
    const { router } = await lockedApp('/popup.html#/', () => ({
      'form-state-7': { ...kept, walletId: walletIdOf(browser.local.all()['persist:root']) },
    }));
    expect(router.state.location.pathname).toBe(RouteUrls.Unlock);
    expect(browser.session.all()['form-state-7']).toMatchObject(kept);
    await unlock();
    expect(router.state.location.pathname).toBe('/send/btc');
    expect(router.state.location.state).toEqual({ ...begun, isSendingMax: false });
  });

  it('goes on to the home page when the person took the logo of the password page', async () => {
    const app = await lockedApp(`/popup.html#${RouteUrls.Settings}`);
    await act(() => app.router.navigate(RouteUrls.Home));
    await expectAsked(app);
    await unlock();
    expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
    await expectHomePage();
  });

  it('stays with its message after a wrong password', async () => {
    const app = await lockedApp(`/popup.html#${RouteUrls.Settings}`);
    answerAtOnce();
    fireEvent.change(screen.getByTestId(SettingsSelectors.EnterPasswordInput), {
      target: { value: 'another password' },
    });
    fireEvent.click(screen.getByTestId(SettingsSelectors.UnlockWalletBtn));
    await screen.findByText('The password you entered is invalid');
    await ended();
    expect(app.router.state.location.pathname).toBe(RouteUrls.Unlock);
    await unlock();
    expect(app.router.state.location.pathname).toBe(RouteUrls.Settings);
  });

  describe('a transaction that may have been sent', () => {
    const notice = 'The transaction may have been sent';
    const signPsbt = '#/sign-psbt?requestId=7&hex=00&tabId=7&origin=https%3A%2F%2Fcat21.space';
    const sendTransfer = '#/send-transfer?requestId=7&tabId=7&origin=https%3A%2F%2Fcat21.space';
    const pages = [
      { way: 'a send in the popup', window: '/popup.html#/', page: RouteUrls.SendBtcError },
      { way: 'a send in a tab', window: '/index.html#/', page: RouteUrls.SendBtcError },
      { way: 'sendTransfer', window: `/popup.html${sendTransfer}`, page: RouteUrls.SendBtcError },
      { way: 'signPsbt', window: `/popup.html${signPsbt}`, page: RouteUrls.RequestError },
    ];
    // These pages have no "Lock" of their own; its steps are the last of these.
    const locks: Record<string, (app: OpenApp) => Promise<OpenApp>> = {
      async 'the lock of another window'(app) {
        await loseKey(app);
        return app;
      },
      async 'a session without the key'() {
        await closeApp();
        await browser.session.api.remove('encryptionKey');
        return openApp();
      },
      async 'a lock and a window loaded again'(app) {
        await browser.session.api.remove('encryptionKey');
        await loseKey(app);
        await expectAsked(app);
        await closeApp();
        return openApp();
      },
    };

    describe.each(pages)('says so after $way', ({ window: address, page }) => {
      it.each(Object.entries(locks))('and again after %s', async (_, lock) => {
        const app = await lockedApp(address);
        await unlock();
        const error = { message: secret };
        const { shownWallet } = await import('./page-after-unlock');
        const of = shownWallet(app.store.getState());
        const known = { title: notice, message: secret, error, isOutcomeUnknown: true, of };
        await act(() => app.router.navigate(page, { replace: true, state: known }));
        await screen.findByText(notice);
        messages.length = 0;
        drawn.length = 0;

        const again = await lock(app);
        await expectAsked(again);
        expect(JSON.stringify(window.history.state)).not.toContain(secret);
        opened.visited.length = 0;
        await unlock();

        expect(await screen.findByText(notice)).toBeTruthy();
        // The request is not opened again, so nobody signs it a second time.
        expect(opened.visited).toEqual([page]);
        expect(window.history.length).toBe(opened.entries);
        expect(again.router.state.location.state).toEqual({
          isOutcomeUnknown: true,
          of,
        });
        expect(document.body.textContent).not.toContain('another account or network');
        expect(reloaded.from).toEqual([]);
        noteWhatIsLeft();
        expect(drawn.filter(text => /error broadcasting|unable to broadcast/iu.test(text))).toEqual(
          []
        );
        expect(messages.filter(message => message.includes('jsonrpc'))).toEqual([]);
      });
    });
  });

  describe.each(['index', 'popup'])('a higher fee from %s.html', page => {
    const told = 'The transaction may have been sent. Check your activity before you try again.';

    /** Raises the fee of a waiting transaction; the service worker has the new one. */
    async function raiseOnItsWay() {
      const order = Promise.withResolvers<{ rawTx: string; answer(): void }>();
      const waiting = waitingPayment(words);
      served.answers = {
        'sent-bytes': (_, reply) => reply({ kind: 'sent-bytes', rawTx: waiting.rawTx }),
        touched: (_, reply) => reply({ kind: 'touched', held: [], freed: [] }),
        send(message, reply) {
          const { rawTx } = Object(message).order;
          const answer = { result: 'unknown', detail: 'no answer' };
          order.resolve({ rawTx, answer: () => reply({ kind: 'send', answer }) });
        },
      };
      served.isRaising = true;
      const app = await lockedApp(`/${page}.html#/`);
      await unlock();
      const state = { txid: waiting.txid };
      await act(() => app.router.navigate(RouteUrls.IncreaseBtcFee, { state }));
      fireEvent.click(await screen.findByRole('button', { name: 'Raise the fee' }));
      // The coins are not known in this window, so it asks before it sends.
      fireEvent.click(await screen.findByRole('button', { name: 'I understand, continue' }));
      const { rawTx, answer } = await order.promise;
      async function answerNow() {
        await act(async () => {
          answer();
          await Promise.resolve();
        });
      }
      return { app, txid: btc.Transaction.fromRaw(hexToBytes(rawTx)).id, answerNow };
    }
    async function expectTold({ router }: OpenApp, txid: string) {
      const message = await screen.findByTestId('kept-toast');
      expect(message.textContent).toBe(`${told}${txid}Close`);
      await ended();
      expect(router.state.location.pathname).toBe(RouteUrls.Home);
      expect(passwordField()).toBeNull();
    }

    it('tells its result after the password when it came at the password page', async () => {
      const { app, txid, answerNow } = await raiseOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await answerNow();
      await expectAsked(app);
      expect(document.body.textContent).not.toContain(told);
      await unlock();
      await expectTold(app, txid);
    });

    it('tells its result that comes after the password', async () => {
      const { app, txid, answerNow } = await raiseOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await answerNow();
      await expectTold(app, txid);
    });

    it('tells its result in a wallet that stays open, and again after a lock', async () => {
      const { app, txid, answerNow } = await raiseOnItsWay();
      await answerNow();
      await expectTold(app, txid);
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await expectTold(app, txid);
    });
  });

  describe('a request of a site', () => {
    const request = '#/sign-psbt?requestId=7&hex=00&origin=https%3A%2F%2Fcat21.space';
    /** The request for the addresses. A site that is known asks for an account of a wallet. */
    async function askForAddresses(ofWallet?: string) {
      const { createRequestEncoder, getAddresses } = await import('@leather.io/rpc');
      const { getMnemonicRootKeyFingerprint } = await import('@leather.io/crypto');
      const query = new URLSearchParams({
        requestId: '7',
        tabId: '7',
        documentId: 'the page of the site',
        origin: 'https://cat21.space',
        rpcRequest: createRequestEncoder(getAddresses.request).encode({
          jsonrpc: '2.0',
          id: '7',
          method: 'getAddresses',
        }),
      });
      if (ofWallet !== undefined) {
        query.set('accountIndex', '0');
        query.set('fingerprint', getMnemonicRootKeyFingerprint(ofWallet));
      }
      return `#${RouteUrls.RpcGetAddresses}?${query.toString()}`;
    }

    it('opens after the password in the window that was loaded with it', async () => {
      await lockedApp(`/popup.html${request}`);
      expect(window.location.hash).toBe(`#${RouteUrls.Unlock}`);
      await unlock();
      // Its PSBT is none, which the page of the request finds out by itself.
      expect(opened.visited).toEqual([RouteUrls.Unlock, '/sign-psbt', RouteUrls.RequestError]);
      expect(reloaded.from).toEqual([]);
    });

    it('is read anew, so its window is loaded again, when it was loaded at the password page', async () => {
      await lockedApp(`/popup.html${request}`);
      await closeApp();
      const again = await openApp();
      await expectAsked(again);
      await unlock();
      expect(reloaded.from).toEqual([request]);
    });

    it('is not read anew once another wallet is stored: the window stays and says so', async () => {
      await lockedApp(`/popup.html${request}`);
      await closeApp();
      const again = await openApp();
      await expectAsked(again);
      // In the moment the page of the request opens, before its window is loaded again.
      const replaced = Promise.withResolvers<void>();
      again.router.subscribe(({ location }) => {
        if (location.pathname === '/sign-psbt') replaced.resolve(ways['was replaced']());
      });
      await unlock();
      await replaced.promise;
      const notice = await screen.findByTestId('old-window');
      expect(reloaded.from).toEqual([]);
      // The person sees the notice in place of the request, with the way to the Secret Key first.
      expect(notice.textContent).toContain('Another window changed the wallet in this browser.');
      expect(
        within(notice)
          .getAllByRole('button')
          .map(({ textContent }) => textContent)
      ).toEqual(['View Secret Key', 'Reload']);
      expect(crashedPages()).toEqual([]);
    });

    it('that names an account of no stored wallet leads to the start page, which makes no wallet', async () => {
      await lockedApp('/index.html#/');
      await closeApp();
      const before = browser.local.all();
      const { router, store } = await openApp(`/index.html${await askForAddresses(otherWords)}`);
      expect(router.state.location.pathname).toBe(RouteUrls.Onboarding);
      fireEvent.click(await screen.findByTestId(OnboardingSelectors.SignUpBtn));
      await screen.findByText(/A wallet is already stored in this browser/u);
      await ended();
      expect(router.state.location.pathname).toBe(RouteUrls.Onboarding);
      expect(store.getState().inMemoryKeys.keys).toEqual({});
      expect(browser.local.all()).toEqual(before);
      expect(browser.session.all()).toEqual({});
      expect(answered).toEqual([]);
    });

    // The change reaches a window a moment after it is made, and the window may be loaded again
    // in that moment.
    describe('in a window that has not heard yet of another wallet that was stored', () => {
      /** The other wallet, as a window of the same browser leaves it open. */
      async function otherOpenWallet() {
        const maker = await openApp('/index.html#/');
        await makeWords(maker, otherWords);
        await storeWords(maker, otherWords);
        await closeApp();
        await openApp('/index.html#/');
        await unlock();
        await closeApp();
        const stores = { local: browser.local.all(), session: browser.session.all() };
        newBrowser();
        localStorage.clear();
        return stores;
      }
      /** The window is loaded again for the request, with the other wallet in the storage. */
      async function loadedAgain(isKnown: boolean, isOpen: boolean) {
        const other = await otherOpenWallet();
        const address = await askForAddresses(isKnown ? words : undefined);
        await lockedApp(`/popup.html${address}`);
        await closeApp();
        const again = await openApp();
        await expectAsked(again);
        const replaced = Promise.withResolvers<void>();
        again.router.subscribe(({ location }) => {
          if (location.pathname !== RouteUrls.RpcGetAddresses) return;
          browser.stopTelling();
          replaced.resolve(browser.local.put(other.local));
        });
        await unlock();
        await replaced.promise;
        expect(reloaded.from).toEqual([address]);
        await closeApp();
        newBrowser(other.local);
        if (isOpen) await browser.session.put(other.session);
        return openApp();
      }

      it('shows the account of the other wallet, which answers the site after "Confirm" alone', async () => {
        const { router } = await loadedAgain(false, true);
        await quiet();
        expect(router.state.location.pathname).toBe(RouteUrls.RpcGetAddresses);
        const other = firstAddress(otherWords);
        expect(document.body.textContent).toContain(
          `Account 1${other.slice(0, 4)}…${other.slice(-4)}`
        );
        expect(answered).toEqual([]);
        fireEvent.click(screen.getByTestId('get-addresses-approve-button'));
        await waitFor(() => expect(closing).toEqual([RouteUrls.RpcGetAddresses]));
        expect(answered).toHaveLength(1);
        expect(JSON.stringify(answered)).toContain(other);
        expect(JSON.stringify(answered)).not.toContain(firstAddress(words));
      });

      it.each([
        { asks: 'any account', isKnown: false, isOpen: false, page: RouteUrls.Unlock },
        // The account it names is in no stored wallet.
        { asks: 'the account of before', isKnown: true, isOpen: true, page: RouteUrls.Onboarding },
        { asks: 'the account of before', isKnown: true, isOpen: false, page: RouteUrls.Onboarding },
      ])(
        'the site hears nothing at $page: it asks $asks, the other wallet is open: $isOpen',
        async ({ isKnown, isOpen, page }) => {
          const { router } = await loadedAgain(isKnown, isOpen);
          await quiet();
          expect(router.state.location.pathname).toBe(page);
          expect(answered).toEqual([]);
        }
      );
    });
  });
});
