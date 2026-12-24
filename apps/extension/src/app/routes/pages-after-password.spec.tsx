// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: each address of the route table opens its own page again after the password, and
 *         nothing else of that page is kept
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import {
  type OpenApp,
  addressesOf,
  browser,
  closeApp,
  closing,
  crashText,
  crashedPages,
  ended,
  expectAsked,
  lockedApp,
  loseKey,
  openApp,
  opened,
  passwordField,
  pathOfWindow,
  quiet,
  reloaded,
  secret,
  unlock,
  waitingTxid,
} from '@tests/unit/app-window';
import { describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

const typed = { recipient: 'the recipient typed before', amount: '0.0123' };
/** Whatever a page may have, in one state. */
const state = {
  ...typed,
  values: { ...typed, tx: secret },
  tx: secret,
  unsignedTx: secret,
  psbt: secret,
  utxos: [secret],
  intent: { recipient: secret },
  message: secret,
  error: { message: secret },
  inputsToSign: [secret],
  txid: waitingTxid,
  btcTx: { txid: waitingTxid, note: secret },
  backgroundLocation: { pathname: '/', state: { tx: secret } },
};

function isErrorPage() {
  return document.body.textContent?.includes(crashText) === true;
}
interface Outcome {
  /** The page that is open in the end. */
  opens: string;
  shows:
    | 'the page'
    | 'the page, without a password'
    | 'the error page'
    | 'the error page, and closes';
}
function each(shows: Outcome['shows'], ...addresses: string[]): Record<string, Outcome> {
  return Object.fromEntries(addresses.map(opens => [opens, { opens, shows }]));
}
function leadTo(opens: string, ...addresses: string[]): Record<string, Outcome> {
  return Object.fromEntries(addresses.map(address => [address, { opens, shows: 'the page' }]));
}
const home: Outcome = { opens: RouteUrls.Home, shows: 'the page' };

/**
 * Each address of the route table, a parameter filled with its name, except the steps with a
 * Ledger: what a window without the request of a site shows there after the password.
 */
const outcomes: Record<string, Outcome> = {
  ...each(
    'the page',
    '/',
    '/receive',
    '/receive/stx',
    '/receive/btc',
    '/receive/btc-taproot',
    '/receive/collectible',
    '/send',
    '/send/btc',
    '/send/btc/disabled',
    '/send/btc/choose-fee',
    '/send/stx',
    '/send/stx/edit-tx-nonce',
    '/token/',
    '/view-secret-key',
    '/settings',
    '/cat21-agent-policy',
    '/cat21-mint',
    '/cat21-transfer',
    '/cat21-create-ask',
    '/cat21-buy',
    '/cat21-list',
    '/manage-tokens',
    '/select-theme',
    '/transaction',
    '/transaction/edit-tx-nonce'
  ),
  // They belong to no wallet.
  ...each('the page, without a password', '/unauthorized-request', '/forgot-password'),
  // A review and a sheet open the form they belong to.
  ...leadTo('/send/btc', '/send/btc/confirm', '/send/btc/recipient-accounts'),
  ...leadTo('/send/stx', '/send/stx/recipient-accounts'),
  // Nobody has a token of this name, so its form opens the choice of what to send.
  ...leadTo('/send', '/send/symbol/contractId'),
  ...leadTo('/cat21-mint', '/cat21-mint-confirm'),
  ...leadTo('/cat21-transfer', '/cat21-transfer-confirm'),
  ...leadTo('/cat21-create-ask', '/cat21-create-ask-confirm'),
  ...leadTo('/cat21-buy', '/cat21-buy-confirm'),
  // They show what another page hands them, or belong to no open wallet.
  ...leadTo(
    '/',
    '/increase-fee/btc',
    '/send/btc/error',
    '/sent/btc/txId',
    '/send/stx/confirm',
    '/send/stx/confirm/broadcast-error',
    '/send/symbol/contractId/confirm',
    '/send/symbol/contractId/confirm/broadcast-error',
    '/send/symbol/contractId/edit-tx-nonce',
    '/send/symbol/contractId/recipient-accounts',
    '/sent/symbol/txid',
    '/unlock',
    '/request-error',
    '/get-started',
    '/back-up-secret-key',
    '/set-password',
    '/sign-in',
    '/cat21-accept-bid-confirm',
    '/transaction/broadcast-error',
    '/stx-call-contract/edit-nonce',
    '/stx-call-contract/broadcast-error',
    '/stx-deploy-contract/edit-nonce',
    '/stx-deploy-contract/broadcast-error',
    '/stx-sign-transaction/edit-nonce',
    '/stx-sign-transaction/broadcast-error',
    '/stx-transfer-sip9-nft/edit-nonce',
    '/stx-transfer-sip9-nft/broadcast-error',
    '/stx-transfer-sip10-ft/edit-nonce',
    '/stx-transfer-sip10-ft/broadcast-error',
    '/stx-transfer-stx/edit-nonce',
    '/stx-transfer-stx/broadcast-error',
    '/sign-psbt/summary',
    '/no-such-page'
  ),
  // The wallet opens these with a request in the address. Without one they have nothing to show.
  ...each(
    'the error page',
    '/choose-account',
    '/signature',
    '/psbt',
    '/get-addresses',
    '/sign-bip322-message',
    '/sign-psbt',
    '/sign-stacks-message',
    '/stx-sign-transaction/edit-tx-nonce'
  ),
  ...each(
    'the error page, and closes',
    '/send-transfer',
    '/send-transfer/edit-fee',
    '/stx-call-contract',
    '/stx-call-contract/edit-fee',
    '/stx-deploy-contract',
    '/stx-deploy-contract/edit-fee',
    '/stx-sign-transaction',
    '/stx-sign-transaction/edit-fee',
    '/stx-transfer-sip9-nft',
    '/stx-transfer-sip9-nft/edit-fee',
    '/stx-transfer-sip10-ft',
    '/stx-transfer-sip10-ft/edit-fee',
    '/stx-transfer-stx',
    '/stx-transfer-stx/edit-fee'
  ),
};

const stepsOfMessage = [
  'connect-your-ledger',
  'ledger-connection-error',
  'successfully-connected-your-ledger',
  'checking-app-version',
  'please-wait',
  'awaiting-approval',
  'your-ledger-disconnected',
  'action-rejected',
  'wrong-ledger-device',
  'ledger-payload-invalid',
  'unsupported-browser',
];
const stepsOfTransaction = [
  ...stepsOfMessage,
  'outdated-app-warning',
  'transaction-broadcast-error',
];
/** The steps with a Ledger, at each page that signs. */
const signing = [
  ...['/signature', '/sign-stacks-message'].map(address => ({ address, steps: stepsOfMessage })),
  ...[
    '/send/btc',
    '/send/btc/choose-fee',
    '/send/stx/confirm',
    '/send/symbol/contractId/confirm',
    '/transaction',
    '/send-transfer',
    '/sign-bip322-message',
    '/sign-psbt',
    '/stx-call-contract',
    '/stx-deploy-contract',
    '/stx-sign-transaction',
    '/stx-transfer-sip9-nft',
    '/stx-transfer-sip10-ft',
    '/stx-transfer-stx',
  ].map(address => ({ address, steps: stepsOfTransaction })),
];

/** What the window shows now, as it was drawn. */
function shownNow() {
  return {
    opens: pathOfWindow(),
    drawn: opened.drawn,
    isErrorPage: isErrorPage(),
    asks: passwordField() !== null,
    closing: [...new Set(closing)],
    crashed: crashedPages(),
  };
}
/** Nothing else of a page is in the history: neither a transaction nor a message. */
function expectNothingKept() {
  expect(JSON.stringify(window.history.state)).not.toContain(secret);
}

/**
 * Opens a page while the wallet is locked, and locks the wallet once more while the page is
 * open. The window is locked at its start.
 */
async function expectOutcome(app: OpenApp, address: string, { opens, shows }: Outcome) {
  const expected = {
    opens,
    drawn: opens,
    isErrorPage: shows.startsWith('the error page'),
    asks: passwordOf(opens),
    closing: shows === 'the error page, and closes' ? [opens] : [],
    crashed: shows.startsWith('the error page') ? [opens] : [],
  };
  async function expectShown() {
    await waitFor(() => expect(isErrorPage()).toBe(expected.isErrorPage));
    await ended();
    expect(shownNow()).toEqual(expected);
  }

  await act(() => app.router.navigate(`${address}?requestId=7`, { state }));
  await ended();
  if (shows === 'the page, without a password') {
    await waitFor(() => expect(opened.drawn).toBe(opens));
    return await expectShown();
  }
  await expectAsked(app);
  // The password page itself keeps what this test opened it with.
  if (address !== RouteUrls.Unlock) expectNothingKept();
  await unlock();
  await expectShown();

  await loseKey(app);
  // The error page asks for no password.
  if (expected.isErrorPage) return await expectShown();
  await expectAsked(app);
  expectNothingKept();
  await unlock();
  await expectShown();
}

/** The page with the words asks for the password also while the wallet is open. */
function passwordOf(pathname: string) {
  return pathname === RouteUrls.ViewSecretKey;
}

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  describe.each(['index', 'popup'])('in %s.html', page => {
    const cases = Object.entries(outcomes).map(([address, outcome]) => ({ address, ...outcome }));

    it('has one of the cases below for each address of the route table', async () => {
      const { router } = await lockedApp(`/${page}.html#/`);
      const steps = signing.flatMap(({ address, steps }) =>
        steps.map(step => `${address}/${step}`)
      );
      const taken = [...cases.map(({ address }) => address), ...steps];
      expect(taken.sort()).toEqual(addressesOf(router).sort());
    });

    it.each(cases)('$address: $shows at $opens', async ({ address, opens, shows }) => {
      const app = await lockedApp(`/${page}.html#/`);
      await expectOutcome(app, address, { opens, shows });
    });

    it.each(signing)('$address: each step with a Ledger leads home', async ({ address, steps }) => {
      const app = await lockedApp(`/${page}.html#/`);
      for (const step of steps) {
        await expectOutcome(app, `${address}/${step}`, home);
        await loseKey(app);
        await expectAsked(app);
      }
    });

    it('opens the same page again after "Lock", which loads the window anew', async () => {
      const app = await lockedApp(`/${page}.html#${RouteUrls.Settings}`);
      await unlock();
      const entries = window.history.length;
      fireEvent.click(screen.getByTestId(SettingsSelectors.LockListItem));
      await expectAsked(app);
      expect(browser.session.all().encryptionKey).toBeUndefined();
      await closeApp();
      const again = await openApp();
      await expectAsked(again);
      await unlock();
      expect(again.router.state.location.pathname).toBe(RouteUrls.Settings);
      expect(passwordField()).toBeNull();
      expect(window.history.length).toBe(entries);
    });

    it('asks no more once the wallet is open, by Back and Forward and with more entries', async () => {
      const app = await lockedApp(`/${page}.html#${RouteUrls.Settings}`);
      const { router } = app;
      // Two entries on purpose, on top of the one of the settings.
      await act(() => router.navigate(RouteUrls.Unlock));
      await act(() => router.navigate(RouteUrls.Unlock));
      await expectAsked(app);
      await unlock();
      expect(router.state.location.pathname).toBe(RouteUrls.Home);
      for (const [step, path] of [
        [-1, RouteUrls.Home],
        [-1, RouteUrls.Settings],
        [1, RouteUrls.Home],
        [1, RouteUrls.Home],
      ] as const) {
        const { key } = router.state.location;
        act(() => window.history.go(step));
        await waitFor(() => {
          expect(router.state.location.key).not.toBe(key);
          expect(router.state.location.pathname).toBe(path);
        });
        await ended();
        expect(passwordField()).toBeNull();
      }
    });

    it('leads on also when Back is pressed again before the page is drawn', async () => {
      const app = await lockedApp(`/${page}.html#${RouteUrls.Settings}`);
      const { router } = app;
      await act(() => router.navigate(RouteUrls.Unlock));
      await act(() => router.navigate(RouteUrls.Unlock));
      await expectAsked(app);
      await unlock();
      const { key } = router.state.location;
      const again = Promise.withResolvers<void>();
      let isPressed = false;
      router.subscribe(({ location }) => {
        if (isPressed || location.key === key || location.pathname !== RouteUrls.Home) return;
        isPressed = true;
        // React draws nothing of a step before it ends, as on a slow computer.
        again.resolve(
          act(async () => {
            window.history.back();
            await vi.waitFor(() => expect(router.state.location.pathname).not.toBe(RouteUrls.Home));
          })
        );
      });
      const replaced = vi.spyOn(window.history, 'replaceState');
      act(() => window.history.back());
      await again.promise;
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(RouteUrls.Settings);
        expect(opened.drawn).toBe(RouteUrls.Settings);
      });
      await quiet();
      expect(passwordField()).toBeNull();
      // Each of the two led on once, and nothing else came of it.
      expect(replaced.mock.calls.map(([, , url]) => url)).toEqual([
        `#${RouteUrls.Home}`,
        `#${RouteUrls.Settings}`,
      ]);
      expect(reloaded.from).toEqual([]);
      expect(screen.queryByTestId('kept-toast')).toBeNull();
    });
  });
});
