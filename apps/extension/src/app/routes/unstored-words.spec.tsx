// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: a page shows an address, or asks for one, only of a wallet that this window stored
 *         or read at its start
 */
import '@tests/unit/jsdom-bytes';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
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
  copied,
  crashedPages,
  drawn,
  ended,
  expectHomePage,
  lockedApp,
  makeWords,
  messages,
  noteWhatIsLeft,
  openApp,
  opened,
  paste,
  quiet,
  restoreOther,
  storeWords,
  words,
} from '@tests/unit/app-window';
import { describe, expect, it } from 'vitest';

import { InternalMethods } from '@shared/message-types';
import { RouteUrls } from '@shared/route-urls';

function stateFor(path: string) {
  return path === RouteUrls.IncreaseBtcFee ? { state: { btcTx } } : undefined;
}
async function visitAll({ router }: OpenApp) {
  for (const path of addressesOf(router)) {
    await act(() => router.navigate(path, stateFor(path)));
    await ended();
    if (!path.startsWith(`/${RouteUrls.Receive}`)) continue;
    // Opened from the home page, which then stays behind it.
    await act(() => router.navigate(path, { state: { backgroundLocation: { pathname: '/' } } }));
    await ended();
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
    expect(screen.getByTestId(SharedComponentsSelectors.AddressDisplayer).textContent).toBe(
      address
    );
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
