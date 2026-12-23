import type { BrowserContext, Page } from '@playwright/test';
// HACK -- Cat21: the account's testnet addresses, derived here.
import { HDKey } from '@scure/bip32';
import { TEST_NETWORK, p2tr, p2wpkh } from '@scure/btc-signer';
// HACK -- Cat21: the testnet's bitcoin API runs on this machine.
import { startLoopbackBitcoinApi } from '@tests/fixtures/loopback-bitcoin-api';
import { requestReady } from '@tests/fixtures/request-ready';
import { expectInView } from '@tests/fixtures/window-sizes';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { makeLedgerTestAccountWalletState } from '@tests/page-object-models/onboarding.page';

import { type SupportedBlockchains, defaultNetworksKeyedById } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';

/* HACK -- Cat21: `stx_getAddresses` is no method of this wallet; see the last block. Upstream:
const getAddressesMethods = ['getAddresses', 'stx_getAddresses'] as const;
*/
const getAddressesMethods = ['getAddresses'] as const;
type GetAddressesMethods = (typeof getAddressesMethods)[number] | 'stx_getAddresses';

function softwareBeforeEach() {
  return () =>
    test.beforeEach(
      async ({ extensionId, onboardingPage }) =>
        await onboardingPage.signInWithTestAccount(extensionId)
    );
}

function ledgerBeforeEach(state: object) {
  return () =>
    test.beforeEach(
      async ({ extensionId, onboardingPage }) =>
        await onboardingPage.signInWithLedgerAccount(extensionId, state)
    );
}

function getExpectedResponseForKeys(keys: SupportedBlockchains[]) {
  const bitcoinKeys = [
    {
      symbol: 'BTC',
      type: 'p2wpkh',
      address: 'bc1q530dz4h80kwlzywlhx2qn0k6vdtftd93c499yq',
      publicKey: '030347be500a8b2707a00e7576c0c527a247cddc6e8363ee51147b8e43b590baa9',
      derivationPath: "m/84'/0'/0'/0/0",
      /* HACK -- Cat21: no account descriptor in a getAddresses answer (B-40).
      descriptor:
        'wpkh(xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8)',
      */
      descriptor: '',
    },
    {
      symbol: 'BTC',
      type: 'p2tr',
      address: 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg',
      publicKey: '0347b913aed4ee088b6fea3e9537836a1c8f1b72111cf010af5589d93f3a433f02',
      tweakedPublicKey: '47b913aed4ee088b6fea3e9537836a1c8f1b72111cf010af5589d93f3a433f02',
      derivationPath: "m/86'/0'/0'/0/0",
      /* HACK -- Cat21: no account descriptor in a getAddresses answer (B-40).
      descriptor:
        'tr(xpub6C4MQD2bVDTfdnVe5AYKB6gE7BE4yQeKBRgukQ4Hi3phDB5fCYKEAdViQ2n7kZQ1t728QV4wKGgiR5qGigjNNrm5DCGWYUZDRVNWYb8ZWGK)',
      */
      descriptor: '',
    },
  ];
  /* HACK -- Cat21: a site gets no Stacks address or key. Upstream:
  const stacksKeys = [
    {
      symbol: 'STX',
      publicKey: '0329b076bc20f7b1592b2a1a5cb91dfefe8c966e50e256458e23dd2c5d63f8f1af',
      address: 'SPS8CKF63P16J28AYF7PXW9E5AACH0NZNTEFWSFE',
    },
  ];
  */
  return {
    id: test.expect.any(String),
    jsonrpc: '2.0',
    result: {
      // Upstream: ...(keys.includes('stacks') ? stacksKeys : []),
      addresses: keys.includes('bitcoin') ? bitcoinKeys : [],
    },
  };
}

// HACK -- Cat21: the account's extended public keys (public test account), at
// m/84'/0'/0' and m/86'/0'/0'.
const nativeSegwitXpub =
  'xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8';
const taprootXpub =
  'xpub6C4MQD2bVDTfdnVe5AYKB6gE7BE4yQeKBRgukQ4Hi3phDB5fCYKEAdViQ2n7kZQ1t728QV4wKGgiR5qGigjNNrm5DCGWYUZDRVNWYb8ZWGK';

