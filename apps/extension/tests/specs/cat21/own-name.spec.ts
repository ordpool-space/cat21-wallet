import { bytesToHex } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';

import { RouteUrls } from '@shared/route-urls';

import { closeOnceAnswered, followRequests } from '../../fixtures/close-once-answered';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';

/**
 * The pages below are read as the browser shows them: their text, their
 * title, and what a screen reader says for a picture or a button. None names
 * Leather. `src/__architecture__/own-name.spec.ts` reads the source.
 */

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';
const walletName = 'CAT-21 wallet';
// A published test vector of BIP39: no wallet anyone uses.
const publicTestMnemonic = `${'abandon '.repeat(23)}art`;

function readPage(page: Page) {
  return page.evaluate(() => [
    document.title,
    ...document.body.innerText.split('\n'),
    ...['alt', 'title', 'aria-label', 'placeholder', 'href'].flatMap(name =>
      [...document.querySelectorAll(`[${name}]`)].map(element => element.getAttribute(name) ?? '')
    ),
  ]);
}

async function expectNoLeather(page: Page, place: string) {
  await expect(page.locator('body'), place).toHaveText(/\w/u);
  await page.waitForLoadState('networkidle');
  const said = await readPage(page);
  expect({ place, said: said.filter(text => /leather/iu.test(text)) }).toEqual({ place, said: [] });
}

/**
 * The page with this title stands. The address alone does not say so: the
 * router changes it first and then renders the page as a React transition, and
 * until that is done the page before is in the document, name and all.
 */
async function expectPage(page: Page, title: string) {
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
}

async function openPage(page: Page, extensionId: string, route: string) {
  // A page of its own each time, not a step within the one before.
  await page.goto('about:blank');
  await page.goto(`chrome-extension://${extensionId}/index.html#${route}`);
  await expectNoLeather(page, route);
}

function psbtHex() {
  const script = btc.OutScript.encode({ type: 'wpkh', hash: new Uint8Array(20).fill(7) });
  const tx = new btc.Transaction();
  tx.addInput({ txid: 'ab'.repeat(32), index: 0, witnessUtxo: { script, amount: 50_000n } });
  tx.addOutput({ script, amount: 49_000n });
  return bytesToHex(tx.toPSBT());
}

async function openRequest(context: BrowserContext, method: string, params: object) {
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  await connectSite(context, siteUrl);
  const site = await context.newPage();
  await site.goto(siteUrl);
  await site.waitForFunction(`'Cat21Provider' in window`);
  const popupOpens = context.waitForEvent('page');
  const answer: Promise<unknown> = site.evaluate(
    `window.Cat21Provider.request('${method}', ${JSON.stringify(params)}).catch(error => error)`
  );
  return { site, popup: await popupOpens, answer };
}

const walletPages: string[] = [
  RouteUrls.Home,
  RouteUrls.Activity,
  RouteUrls.Collectibles,
  '/receive',
  RouteUrls.Settings,
  RouteUrls.SelectTheme,
  RouteUrls.ManageTokens,
  RouteUrls.Cat21AgentPolicy,
  RouteUrls.Cat21Mint,
  RouteUrls.Cat21Transfer,
  RouteUrls.Cat21CreateAsk,
  RouteUrls.Cat21Buy,
  RouteUrls.Cat21List,
  RouteUrls.SendCryptoAsset,
  '/send/btc',
  RouteUrls.SendBtcDisabled,
  RouteUrls.UnauthorizedRequest,
  // No page has this address.
  '/no-such-page',
];

