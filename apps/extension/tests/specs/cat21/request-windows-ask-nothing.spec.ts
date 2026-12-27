import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as btc from '@scure/btc-signer';
import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '@tests/fixtures/close-once-answered';
import { requestReady } from '@tests/fixtures/request-ready';
import { takeUxPicture } from '@tests/fixtures/ux-picture';
import {
  RECIPIENT,
  coinAt,
  mockOrdOutputs,
  mockPlainSendAccount,
  openSendRequest,
} from '@tests/mocks/mock-plain-send-account';
import { mockEsploraAddressCoins } from '@tests/mocks/mock-utxos';
import {
  type OnboardingPage,
  TEST_ACCOUNT_SECRET_KEY,
} from '@tests/page-object-models/onboarding.page';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { esploraTransaction } from '@tests/unit/esplora-tx-fetch';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { monitorSocketLogKey } from '@shared/monitor-socket-log';

import { addNetwork } from '../../fixtures/add-network';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';
import { startLoopbackBitcoinApi } from '../../fixtures/loopback-bitcoin-api';

/**
 * Who learns the addresses of the account before a person approves a request of a
 * site. The windows of getAddresses, signMessage and signPsbt name no address to any
 * server, on no network, also with the account list open. The one of sendTransfer needs
 * the coins, and names addresses of its own account only. The address monitor hears of
 * none of them.
 */

const seed = HDKey.fromMasterSeed(mnemonicToSeedSync(TEST_ACCOUNT_SECRET_KEY));
// The servers of a regtest are on this machine: which network a site names decides whom the
// window asks. `sendTransfer` knows that chain only by the id `sbtcDevenv`.
const regtestChain = { ...btc.TEST_NETWORK, bech32: 'bcrt' };
const networks = { mainnet: btc.NETWORK, regtest: regtestChain, sbtcDevenv: regtestChain };
type NetworkId = keyof typeof networks;
const networkIds: NetworkId[] = ['mainnet', 'regtest'];
const sendNetworkIds: NetworkId[] = ['mainnet', 'sbtcDevenv'];

/** The script of an address, which is the same for one key on every network. */
function scriptOf(address: string) {
  const network = address.startsWith('bc1') ? btc.NETWORK : regtestChain;
  return bytesToHex(btc.OutScript.encode(btc.Address(network).decode(address)));
}

/** The scripts of an account the wallet can ask for: segwit and taproot, both chains. */
function scriptsOfAccount(accountIndex: number) {
  return [84, 86].flatMap(purpose =>
    [0, 1].flatMap(chain =>
      Array.from({ length: 60 }, (_, index) => {
        const path = `m/${purpose}'/0'/${accountIndex}'/${chain}/${index}`;
        const { publicKey } = seed.derive(path);
        if (!publicKey) throw new Error(`No key at ${path}`);
        const { script } = purpose === 84 ? btc.p2wpkh(publicKey) : btc.p2tr(publicKey.slice(1));
        return bytesToHex(script);
      })
    )
  );
}

function addressOf(script: string, network: NetworkId) {
  return btc.Address(networks[network]).encode(btc.OutScript.decode(hexToBytes(script)));
}

const [paymentScript] = scriptsOfAccount(0);
const coin = coinAt(addressOf(paymentScript, 'mainnet'), 'a1', 100_000);
const siteUrl = 'http://localhost:3000';

/** The account has the coin on `network`, whose servers name it by the address of that network. */
async function mockAccountOn(context: BrowserContext, network: NetworkId) {
  await mockPlainSendAccount(context, [coin]);
  if (network === 'mainnet') return;
  const { bitcoinUrl } = defaultNetworksKeyedById[network].chain.bitcoin;
  const address = addressOf(paymentScript, network);
  await mockEsploraAddressCoins(context, [{ ...coin, address }]);
  await mockOrdOutputs(context, [{ ...coin, address }]);
  const output = {
    scriptpubkey: paymentScript,
    scriptpubkey_address: address,
    value: coin.value,
  };
  await context.route(`${bitcoinUrl}/tx/${coin.txid}`, route =>
    route.fulfill({ json: esploraTransaction(coin.txid, [output]) })
  );
}