/* HACK -- Cat21: the testnet addresses the wallet reads the history of while
   none is used: the first 20 of the receive and of the change chain (BIP44
   address gap limit), for each payment type. */
function unusedTestnetAddresses() {
  const nativeSegwit = HDKey.fromExtendedKey(nativeSegwitXpub);
  const taproot = HDKey.fromExtendedKey(taprootXpub);
  function publicKeyAt(key: HDKey, chain: number, index: number) {
    const { publicKey } = key.deriveChild(chain).deriveChild(index);
    if (!publicKey) throw new Error('No public key');
    return publicKey;
  }
  return [0, 1].flatMap(chain =>
    Array.from({ length: 20 }, (_, index) => [
      p2wpkh(publicKeyAt(nativeSegwit, chain, index), TEST_NETWORK).address,
      p2tr(publicKeyAt(taproot, chain, index).slice(1), undefined, TEST_NETWORK).address,
    ]).flat()
  );
}

async function interceptRequestPopup(context: BrowserContext) {
  return context.waitForEvent('page');
}

async function initiateGetAddresses(page: Page, eventName: GetAddressesMethods, params?: any) {
  return page.evaluate(
    ({ eventName, params }) => (window as any).LeatherProvider?.request(eventName, params),
    { eventName, params }
  );
}

async function clickConnectLeatherButton(popup: Page) {
  const button = popup.getByTestId('get-addresses-approve-button');
  /* HACK -- Cat21: the window shows it once the wallet is loaded. Upstream:
  await test.expect(button).toBeVisible();
  */
  await test.expect(button).toBeVisible(requestReady);
  await button.click();
}

// HACK -- Cat21: the sign-in and one window of a request.
test.setTimeout(60_000);

