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
import { act, fireEvent, screen, within } from '@testing-library/react';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  type OpenApp,
  browser,
  btcTx,
  closeApp,
  crashedPages,
  drawn,
  ended,
  expectAsked,
  expectHomePage,
  lockedApp,
  loseKey,
  messages,
  noteWhatIsLeft,
  openApp,
  opened,
  passwordField,
  reloaded,
  secret,
  served,
  unlock,
  ways,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { describe, expect, it } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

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

    /** The payment address of the first account. */
    function ownAddress() {
      const { publicKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive(
        "m/84'/0'/0'/0/0"
      );
      if (!publicKey) throw new Error('The key has no public key');
      return btc.p2wpkh(publicKey).address ?? '';
    }

    /** Raises the fee of a waiting transaction; the service worker has the new one. */
    async function raiseOnItsWay() {
      const order = Promise.withResolvers<{ rawTx: string; answer(): void }>();
      served.answerPort = (message, reply) => {
        const { kind, order: sent } = Object(message);
        if (kind === 'touched') reply({ kind, held: [], freed: [] });
        if (kind !== 'send') return;
        const answer = { result: 'unknown', detail: 'no answer' };
        order.resolve({ rawTx: sent.rawTx, answer: () => reply({ kind, answer }) });
      };
      served.isRaising = true;
      const app = await lockedApp(`/${page}.html#/`);
      await unlock();
      const own = ownAddress();
      const recipient = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
      const waiting = {
        ...btcTx,
        fee: 1_000,
        vin: [
          { txid: 'ab'.repeat(32), vout: 1, prevout: { scriptpubkey_address: own, value: 80_000 } },
        ],
        vout: [
          { scriptpubkey_address: recipient, value: 30_000 },
          { scriptpubkey_address: own, value: 49_000 },
        ],
      };
      await act(() => app.router.navigate(RouteUrls.IncreaseBtcFee, { state: { btcTx: waiting } }));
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
  });
});
