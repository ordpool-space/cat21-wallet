// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: the result of a send is said once the wallet is open, whatever page is open then, and
 *         until then nothing of the payment is stored or shown
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import {
  type OpenApp,
  browser,
  closeApp,
  crashedPages,
  drawn,
  ended,
  expectAsked,
  lockedApp,
  loseKey,
  noteWhatIsLeft,
  nothingSent,
  openApp,
  openWithoutState,
  password,
  press,
  quiet,
  restoreOther,
  secret,
  served,
  unlock,
  ways,
  words,
} from '@tests/unit/app-window';
import { answerAtOnce } from '@tests/unit/password-worker';
import { describe, expect, it, vi } from 'vitest';

import { getMnemonicRootKeyFingerprint } from '@leather.io/crypto';

import { RouteUrls } from '@shared/route-urls';

const recipient = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

/** A finished transaction of somebody's coin: an amount to the recipient, 1,000 sats for the fee. */
async function signedTransaction(index = 0, sats = 10_000n) {
  const { segwitKey, segwitPayment } = await import('@tests/unit/psbt-signing-wallet');
  const { Transaction } = await import('@scure/btc-signer');
  const { bytesToHex } = await import('@noble/hashes/utils');
  const { script } = segwitPayment();
  const tx = new Transaction();
  const witnessUtxo = { script, amount: sats + 1_000n };
  tx.addInput({ txid: 'ab'.repeat(32), index, witnessUtxo });
  tx.addOutputAddress(recipient, sats);
  const psbt = bytesToHex(tx.toPSBT());
  tx.sign(segwitKey.privateKey);
  tx.finalize();
  return { rawTx: tx.hex, psbt, txid: tx.id };
}

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  describe.each(['index', 'popup'])('a send from %s.html', page => {
    const elsewhere = 'The wallet may be on another account or network now.';
    const answers = {
      sent(txid: string) {
        return { result: 'sent', txid };
      },
      'not sent': () => ({ result: 'refused', reason: 'locked' }),
      unknown: () => ({ result: 'unknown', detail: secret }),
    };
    const told = {
      sent: 'The transaction was sent.',
      'not sent': 'The transaction was not sent.',
      unknown: 'The transaction may have been sent',
    };

    /** A payment as the pages of a send hand it on, and which of the coins it spends. */
    const payment = {
      amount: '0.0001',
      sats: 10_000n,
      to: recipient,
      isSendingMax: false,
      coin: 0,
    };
    const twice = { ...payment, amount: '0.0002', sats: 20_000n, coin: 1 };
    /** The first account of the wallet, on the network it starts with. */
    const madeFor = {
      accountId: `${getMnemonicRootKeyFingerprint(words)}:0`,
      networkId: 'mainnet',
    };
    async function reviewOf(
      { amount, to, isSendingMax }: typeof payment,
      rawTx: string,
      psbt = ''
    ) {
      // The page takes only what was made since the window was last unlocked.
      const { currentPageLoad } = await import('@app/common/page-load');
      return {
        tx: rawTx,
        unsignedTx: rawTx,
        psbt,
        values: { recipient: to, amount, symbol: 'btc' },
        isSendingMax,
        fee: 1_000,
        droppedChange: 0,
        feeRate: 5,
        choice: { option: 'standard' },
        calculatedAt: Date.now(),
        change: null,
        time: '',
        madeFor,
        madeIn: currentPageLoad(),
      };
    }
    /** The review page asks the service worker as it opens. A send is answered once it is told to. */
    function nextOrder() {
      const order = Promise.withResolvers<(answer: unknown) => void>();
      served.answers = {
        ...nothingSent,
        touched: (_, reply) => reply({ kind: 'touched', held: [], freed: [] }),
        send: (_, reply) => order.resolve(answer => reply({ kind: 'send', answer })),
      };
      return order.promise;
    }
    /** Presses the button of the open review page. */
    async function pressConfirm() {
      await press('Confirm and send transaction');
      // The coins are not known in this window, so it asks before it sends.
      await press('I understand, continue');
    }
    async function confirmSend(app: OpenApp, sent = payment) {
      const order = nextOrder();
      const { rawTx, psbt, txid } = await signedTransaction(sent.coin, sent.sats);
      const review = await reviewOf(sent, rawTx, psbt);
      await act(() => app.router.navigate(RouteUrls.SendBtcConfirmation, { state: review }));
      await pressConfirm();
      return { answer: await order, txid };
    }
    async function sendOnItsWay(sent = payment) {
      const app = await lockedApp(`/${page}.html#/`);
      await unlock();
      return { app, ...(await confirmSend(app, sent)) };
    }
    /** The answers of the service worker, all of them in one go. */
    async function hear(...given: (() => void)[]) {
      await act(async () => {
        given.forEach(give => give());
        await Promise.resolve();
      });
      await ended();
    }
    /** What stays in the browser of the messages and of the page: no payment and no sentence. */
    function expectNothingPrivateStored() {
      const stored = JSON.stringify([window.history.state, { ...window.sessionStorage }]);
      for (const part of [recipient, 'amount', secret, 'transaction', 'activity'])
        expect(stored).not.toContain(part);
    }
    function message() {
      return screen.queryByTestId('kept-toast')?.textContent ?? '';
    }

    it.each(['sent', 'not sent', 'unknown'] as const)(
      'says after the password what came while the password page stood there: %s',
      async result => {
        const { app, answer, txid } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await act(async () => {
          answer(answers[result](txid));
          await Promise.resolve();
        });
        await waitFor(() => expect(JSON.stringify(window.history.state)).toMatch(/"of":/u));
        await waitFor(() =>
          expect(JSON.stringify(window.history.state)).toMatch(/isOutcomeUnknown|"late"/u)
        );
        await expectAsked(app);
        const kept = JSON.stringify(window.history.state);
        expect([kept.includes(recipient), kept.includes(secret), kept.includes('amount')]).toEqual([
          false,
          false,
          false,
        ]);
        await unlock();

        expect(await screen.findByText(told[result])).toBeTruthy();
        expect(document.body.textContent?.includes(txid)).toBe(result !== 'not sent');
        expect(document.body.textContent).not.toContain(elsewhere);
        expect(app.router.state.location.pathname).toBe(
          result === 'sent' ? `/sent/btc/${txid}` : RouteUrls.SendBtcError
        );
        expect(crashedPages()).toEqual([]);
      }
    );

    it.each(['sent', 'not sent', 'unknown'] as const)(
      'says above the page what came after the password, and again after a lock: %s',
      async result => {
        const { app, answer, txid } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        expect(app.router.state.location.pathname).toBe('/send/btc');
        await hear(() => answer(answers[result](txid)));

        await screen.findByTestId('kept-toast');
        await ended();
        expect(message()).toContain(told[result]);
        expect(message().includes(txid)).toBe(result !== 'not sent');
        // One that was not sent is to be sent again; the form of any other gives way.
        const { pathname, state: open } = app.router.state.location;
        const { recipient: to, amount } = Object(open);
        expect([pathname, to, amount]).toEqual(
          result === 'not sent'
            ? ['/send/btc', recipient, '0.0001']
            : [RouteUrls.Home, undefined, undefined]
        );

        await loseKey(app);
        await expectAsked(app);
        expect(document.body.textContent).not.toContain(told[result]);
        await unlock();
        await screen.findByTestId('kept-toast');
        expect(message()).toContain(told[result]);
      }
    );

    it.each([
      ['its own account', 0, false],
      ['another account', 1, true],
    ])(
      'opens the page of the fees after the password for %s of the send',
      async (_, accountIndex, isStopped) => {
        const app = await lockedApp(`/${page}.html#/`);
        await unlock();
        const accountId = `${getMnemonicRootKeyFingerprint(words)}:${accountIndex}`;
        const state = {
          values: { recipient, amount: '0.0001', symbol: 'btc' },
          isSendingMax: false,
          madeFor: { accountId, networkId: 'mainnet' },
        };
        await act(() => app.router.navigate(RouteUrls.SendBtcChooseFee, { state }));
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        expect(app.router.state.location.pathname).toBe(RouteUrls.SendBtcChooseFee);
        expect(screen.queryByRole('button', { name: 'Start again' }) !== null).toBe(isStopped);
        expect(crashedPages()).toEqual([]);
      }
    );

    it.each(
      Object.entries(ways).flatMap(([name, change]) =>
        (['sent', 'not sent', 'unknown'] as const).flatMap(result =>
          [false, true].map(isLocked => ({ name, change, result, isLocked }))
        )
      )
    )(
      'shows the notice alone once the wallet $name, and says what came: $result, locked: $isLocked',
      async ({ name, change, result, isLocked }) => {
        const { app, answer, txid } = await sendOnItsWay();
        if (isLocked) {
          await loseKey(app);
          await expectAsked(app);
        }
        await act(change);
        await screen.findByTestId('old-window');
        await ended();
        await hear(() => answer(answers[result](txid)));

        // A window forgets its keys once its wallet is removed.
        const isOpen = !isLocked && name === 'was replaced';
        // Behind the notice the result waits at its page, or the home page takes the place of
        // the payment.
        const paidPage = isLocked ? `/sent/btc/${txid}` : RouteUrls.Home;
        const behind = {
          sent: paidPage,
          'not sent': isOpen ? RouteUrls.SendBtcConfirmation : RouteUrls.SendBtcError,
          unknown: isLocked ? RouteUrls.SendBtcError : RouteUrls.Home,
        };
        await waitFor(() => expect(app.router.state.location.pathname).toBe(behind[result]));
        await waitFor(() => expect(message().includes(told[result])).toBe(isOpen));
        await ended();

        const notice = screen.getByTestId('old-window').textContent ?? '';
        const inNotice = { sent: 'Sent', 'not sent': '', unknown: told.unknown };
        expect(notice).toContain(inNotice[result]);
        expect(notice.includes(told.unknown)).toBe(result === 'unknown');
        expect(notice.includes(txid)).toBe(result !== 'not sent');
        // No page is there: all that can be pressed belongs to the notice or to the line above it.
        for (const button of document.querySelectorAll('button, input'))
          expect(button.closest('[data-testid=old-window], [data-testid=kept-toast]')).toBeTruthy();
        expect(document.body.textContent).not.toContain(recipient);
        expect(crashedPages()).toEqual([]);
      }
    );

    it.each([
      { first: 'sent', second: 'unknown', isTogether: false },
      { first: 'unknown', second: 'sent', isTogether: false },
      { first: 'unknown', second: 'unknown', isTogether: false },
      { first: 'not sent', second: 'unknown', isTogether: true },
      { first: 'unknown', second: 'sent', isTogether: true },
    ] as const)(
      'says each of two results that came at the password page: $first, then $second',
      async ({ first, second, isTogether }) => {
        const { app, ...one } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        const other = await confirmSend(app, twice);
        await loseKey(app);
        await expectAsked(app);

        // The send that was confirmed last is answered first.
        const given = [
          () => other.answer(answers[first](other.txid)),
          () => one.answer(answers[second](one.txid)),
        ];
        if (isTogether) await hear(...given);
        else {
          await hear(given[0]);
          await waitFor(() =>
            expect(JSON.stringify(window.history.state)).toMatch(/isOutcomeUnknown|"late"/u)
          );
          await hear(given[1]);
        }
        await waitFor(() => expect(window.sessionStorage).toHaveLength(1));
        await expectAsked(app);
        for (const text of Object.values(told))
          expect(document.body.textContent).not.toContain(text);
        expectNothingPrivateStored();
        await unlock();

        // The first has its own page, the second its line above it.
        expect(app.router.state.location.pathname).toBe(
          first === 'sent' ? `/sent/btc/${other.txid}` : RouteUrls.SendBtcError
        );
        await screen.findByTestId('kept-toast');
        expect(message()).toContain(told[second]);
        expect(message()).toContain(one.txid);
        expect(message()).not.toContain(other.txid);
        const whole = document.body.textContent ?? '';
        expect(whole).toContain(told[first]);
        expect(whole.includes(other.txid)).toBe(first !== 'not sent');
        expect(whole).not.toContain(elsewhere);
      }
    );

    it('still says it when the window is loaded again, but not before the password', async () => {
      const { app, answer, txid } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(message()).toContain(txid);
      expectNothingPrivateStored();

      await browser.session.api.remove('encryptionKey');
      await loseKey(app);
      await expectAsked(app);
      await closeApp();
      noteWhatIsLeft();
      drawn.length = 0;
      const again = await openApp();
      await expectAsked(again);
      noteWhatIsLeft();
      expect(drawn.length).toBeGreaterThan(0);
      expect(drawn.filter(text => text.includes(txid) || text.includes(told.unknown))).toEqual([]);
      await unlock();
      await screen.findByTestId('kept-toast');
      expect(message()).toContain(told.unknown);
      expect(message()).toContain(txid);
      expect(message()).not.toContain(elsewhere);

      const { userSwitchesAccount } = await import('@app/store/active/active.slice');
      const { selectCurrentAccount } = await import(
        '@app/store/software-keys/software-key.selectors'
      );
      const { fingerprint } = selectCurrentAccount(again.store.getState());
      act(() => void again.store.dispatch(userSwitchesAccount({ fingerprint, accountIndex: 1 })));
      expect(message()).toContain(elsewhere);
    });

    it('still says that one may have been sent once another payment was, until it is closed', async () => {
      const { app, ...one } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => one.answer(answers.unknown()));
      const other = await confirmSend(app, twice);
      await hear(() => other.answer(answers.sent(other.txid)));
      await waitFor(() =>
        expect(app.router.state.location.pathname).toBe(`/sent/btc/${other.txid}`)
      );
      function expectTheFirst() {
        expect(message()).toContain(told.unknown);
        expect(message()).toContain(one.txid);
        expect(message()).not.toContain(other.txid);
      }
      expectTheFirst();
      await closeApp();
      await openApp();
      await screen.findByTestId('kept-toast');
      expectTheFirst();
      const line = await screen.findByTestId('kept-toast');
      fireEvent.click(within(line).getByRole('button', { name: 'Close' }));
      expect(message()).toBe('');
      await closeApp();
      await openApp();
      expect(message()).toBe('');
    });

    it('says nothing more of it once the wallet is removed', async () => {
      const { app, answer } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(window.sessionStorage).toHaveLength(1);
      const { resetWallet } = await import('@leather.io/state');
      // The service worker removes the wallet before the window shows none.
      await browser.local.api.remove('persist:root');
      act(() => void app.store.dispatch(resetWallet()));
      await waitFor(() => expect(window.sessionStorage).toHaveLength(0));
      await ended();
      expect(message()).toBe('');
    });

    it.each([
      ['cannot be read', () => Promise.reject(new Error('no answer'))],
      [
        'is not read in time',
        // Longer than redux-persist waits before it goes on without the state.
        () => new Promise<never>((_, reject) => setTimeout(reject, 6_000, new Error('late'))),
      ],
    ])('still says it after a window whose stored state %s', async (_, read) => {
      const { app, answer, txid } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(message()).toContain(txid);
      await closeApp();

      vi.spyOn(browser.local.api, 'get').mockImplementationOnce(read);
      const { store, writes } = await openWithoutState();
      expect(Object.keys(Object(store.getState()).softwareKeys.entities)).toEqual([]);
      expect(message()).toBe('');
      await quiet();
      expect(writes).toEqual([]);
      await closeApp();

      await openApp();
      await screen.findByTestId('kept-toast');
      expect(message()).toContain(told.unknown);
      expect(message()).toContain(txid);
    });

    it('says that it is about another wallet once a restored one took its place', async () => {
      const { app, answer, txid } = await sendOnItsWay();
      await loseKey(app);
      await expectAsked(app);
      await unlock();
      await hear(() => answer(answers.unknown()));
      expect(message()).toContain(txid);
      expect(message()).not.toContain(elsewhere);
      const { selectCurrentAccount } = await import(
        '@app/store/software-keys/software-key.selectors'
      );
      const before = selectCurrentAccount(app.store.getState()).fingerprint;
      await loseKey(app);
      await expectAsked(app);

      await restoreOther(app);
      answerAtOnce();
      fireEvent.change(await screen.findByTestId(OnboardingSelectors.NewPasswordInput), {
        target: { value: `${password} again` },
      });
      await screen.findByText('Strong');
      const set = screen.getByTestId<HTMLButtonElement>(OnboardingSelectors.SetPasswordBtn);
      await waitFor(() => expect(set.disabled).toBe(false));
      fireEvent.click(set);
      await screen.findByTestId('kept-toast');
      expect(selectCurrentAccount(app.store.getState()).fingerprint).not.toBe(before);
      expect(message()).toContain(told.unknown);
      expect(message()).toContain(txid);
      expect(message()).toContain(elsewhere);
    });

    describe('a page that holds the payment', () => {
      const stays = 'stays';
      const other = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
      const max = { ...payment, isSendingMax: true };
      const pagesOfSend = {
        form: ({ to, amount, isSendingMax }: typeof payment) => ({
          path: '/send/btc',
          state: { recipient: to, amount, isSendingMax },
        }),
        fees: ({ to, amount, isSendingMax }: typeof payment) => ({
          path: RouteUrls.SendBtcChooseFee,
          state: { values: { recipient: to, amount, symbol: 'btc' }, isSendingMax, madeFor },
        }),
        review: () => ({ path: RouteUrls.SendBtcConfirmation, state: null }),
      };
      it.each([
        ['the form', 'form', payment, payment, 'unknown', RouteUrls.Home],
        ['the page of the fees', 'fees', payment, payment, 'unknown', RouteUrls.Home],
        ['the review', 'review', payment, payment, 'sent', RouteUrls.Home],
        [
          'the amount written another way',
          'form',
          payment,
          { ...payment, amount: '.00010' },
          'sent',
          RouteUrls.Home,
        ],
        [
          'the address in capitals',
          'form',
          payment,
          { ...payment, to: recipient.toUpperCase() },
          'sent',
          RouteUrls.Home,
        ],
        ['all there is, twice', 'form', max, { ...max, amount: '0.0003' }, 'sent', RouteUrls.Home],
        ['one that was not sent', 'fees', payment, payment, 'not sent', stays],
        ['another amount', 'fees', payment, { ...payment, amount: '0.0002' }, 'sent', stays],
        ['another recipient', 'review', payment, { ...payment, to: other }, 'unknown', stays],
        ['all there is, after an amount', 'form', payment, max, 'sent', stays],
        ['all there is, to another recipient', 'form', max, { ...max, to: other }, 'sent', stays],
      ] as const)('gives way or stays with %s', async (_, name, sent, open, result, then) => {
        const { app, answer, txid } = await sendOnItsWay(sent);
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        const { rawTx } = await signedTransaction(1);
        const { path, state: given } = pagesOfSend[name](open);
        const state = name === 'review' ? await reviewOf(open, rawTx) : given;
        await act(() => app.router.navigate(path, { replace: true, state }));
        await ended();
        await hear(() => answer(answers[result](txid)));

        await screen.findByTestId('kept-toast');
        await ended();
        expect(message()).toContain(told[result]);
        expect(app.router.state.location.pathname).toBe(then === stays ? path : then);
        expect(crashedPages()).toEqual([]);
        if (then === stays) return;
        // The payment is not one step back either.
        const { key } = app.router.state.location;
        act(() => window.history.back());
        await waitFor(() => expect(app.router.state.location.key).not.toBe(key));
        await ended();
        expect(app.router.state.location.state).toBeNull();
        expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
      });

      /** Back and Forward open the same entry of the history, as a page of its own. */
      async function openAgain({ router }: OpenApp) {
        const { key } = router.state.location;
        const review = await screen.findByTestId(SendCryptoAssetSelectors.ConfirmationDetails);
        act(() => window.history.back());
        // React may leave out a page that is gone before it is drawn, and the review would stay.
        await waitFor(() => expect(review.isConnected).toBe(false));
        await ended();
        act(() => window.history.forward());
        await waitFor(() =>
          expect(router.state.location.pathname).toBe(RouteUrls.SendBtcConfirmation)
        );
        await screen.findByTestId(SendCryptoAssetSelectors.ConfirmationDetails);
        await ended();
        expect(router.state.location.key).toBe(key);
      }

      it.each(['sent', 'unknown'] as const)(
        'gives way with the review that was opened again: %s',
        async result => {
          const { app, answer, txid } = await sendOnItsWay();
          await openAgain(app);
          await hear(() => answer(answers[result](txid)));
          await screen.findByTestId('kept-toast');
          await ended();
          expect(message()).toContain(told[result]);
          expect(app.router.state.location.pathname).toBe(RouteUrls.Home);
        }
      );

      it('stays with the review that was opened again and pressed there', async () => {
        const { app, answer, txid } = await sendOnItsWay();
        await openAgain(app);
        const order = nextOrder();
        await pressConfirm();
        const answerAgain = await order;
        await hear(() => answer(answers.unknown()));
        await screen.findByTestId('kept-toast');
        expect(message()).toContain(txid);
        expect(app.router.state.location.pathname).toBe(RouteUrls.SendBtcConfirmation);
        await hear(() => answerAgain(answers.sent(txid)));
        await waitFor(() => expect(app.router.state.location.pathname).toBe(`/sent/btc/${txid}`));
        // Its own page says it, so the line of the same transaction ends.
        expect(message()).toBe('');
      });

      it('stays while it sends the payment itself, and tells its own result', async () => {
        const { app, ...one } = await sendOnItsWay();
        await loseKey(app);
        await expectAsked(app);
        await unlock();
        const again = await confirmSend(app, { ...payment, coin: 1 });
        await hear(() => one.answer(answers.unknown()));
        expect(app.router.state.location.pathname).toBe(RouteUrls.SendBtcConfirmation);
        expect(message()).toContain(one.txid);
        await hear(() => again.answer(answers.sent(again.txid)));
        await waitFor(() =>
          expect(app.router.state.location.pathname).toBe(`/sent/btc/${again.txid}`)
        );
        expect(message()).toContain(one.txid);
      });
    });

    it.each(['account', 'network'])(
      'names the one it was sent from when the %s is switched while it is sent',
      async switched => {
        const { app, answer } = await sendOnItsWay();
        const { userSwitchesAccount } = await import('@app/store/active/active.slice');
        const { networksSlice } = await import('@app/store/networks/networks.slice');
        const { selectCurrentAccount } = await import(
          '@app/store/software-keys/software-key.selectors'
        );
        const { fingerprint } = selectCurrentAccount(app.store.getState());
        act(() => {
          app.store.dispatch(
            switched === 'account'
              ? userSwitchesAccount({ fingerprint, accountIndex: 1 })
              : networksSlice.actions.changeNetwork('testnet4')
          );
        });
        await ended();
        await act(async () => {
          answer(answers.unknown());
          await Promise.resolve();
        });
        if (switched === 'network') {
          // The router is made anew for another network, so the window is loaded once more.
          await ended();
          await closeApp();
          await openApp();
        }
        await waitFor(() => expect(document.body.textContent).toContain(told.unknown));
        expect(document.body.textContent).toContain(elsewhere);
      }
    );
  });
});