getAddressesMethods.forEach(method => {
  test.describe(`Rpc: ${method}`, () => {
    test.beforeEach(
      async ({ extensionId, globalPage }) => await globalPage.setupAndUseApiCalls(extensionId)
    );

    const specs = {
      softwareWallet: {
        beforeEach: softwareBeforeEach(),
        expectedResult: getExpectedResponseForKeys(['bitcoin', 'stacks']),
      },
      ledgerWithBitcoinAndStacksKey: {
        beforeEach: ledgerBeforeEach(makeLedgerTestAccountWalletState(['bitcoin', 'stacks'])),
        expectedResult: getExpectedResponseForKeys(['bitcoin', 'stacks']),
      },
      ledgerWithStacksKeysOnly: {
        beforeEach: ledgerBeforeEach(makeLedgerTestAccountWalletState(['stacks'])),
        // HACK -- Cat21: no bitcoin address, so an error. Upstream:
        // expectedResult: getExpectedResponseForKeys(['stacks']),
        expectedResult: null,
      },
      ledgerWithBitcoinKeysOnly: {
        beforeEach: ledgerBeforeEach(makeLedgerTestAccountWalletState(['bitcoin'])),
        expectedResult: getExpectedResponseForKeys(['bitcoin']),
      },
    } as const;

    Object.entries(specs).forEach(([walletPreset, { beforeEach, expectedResult }]) => {
      test.describe(`${walletPreset} `, () => {
        beforeEach();

        /* HACK -- Cat21: an account without a bitcoin address is not connected. */
        if (expectedResult === null) {
          test('the window says that there is no bitcoin address, and so does the answer', async ({
            page,
            context,
          }) => {
            await page.goto('localhost:3000');
            const answer = page.evaluate(
              `window.LeatherProvider.request('${method}').catch(error => error)`
            );
            const popup = await interceptRequestPopup(context);
            const reason = popup.getByTestId('not-connectable');
            await test.expect(reason).toHaveText('This account has no bitcoin address.');
            await test.expect(popup.getByTestId('get-addresses-approve-button')).toBeDisabled();
            // The bar with the buttons fades in.
            await test
              .expect(reason.locator('xpath=ancestor::footer/div'))
              .toHaveCSS('opacity', '1');
            await expectInView(reason);
            if (process.env.CAT21_UX_CAPTURE_DIR) {
              await popup.setViewportSize({ width: 390, height: 844 });
              await popup.screenshot({
                path: `${process.env.CAT21_UX_CAPTURE_DIR}/connect-no-bitcoin-address.png`,
              });
            }
            await popup.getByRole('button', { name: 'Deny' }).click();
            test.expect(await answer).toEqual({
              id: test.expect.any(String),
              jsonrpc: '2.0',
              error: { code: -32000, message: 'This account has no bitcoin address.' },
            });
          });
        } else
          test('the promise resolves with addresses successfully', async ({ page, context }) => {
            await page.goto('localhost:3000');
            const getAddressesPromise = initiateGetAddresses(page, method);

            const popup = await interceptRequestPopup(context);
            await clickConnectLeatherButton(popup);

            const result = await getAddressesPromise;
            if (!result) throw new Error('Expected result');

            test.expect(result).toEqual(expectedResult);
          });

        test('the promise rejects when user closes popup window', async ({ page, context }) => {
          await page.goto('localhost:3000');
          const getAddressesPromise = initiateGetAddresses(page, method);
          const popup = await interceptRequestPopup(context);
          /* HACK -- Cat21: the rejection can arrive before the closing is done, so
             it is expected from before that on. Upstream:
          await popup.close();
          await test.expect(getAddressesPromise).rejects.toThrow();
          */
          const rejection = test.expect(getAddressesPromise).rejects.toThrow();
          await popup.close();
          await rejection;
        });

        if (walletPreset === 'softwareWallet') {
          test('it redirects back to get addresses flow when wallet is locked', async ({
            homePage,
            page,
            context,
          }) => {
            await homePage.lock();
            await page.goto('localhost:3000');
            const getAddressesPromise = initiateGetAddresses(page, method);
            const popup = await interceptRequestPopup(context);
            await popup.getByRole('textbox').fill(TEST_PASSWORD);
            await popup.getByRole('button', { name: 'Continue' }).click();
            await test
              .expect(popup.getByTestId('get-addresses-approve-button'))
              .toBeVisible({ timeout: 15_000 });
            await clickConnectLeatherButton(popup);
            await test
              .expect(getAddressesPromise)
              .resolves.toMatchObject(specs.softwareWallet.expectedResult);
          });

          test('it returns testnet addresses with the network param set', async ({
            page,
            context,
          }) => {
            // HACK -- Cat21: the popup asks the testnet's API, which a server on this
            // machine answers, for the history of the account's addresses. The test is
            // about the addresses, so every one of them is unused. The total shows once all are read,
            // which takes the second window of the request limiter: approving
            // earlier closes the popup on open requests.
            test.slow();
            const testnet = await startLoopbackBitcoinApi();
            const { bitcoinUrl } = defaultNetworksKeyedById.testnet.chain.bitcoin;
            await context.route(`${bitcoinUrl}/**`, async (route, request) => {
              const url = request.url().replace(bitcoinUrl, testnet.url);
              await route.fulfill({ response: await route.fetch({ url }) });
            });
            await page.goto('localhost:3000');
            const getAddressesPromise = initiateGetAddresses(page, method, {
              network: 'testnet',
            });
            const popup = await interceptRequestPopup(context);
            await test
              .expect(popup.getByTestId('account-total-balance'))
              .toBeVisible({ timeout: 30_000 });
            await clickConnectLeatherButton(popup);

            const result = await getAddressesPromise;
            // HACK -- Cat21: coin type 0 on every network (coinTypeMap in
            // packages/bitcoin/src/utils/bitcoin.utils.ts), so this is the key
            // of the account's mainnet address with the testnet prefix. Upstream,
            // the same account at m/84'/1'/0'/0/0:
            // .toEqual('tb1q4qgnjewwun2llgken94zqjrx5kpqqycaz5522d');
            test.expect(result.result.addresses[0]).toMatchObject({
              address: 'tb1q530dz4h80kwlzywlhx2qn0k6vdtftd93jn7kln',
              publicKey: '030347be500a8b2707a00e7576c0c527a247cddc6e8363ee51147b8e43b590baa9',
              derivationPath: "m/84'/0'/0'/0/0",
            });
            // HACK -- Cat21: the taproot entry by the same rule, the witness program
            // of the mainnet address with the testnet prefix.
            test.expect(result.result.addresses[1]).toMatchObject({
              address: 'tb1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqv7wqm8',
              publicKey: '0347b913aed4ee088b6fea3e9537836a1c8f1b72111cf010af5589d93f3a433f02',
              derivationPath: "m/86'/0'/0'/0/0",
            });
            // HACK -- Cat21: the history of this account's addresses, no other's.
            await testnet.stop();
            test
              .expect(testnet.askedAddresses.toSorted())
              .toEqual(unusedTestnetAddresses().toSorted());
          });

          test('it returns the second accounts data after changing account', async ({
            page,
            context,
          }) => {
            await page.goto('localhost:3000');
            const getAddressesPromise = initiateGetAddresses(page, method);
            const popup = await interceptRequestPopup(context);
            const switchAccountButton = popup.getByTestId('switch-account-item-0');
            await test.expect(switchAccountButton).toBeVisible({ timeout: 10_000 });
            await switchAccountButton.click();
            const secondAccountInListButton = popup.getByTestId('switch-account-item-1');
            await test.expect(secondAccountInListButton).toBeVisible({ timeout: 10_000 });
            await secondAccountInListButton.click();
            await test.expect(popup.getByText('Account 2').first()).toBeVisible();
            await clickConnectLeatherButton(popup);
            const result = await getAddressesPromise;
            test
              .expect(result.result.addresses[0].address)
              .toEqual('bc1qr9wmz342txkcmxxq5ysmfqrd5rvmxtu6nldjgp');
          });
        }
      });
    });
  });
});