test.describe('the name a person reads', () => {
  test.slow();

  test.beforeEach(async ({ context }) => {
    followRequests(context);
    await context.route(
      url => /\/address\/[^/]+\/(?:txs|utxo)/u.test(url.pathname),
      route => route.fulfill({ json: [] })
    );
    await context.route(
      url => /\/(?:tx|output)\/[0-9a-f]{64}/u.test(url.pathname),
      route => route.fulfill({ status: 404, body: 'not found' })
    );
  });

  test('is CAT-21 wallet before there is a wallet', async ({
    extensionId,
    globalPage,
    onboardingPage,
    page,
  }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    for (const route of [RouteUrls.Onboarding, RouteUrls.SignIn]) {
      await openPage(page, extensionId, route);
      await expect(page.getByText(walletName, { exact: true }).first(), route).toBeVisible();
    }
    await openPage(page, extensionId, RouteUrls.Onboarding);
    await onboardingPage.signInMnemonicKey(publicTestMnemonic);
    await page.getByTestId(OnboardingSelectors.SignInBtn).click();
    await page.waitForURL(`**${RouteUrls.SetPassword}`);
    await expectPage(page, 'Set a password');
    await expect(page.getByText(walletName, { exact: true })).toBeVisible();
    await expectNoLeather(page, RouteUrls.SetPassword);
  });

  test('is CAT-21 wallet on the main pages of an open wallet and at an address without one', async ({
    extensionId,
    globalPage,
    onboardingPage,
    page,
  }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    for (const route of walletPages) await openPage(page, extensionId, route);
  });

  test('is CAT-21 wallet on the pages of the password', async ({
    extensionId,
    globalPage,
    homePage,
    onboardingPage,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await openPage(page, extensionId, RouteUrls.ViewSecretKey);
    await expect(page.getByText(walletName, { exact: true }).filter({ visible: true })).toHaveCount(
      1
    );

    await openPage(page, extensionId, RouteUrls.Home);
    await homePage.lock();
    await page.getByTestId(SettingsSelectors.EnterPasswordInput).waitFor();
    await expect(page.getByText(walletName, { exact: true }).filter({ visible: true })).toHaveCount(
      1
    );
    await expectNoLeather(page, 'the locked wallet');
    await page.getByText('Forgot password?').click();
    await page.waitForURL(`**${RouteUrls.ForgotPassword}`);
    await expectPage(page, 'Forgot password?');
    await expect(page.getByText(walletName, { exact: true })).toBeVisible();
    await expectNoLeather(page, RouteUrls.ForgotPassword);
  });

  for (const [method, params] of Object.entries({
    getAddresses: {},
    signMessage: { message: 'hello' },
    signPsbt: { hex: psbtHex() },
    sendTransfer: {
      recipients: [{ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount: '800' }],
      network: 'mainnet',
    },
  })) {
    test(`is CAT-21 wallet in the window of a ${method} request`, async ({
      context,
      extensionId,
      globalPage,
      onboardingPage,
    }) => {
      await globalPage.setupAndUseApiCalls(extensionId);
      await onboardingPage.signInWithTestAccount(extensionId);
      const { popup, answer } = await openRequest(context, method, params);
      await expect(popup.getByText(walletName, { exact: true }).first()).toBeVisible();
      await expectNoLeather(popup, method);
      await closeOnceAnswered(popup);
      expect(await answer).toHaveProperty('error');
    });
  }

  test('is not Leather in what a site is told', async ({
    context,
    extensionId,
    globalPage,
    onboardingPage,
    page,
  }) => {
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    await context.route(siteUrl, route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
    );
    await page.goto(siteUrl);
    await page.waitForFunction(`'Cat21Provider' in window`);
    const document =
      'https://github.com/ordpool-space/cat21-wallet/blob/main/INTEGRATION-ORDPOOL-SDK.md';
    expect(await page.evaluate(`window.Cat21Provider.request('supportedMethods')`)).toMatchObject({
      result: {
        documentation: document,
        methods: [
          { name: 'open', docsUrl: [document] },
          {
            name: 'getAddresses',
            docsUrl: [document, 'https://btckit.org/docs/requests/getaddresses'],
          },
          { name: 'signMessage', docsUrl: document },
          { name: 'sendTransfer', docsUrl: document },
          { name: 'signPsbt', docsUrl: document },
        ],
      },
    });
  });
});