/** A PSBT that spends the coin of the account. */
function ownPsbt() {
  const tx = new btc.Transaction();
  tx.addInput({
    txid: hexToBytes(coin.txid),
    index: coin.vout,
    witnessUtxo: { script: hexToBytes(paymentScript), amount: BigInt(coin.value) },
  });
  tx.addOutputAddress(RECIPIENT, 70_000n);
  tx.addOutputAddress(coin.address, 29_500n);
  return bytesToHex(tx.toPSBT());
}

/** What names an account in a request: an address of it, or its key, which leads to all of them. */
const accountPart = '\\b(?:bc1|tb1|bcrt1)[a-z0-9]{39,59}\\b|[xt]pub[A-Za-z0-9]{50,}';

/** Those in what the extension asks for from now on: its pages and its service worker. */
function listenForAddresses(context: BrowserContext) {
  const asked: string[] = [];
  context.on('request', request => {
    const url = request.url();
    if (url.startsWith('chrome-extension://')) return;
    const text = `${url} ${request.postData() ?? ''}`;
    asked.push(...(text.match(new RegExp(accountPart, 'gu')) ?? []));
  });
  return asked;
}

/** The same from the window itself, which also knows what it asked before a listener was there. */
function askedByWindow(popup: Page) {
  return popup.evaluate(
    part =>
      performance
        .getEntriesByType('resource')
        .flatMap(({ name }) => name.match(new RegExp(part, 'gu')) ?? []),
    accountPart
  );
}

/**
 * The wallet is signed in and none of its pages is open. What they read is not stored any
 * more, so a window that needs a balance or a coin has to ask for it.
 */
async function closeWallet(context: BrowserContext, page: Page) {
  const site = await context.newPage();
  await closeOnceAnswered(page);
  const [worker] = context.serviceWorkers();
  await worker.evaluate(() => chrome.storage.local.remove('REACT_QUERY_OFFLINE_CACHE'));
  await site.goto(siteUrl, { waitUntil: 'networkidle' });
  return site;
}

interface Wallet {
  extensionId: string;
  onboardingPage: OnboardingPage;
  page: Page;
}
async function openWallet({ extensionId, onboardingPage, page }: Wallet) {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithPublicTestWallet(extensionId);
}