// HACK -- Cat21: `stx_getAddresses` is answered like every method the wallet
// does not know, whatever keys the wallet has, and opens no window.
test.describe('Rpc: stx_getAddresses', () => {
  test.beforeEach(
    async ({ extensionId, globalPage }) => await globalPage.setupAndUseApiCalls(extensionId)
  );

  async function expectNoSuchMethod(page: Page, context: BrowserContext, params?: object) {
    await page.goto('localhost:3000');
    const opened: Page[] = [];
    context.on('page', window => opened.push(window));
    const answer = await page.evaluate(
      `window.LeatherProvider.request('stx_getAddresses', ${JSON.stringify(params)}).catch(error => error)`
    );
    test.expect(answer).toEqual({
      id: test.expect.any(String),
      jsonrpc: '2.0',
      error: {
        code: -32601,
        message: test.expect.stringContaining('"stx_getAddresses" is not supported.'),
      },
    });
    test.expect(opened).toEqual([]);
  }

  const wallets = {
    softwareWallet: softwareBeforeEach(),
    ledgerWithBitcoinAndStacksKey: ledgerBeforeEach(
      makeLedgerTestAccountWalletState(['bitcoin', 'stacks'])
    ),
    ledgerWithStacksKeysOnly: ledgerBeforeEach(makeLedgerTestAccountWalletState(['stacks'])),
    ledgerWithBitcoinKeysOnly: ledgerBeforeEach(makeLedgerTestAccountWalletState(['bitcoin'])),
  } as const;

  Object.entries(wallets).forEach(([walletPreset, beforeEach]) => {
    test.describe(`${walletPreset} `, () => {
      beforeEach();

      test('the promise rejects: no such method', async ({ page, context }) => {
        await expectNoSuchMethod(page, context);
      });

      if (walletPreset === 'softwareWallet') {
        test('it rejects the same way when the wallet is locked', async ({
          homePage,
          page,
          context,
        }) => {
          await homePage.lock();
          await expectNoSuchMethod(page, context);
        });

        test('it rejects the same way with the network param set', async ({ page, context }) => {
          await expectNoSuchMethod(page, context, { network: 'testnet' });
        });
      }
    });
  });
});