async function openRequest(context: BrowserContext, site: Page, method: string, params: object) {
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('${method}', ${JSON.stringify(params)}).catch(error => error)`
  );
  return { popup: await popupOpens, answer };
}

/** Reads the request to its end and ticks what it asks to tick, until `approve` can be pressed. */
async function readUntilReady(popup: Page, approve: ReturnType<Page['getByRole']>) {
  await expect
    .poll(async () => {
      await popup.evaluate(() => {
        for (const element of [document.scrollingElement, ...document.querySelectorAll('*')])
          element?.scrollTo({ top: element.scrollHeight });
      });
      for (const box of await popup.getByTestId('cat21-asset-consent-checkbox').all())
        if (!(await box.isChecked())) await box.check();
      return approve.isEnabled();
    }, requestReady)
    .toBe(true);
}

function accountRow(popup: Page, index: number) {
  return popup.getByTestId(SettingsSelectors.SwitchAccountItemIndex.replace('[index]', `${index}`));
}

async function takePictures(popup: Page, name: string) {
  const before = popup.viewportSize();
  for (const width of [360, 390]) {
    await popup.setViewportSize({ width, height: 844 });
    await takeUxPicture(popup, `${name}-${width}`);
  }
  if (before) await popup.setViewportSize(before);
}

function expectNetworkNamed(popup: Page, network: NetworkId) {
  return expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtNetwork)).toHaveText(
    network === 'mainnet' ? [] : [`Network: ${defaultNetworksKeyedById[network].name}`]
  );
}

const requests = [
  {
    method: 'getAddresses',
    params: {},
    button: 'Confirm',
    shows: 'This app would like to',
    openList: (popup: Page) => accountRow(popup, 0).click(),
  },
  {
    method: 'signMessage',
    params: { message: 'I control this address.' },
    button: 'Sign',
    shows: 'I control this address.',
    openList: (popup: Page) =>
      popup.getByTestId(SettingsSelectors.CurrentAccountDisplayName).click(),
  },
  {
    method: 'signPsbt',
    params: { hex: ownPsbt() },
    button: 'Confirm',
    shows: '0.000705 BTC',
    openList: (popup: Page) =>
      popup.getByTestId(SettingsSelectors.CurrentAccountDisplayName).click(),
  },
];

test.describe('before a request is approved', () => {
  test.slow();

  for (const { method, params, button, shows, openList } of requests)
    for (const network of networkIds)
      test(`${method} on ${network} names no address to a server, also with the account list open`, async ({
        context,
        extensionId,
        onboardingPage,
        page,
      }) => {
        await mockAccountOn(context, network);
        await openWallet({ extensionId, onboardingPage, page });
        await connectSite(context, siteUrl);
        const site = await closeWallet(context, page);
        const asked = listenForAddresses(context);
        const { popup, answer } = await openRequest(context, site, method, { ...params, network });

        await expect(popup.getByText(shows).first()).toBeVisible(requestReady);
        await readUntilReady(popup, popup.getByRole('button', { name: button, exact: true }));
        await waitForOpenRequests(popup, []);
        await takePictures(popup, `${method}-${network}`);
        expect({ asked, byWindow: await askedByWindow(popup) }).toEqual({
          asked: [],
          byWindow: [],
        });
        await expectNetworkNamed(popup, network);

        await openList(popup);
        await expect(accountRow(popup, 2)).toBeVisible();
        await waitForOpenRequests(popup, []);
        await takePictures(popup, `${method}-${network}-list`);
        expect({ asked, byWindow: await askedByWindow(popup) }).toEqual({
          asked: [],
          byWindow: [],
        });

        await closeOnceAnswered(popup);
        expect(await answer).toHaveProperty('error');
      });

  for (const network of sendNetworkIds)
    test(`sendTransfer on ${network} names addresses of its own account only`, async ({
      context,
      extensionId,
      onboardingPage,
      page,
    }) => {
      const address = addressOf(paymentScript, network);
      await mockAccountOn(context, network);
      await openWallet({ extensionId, onboardingPage, page });
      const site = await closeWallet(context, page);
      const asked = listenForAddresses(context);
      const recipient = addressOf(scriptOf(RECIPIENT), network);
      const request = await openSendRequest(context, site, 20_000, { recipient, network });
      const { popup, approve } = request;

      await expect(approve).toBeVisible(requestReady);
      await request.seeToEnd();
      await expect(approve).toBeEnabled(requestReady);
      await waitForOpenRequests(popup, []);
      await takePictures(popup, `sendTransfer-${network}`);
      // The account is named here and is no way to the list.
      await popup.getByText('Account 1', { exact: true }).click();
      await expect(accountRow(popup, 1)).toHaveCount(0);
      const own = new Set(scriptsOfAccount(0));
      const all = [...asked, ...(await askedByWindow(popup))];
      expect(all).toContain(address);
      // Each in the form of this network, so another one is named here and not decoded.
      const { bech32 } = networks[network];
      expect(all.filter(found => !found.startsWith(`${bech32}1`))).toEqual([]);
      expect(all.filter(found => !own.has(scriptOf(found)))).toEqual([]);
      await expectNetworkNamed(popup, network);
      await request.close();
    });

  test('sendTransfer of a site that is not connected names no address, and opens no window', async ({
    context,
    extensionId,
    onboardingPage,
    page,
  }) => {
    await mockPlainSendAccount(context, [coin]);
    await openWallet({ extensionId, onboardingPage, page });
    const site = await closeWallet(context, page);
    const asked = listenForAddresses(context);
    const pages = context.pages().length;
    const params = { recipients: [{ address: RECIPIENT, amount: '20000' }], network: 'mainnet' };
    const answer = await site.evaluate(
      `window.LeatherProvider.request('sendTransfer', ${JSON.stringify(params)}).catch(error => error)`
    );
    expect(answer).toMatchObject({ error: { code: 16 } });
    expect({ asked, pages: context.pages().length }).toEqual({ asked: [], pages });
  });

  test('the address monitor keeps following the network of the wallet', async ({
    context,
    extensionId,
    globalPage,
    onboardingPage,
    page,
  }) => {
    // Both networks have their API on this machine: the monitor's sockets go where it says.
    const [mainnet, regtest] = [await startLoopbackBitcoinApi(), await startLoopbackBitcoinApi()];
    try {
      followRequests(context);
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithPublicTestWallet(extensionId);
      await addNetwork(page, extensionId, {
        id: 'mainnet',
        name: 'Mainnet',
        chainId: 1,
        url: 'http://localhost:3999',
        bitcoinNetwork: 'mainnet',
        mode: 'mainnet',
        bitcoinUrl: `${mainnet.url}/api`,
      });
      await addNetwork(page, extensionId, {
        id: 'regtest',
        name: 'Regtest',
        chainId: 2147483648,
        url: 'http://localhost:3999',
        bitcoinNetwork: 'regtest',
        mode: 'regtest',
        bitcoinUrl: `${regtest.url}/api`,
      });
      await page.evaluate(async () => {
        const { 'persist:root': root } = await chrome.storage.local.get('persist:root');
        root.settings = { ...root.settings, isNotificationsEnabled: true };
        await chrome.storage.local.set({ 'persist:root': root });
      });
      await page.goto(`chrome-extension://${extensionId}/index.html`);

      const [worker] = context.serviceWorkers();
      async function followed(): Promise<{ address: string; bitcoinUrl: string }[]> {
        const { addressMonitorStore = [] } = await worker.evaluate(() =>
          chrome.storage.local.get('addressMonitorStore')
        );
        return addressMonitorStore;
      }
      async function socketsTo(api: { url: string }) {
        const urls = await worker.evaluate(
          key => Array.from(Reflect.get(globalThis, key), String),
          monitorSocketLogKey
        );
        return urls.filter(url => url.startsWith(api.url.replace('http', 'ws'))).length;
      }
      await expect.poll(() => socketsTo(mainnet)).toBeGreaterThan(0);
      const before = await followed();
      expect(new Set(before.map(({ bitcoinUrl }) => bitcoinUrl))).toEqual(
        new Set([`${mainnet.url}/api`])
      );

      const site = await closeWallet(context, page);
      const { popup, answer } = await openRequest(context, site, 'getAddresses', {
        network: 'regtest',
      });
      await readUntilReady(popup, popup.getByRole('button', { name: 'Confirm', exact: true }));
      expect(await followed()).toEqual(before);
      expect(await socketsTo(regtest)).toBe(0);
      await expectNetworkNamed(popup, 'regtest');
      await closeOnceAnswered(popup);
      expect(await answer).toHaveProperty('error');

      // No socket stays open here, so the monitor opens the next one to whom it follows.
      const opened = await socketsTo(mainnet);
      await expect.poll(() => socketsTo(mainnet), { timeout: 30_000 }).toBeGreaterThan(opened);
      expect(await socketsTo(regtest)).toBe(0);
      expect(await followed()).toEqual(before);
    } finally {
      await Promise.all([mainnet.stop(), regtest.stop()]);
    }
  });
});
