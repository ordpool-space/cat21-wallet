import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { clickThatClosesPopup } from '@tests/click-that-closes-popup';
import { TEST_PASSWORD } from '@tests/mocks/constants';
import { mockNothingSpent } from '@tests/mocks/mock-nothing-spent';
import {
  mockPlainSendAccount,
  openSendRequest,
  paymentCoin,
} from '@tests/mocks/mock-plain-send-account';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { esploraTransaction, sentTransaction } from '@tests/unit/esplora-tx-fetch';

import { addNetwork } from '../../fixtures/add-network';
import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import { confirmSignature, readToEnd, tickEveryAsset } from '../../fixtures/confirm-signature';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';
import { startLoopbackBitcoinApi } from '../../fixtures/loopback-bitcoin-api';
import { requestReady } from '../../fixtures/request-ready';
import { readReceiveAddress } from '../cat21-chain/regtest-harness';

/**
 * What a site hears when the window of its signPsbt request closes, in the real
 * browser: the page keeps the answer in session storage, the window's own close
 * event reaches the service worker, and that gives the answer. The bitcoin API
 * is answered here, the service worker's look-up included.
 */

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';
const amount = 50_000;
/** The transaction whose output 0 is the coin of the wallet. */
let txid = '';

/** The site asks to sign and broadcast a transaction that spends one coin of the wallet. */
async function requestBroadcast(context: BrowserContext, script: Uint8Array, network = 'mainnet') {
  const tx = new btc.Transaction();
  tx.addInput({ txid, index: 0, witnessUtxo: { script, amount: BigInt(amount) } });
  tx.addOutput({ script, amount: BigInt(amount - 1_000) });

  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  await connectSite(context, siteUrl);
  const site = await context.newPage();
  await site.goto(siteUrl);
  // The content script adds the provider after the page has loaded.
  await site.waitForFunction(`'LeatherProvider' in window`);
  const popupOpens = context.waitForEvent('page');
  const params = { hex: bytesToHex(tx.toPSBT()), broadcast: true, network };
  const answer: Promise<unknown> = site.evaluate(
    `window.answer = window.LeatherProvider.request('signPsbt', ${JSON.stringify(params)}).catch(error => error)`
  );
  // A signature of a segwit input does not change the txid, which the wallet works out itself.
  const sentTxid = bytesToHex(sha256(sha256(tx.unsignedTx)).reverse());
  return { site, popup: await popupOpens, answer, sentTxid };
}

/** The page waits for the kept request without end, and holds its lock. */
function neverReadRequest(target: BrowserContext | Page) {
  return target.addInitScript(() => {
    if (location.pathname !== '/popup.html') return;
    const { session } = chrome.storage;
    const { get } = session;
    Object.assign(session, {
      get: (...names: unknown[]) =>
        String(names[0]).startsWith('open-request-')
          ? new Promise(() => undefined)
          : Reflect.apply(get, session, names),
    });
  });
}

test.describe('the closed window of a signPsbt request', () => {
  test.slow();

  let script: Uint8Array = new Uint8Array();
  let owner = '';

  test.beforeEach(async ({ context, extensionId, globalPage, onboardingPage, page }) => {
    followRequests(context);
    // No content index knows the coin, so the dialog says "Content unknown".
    await context.route(
      url => url.hostname.startsWith('ord.') && url.pathname.startsWith('/output/'),
      route => route.fulfill({ status: 404, body: 'not found' })
    );
    await globalPage.setupAndUseApiCalls(extensionId);
    await onboardingPage.signInWithTestAccount(extensionId);
    owner = await readReceiveAddress(page, extensionId, 'btc');
    script = btc.OutScript.encode(btc.Address().decode(owner));
    txid = sentTransaction('ab'.repeat(32), [{ scriptpubkey: bytesToHex(script), value: amount }]);
  });

  async function serveCoin(context: BrowserContext, address = owner) {
    await mockNothingSpent(context, asked => asked === txid);
    await context.route(
      url => url.pathname.endsWith(`/tx/${txid}`),
      route =>
        route.fulfill({
          json: esploraTransaction(txid, [
            { scriptpubkey: bytesToHex(script), scriptpubkey_address: address, value: amount },
          ]),
        })
    );
  }

  /** The network takes every transaction and answers its id; the result has what was sent to it. */
  async function servePost(context: BrowserContext) {
    const posted: string[] = [];
    await context.route(
      url => url.pathname.endsWith('/tx'),
      route => {
        const hex = route.request().postData() ?? '';
        posted.push(hex);
        return route.fulfill({ body: btc.Transaction.fromRaw(hexToBytes(hex)).id });
      }
    );
    return posted;
  }

  /** Nobody can say what the coin carries, and a part of it pays the fee, so there is a box. */
  async function readAndTick(popup: Page) {
    await tickEveryAsset(popup);
    await readToEnd(popup);
  }

  function confirmButton(popup: Page) {
    return popup.getByTestId('sign-psbt-confirm-button');
  }

  test('gives the refusal of the wallet when the dialog showed one', async ({ context }) => {
    await serveCoin(context, 'an address of another network');
    const { popup, answer } = await requestBroadcast(context, script);
    await popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal).waitFor();
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({
      error: { code: -32600, message: 'The wallet returned no signature for this request.' },
    });
  });

  test('gives the rejection of the person when the dialog could sign', async ({ context }) => {
    await serveCoin(context);
    const { popup, answer } = await requestBroadcast(context, script);
    await readAndTick(popup);
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({ error: { code: 4001 } });
  });

  /** What the site hears from here on: a code for each error, a txid for each result. */
  async function recordAnswers(site: Page) {
    await site.evaluate(() => {
      const heard: unknown[] = [];
      Reflect.set(window, 'heard', heard);
      window.addEventListener('message', ({ data }) => {
        if (data?.error || data?.result) heard.push(data.error?.code ?? data.result.txid);
      });
    });
    return () => site.evaluate(() => Reflect.get(window, 'heard'));
  }
  /** Presses Cancel, which closes the window, and waits until nothing is kept of the request. */
  async function cancelUnread(popup: Page, wallet: Page) {
    await expect(confirmButton(popup)).toBeDisabled();
    await waitForOpenRequests(popup, []);
    await clickThatClosesPopup(popup, popup.getByTestId('sign-psbt-deny-button'));
    await expect
      .poll(() => wallet.evaluate(async () => Object.keys(await chrome.storage.session.get(null))))
      .not.toContainEqual(expect.stringMatching(/^(?:open-request|request-note|undelivered)-/u));
  }

  test('gives one rejection for Cancel when the page never learns the state of its request', async ({
    context,
    extensionId,
    page,
  }) => {
    await serveCoin(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await neverReadRequest(context);
    const { site, popup, answer } = await requestBroadcast(context, script);
    const heard = await recordAnswers(site);
    await popup.getByTestId(SendCryptoAssetSelectors.PsbtAmounts).waitFor();
    await cancelUnread(popup, page);
    expect(await answer).toMatchObject({ error: { code: 4001 } });
    expect(await heard()).toEqual([4001]);
  });

  test('gives the txid of an earlier page for Cancel when the page never learns that', async ({
    context,
    extensionId,
    page,
  }) => {
    await serveCoin(context);
    const posted = await servePost(context);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    const { site, popup, answer, sentTxid } = await requestBroadcast(context, script);
    const heard = await recordAnswers(site);
    const requestUrl = popup.url();
    await readAndTick(popup);
    await loseMessages(popup);
    await confirmButton(popup).click();
    await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answer']);
    await waitForOpenRequests(popup, []);
    await neverReadRequest(popup);
    await popup.goto('about:blank');
    await popup.goto(requestUrl);
    await popup.getByTestId(SendCryptoAssetSelectors.PsbtAmounts).waitFor();
    expect(await heard()).toEqual([]);
    await cancelUnread(popup, page);
    expect(await answer).toMatchObject({ result: { txid: sentTxid } });
    expect(await heard()).toEqual([sentTxid]);
    expect(posted).toHaveLength(1);
  });

  test('is not signed on the way back after the wallet refused', async ({ context }) => {
    await serveCoin(context);
    const posted = await servePost(context);
    const { popup, answer } = await requestBroadcast(context, script);
    const requestUrl = popup.url();
    await readAndTick(popup);
    // The read after Confirm fails; every read after that one works.
    await context.route(
      url => url.pathname.endsWith(`/tx/${txid}`),
      route => route.fulfill({ status: 503 }),
      { times: 1 }
    );
    await confirmButton(popup).click();
    await popup.waitForURL(/request-error/u);
    const refusal = {
      error: { code: -32600, message: 'The wallet returned no signature for this request.' },
    };
    expect(await answer).toMatchObject(refusal);

    await popup.goBack();
    // The error page took the place of the request in the history.
    await expect(confirmButton(popup)).toHaveCount(0);

    // Its address opens the dialog again, in the same page and after a reload.
    async function expectAnswered() {
      await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
        'This request was already answered. Close this window and start again on the site.'
      );
      await expect(confirmButton(popup)).toBeDisabled();
      await confirmButton(popup).click({ force: true });
    }
    await popup.goto(requestUrl);
    await expectAnswered();
    // A reload drops the requests under way, and nothing reports their end.
    await waitForOpenRequests(popup, []);
    await popup.reload();
    await expectAnswered();
    await closeOnceAnswered(popup);
    expect(posted).toEqual([]);
  });

  test('is signed in no other window, and in none once it was closed', async ({ context }) => {
    await serveCoin(context);
    const posted = await servePost(context);
    const { popup, answer } = await requestBroadcast(context, script);
    await readAndTick(popup);
    const otherOpens = context.waitForEvent('page');
    await popup.evaluate(url => void chrome.windows.create({ url }), popup.url());
    const other = await otherOpens;

    async function expectEnded(sentence: string) {
      await expect(other.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(sentence);
      await expect(confirmButton(other)).toBeDisabled();
      await confirmButton(other).click({ force: true });
    }
    await expectEnded('This request is open in another window. Continue there.');
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({ error: { code: 4001 } });

    await waitForOpenRequests(other, []);
    await other.reload();
    await expectEnded('This request is no longer open. Start again on the site.');
    await closeOnceAnswered(other);
    expect(posted).toEqual([]);
  });

  /** The page ends its messages to the site before they leave, as one that is gone does. */
  function loseMessages(popup: Page) {
    return popup.evaluate(() => {
      chrome.tabs.sendMessage = () => new Promise(() => undefined);
    });
  }

  /** What the page of the request has stored of its answer; `answered` once it was delivered. */
  function storedAnswers(popup: Page) {
    return popup.evaluate(async () =>
      Object.entries(await chrome.storage.session.get(null)).flatMap(([name, stored]) =>
        name.startsWith('request-note-') ? [`${stored.stage}: ${stored.answer.kind}`] : []
      )
    );
  }

  test('gives the txid the page stored and could not send', async ({ context }) => {
    await serveCoin(context);
    const posted = await servePost(context);
    const { popup, answer, sentTxid } = await requestBroadcast(context, script);
    await readAndTick(popup);
    await loseMessages(popup);
    await confirmButton(popup).click();
    await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answer']);
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({ result: { txid: sentTxid } });
    expect(posted).toHaveLength(1);
  });

  test('gives the stored txid as the page is loaded again', async ({ context }) => {
    await serveCoin(context);
    const posted = await servePost(context);
    const { popup, answer, sentTxid } = await requestBroadcast(context, script);
    const requestUrl = popup.url();
    await readAndTick(popup);
    await loseMessages(popup);
    await confirmButton(popup).click();
    await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answer']);
    await waitForOpenRequests(popup, []);
    await popup.goto('about:blank');
    await popup.goto(requestUrl);
    expect(await answer).toMatchObject({ result: { txid: sentTxid } });
    await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answered']);
    await expect(confirmButton(popup)).toBeDisabled();
    await closeOnceAnswered(popup);
    expect(posted).toHaveLength(1);
  });

  test('gives the stored txid to no other page in the tab of the site', async ({ context }) => {
    await serveCoin(context);
    await servePost(context);
    const { site, popup, answer } = await requestBroadcast(context, script);
    // The document that asked is gone before its answer, and its script with it.
    const ended = answer.catch(() => 'gone');
    await readAndTick(popup);
    await loseMessages(popup);
    await confirmButton(popup).click();
    await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answer']);

    await context.route('http://localhost:4822/', route =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Other</title>' })
    );
    await site.goto('http://localhost:4822/');
    expect(await ended).toBe('gone');
    await site.waitForFunction(`'LeatherProvider' in window`);
    await site.evaluate(() => {
      const heard: unknown[] = [];
      Reflect.set(window, 'heard', heard);
      window.addEventListener('message', ({ data }) => heard.push(data));
    });
    const other = await context.newPage();
    await other.goto(popup.url().split('#')[0]);
    await closeOnceAnswered(popup);
    // The background has nothing left to give, and the page of the tab heard nothing.
    await expect
      .poll(() => other.evaluate(async () => Object.keys(await chrome.storage.session.get(null))))
      .not.toContainEqual(expect.stringMatching(/^(?:open-request|request-note)-/u));
    expect(await site.evaluate(() => Reflect.get(window, 'heard'))).toEqual([]);
  });

  test('gives the rejection as the wallet is removed, with the window still open', async ({
    context,
    extensionId,
    homePage,
    page,
  }) => {
    await serveCoin(context);
    const { popup, answer } = await requestBroadcast(context, script);
    await readAndTick(popup);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await homePage.signOut();
    expect(await answer).toMatchObject({ error: { code: 4001 } });
    await expect
      .poll(() => page.evaluate(async () => Object.keys(await chrome.storage.session.get(null))))
      .not.toContainEqual(expect.stringMatching(/^(?:open-request|request-note)-/u));
    await closeOnceAnswered(popup);
  });

  test.describe('of a page the person left', () => {
    test.use({ keepsLeftPages: true });

    const otherUrl = 'http://localhost:4822/';
    /** The tab shows another page, and the browser keeps the one of the site as it is. */
    async function leave(context: BrowserContext, site: Page) {
      await context.route(otherUrl, route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Other</title>' })
      );
      await site.evaluate(() => {
        window.addEventListener('pageshow', ({ persisted }) =>
          Reflect.set(window, 'isBack', persisted)
        );
      });
      await site.goto(otherUrl);
      await site.waitForFunction(`'LeatherProvider' in window`);
    }
    /** The same document is shown again, with its open request. */
    async function goBack(site: Page) {
      await site.evaluate(() => history.back());
      await expect.poll(() => site.evaluate(() => Reflect.get(window, 'isBack'))).toBe(true);
      expect(site.url()).toBe(siteUrl);
    }
    /** What the background keeps for a page that is not there. */
    function undelivered(page: Page) {
      return page.evaluate(async () =>
        Object.entries(await chrome.storage.session.get(null)).flatMap(([name, stored]) =>
          name.startsWith('undelivered-answer-') ? [stored.response] : []
        )
      );
    }

    /** The transaction was sent while the page of the site was left, and its answer waits. */
    async function sendWhileLeft(context: BrowserContext, wallet: Page, extensionId: string) {
      await serveCoin(context);
      const posted = await servePost(context);
      const { site, popup, answer, sentTxid } = await requestBroadcast(context, script);
      const sent = { result: { txid: sentTxid } };
      const left = answer.catch(() => 'left');
      await readAndTick(popup);
      await leave(context, site);
      expect(await left).toBe('left');
      await wallet.goto(`chrome-extension://${extensionId}/index.html`);
      await confirmButton(popup).click();
      await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answer']);
      await closeOnceAnswered(popup);
      await expect.poll(() => undelivered(wallet)).toMatchObject([sent]);
      return { site, posted, sent };
    }
    /** The wallet answers the page that is there, so it has seen it connect. */
    async function askForMethods(site: Page) {
      expect(
        await site.evaluate(`window.LeatherProvider.request('supportedMethods')`)
      ).toMatchObject({ result: { methods: expect.any(Array) } });
    }

    test('gives the txid once the person is back, and hears the page again', async ({
      context,
      extensionId,
    }) => {
      const wallet = await context.newPage();
      const { site, posted, sent } = await sendWhileLeft(context, wallet, extensionId);
      await goBack(site);
      expect(await site.evaluate('window.answer')).toMatchObject(sent);
      await expect.poll(() => undelivered(wallet)).toEqual([]);
      expect(posted).toHaveLength(1);
      await askForMethods(site);
    });

    test('gives the txid to no other page in the tab and no new document of the site, and then to its own', async ({
      context,
      extensionId,
    }) => {
      const wallet = await context.newPage();
      const { site, sent } = await sendWhileLeft(context, wallet, extensionId);
      const newUrl = `${siteUrl}new`;
      await context.route(newUrl, route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>New</title>' })
      );
      // Records from the first script on, before the content script connects.
      await site.addInitScript(() => {
        const heard: unknown[] = [];
        Reflect.set(window, 'heard', heard);
        window.addEventListener('message', ({ data }) => heard.push(data));
      });
      for (const url of [otherUrl, newUrl]) {
        await site.goto(url);
        await site.waitForFunction(`'LeatherProvider' in window`);
        await askForMethods(site);
        const heard = await site.evaluate(() => JSON.stringify(Reflect.get(window, 'heard')));
        expect(heard).toContain('"methods"');
        expect(heard).not.toContain(sent.result.txid);
        expect(await undelivered(wallet)).toMatchObject([sent]);
      }
      await site.evaluate(() => history.go(-2));
      await expect.poll(() => site.evaluate(() => Reflect.get(window, 'isBack'))).toBe(true);
      expect(await site.evaluate('window.answer')).toMatchObject(sent);
      await expect.poll(() => undelivered(wallet)).toEqual([]);
    });

    test('keeps the txid when the wallet is locked, and nothing when it is removed', async ({
      context,
      extensionId,
      homePage,
      page,
    }) => {
      const { sent } = await sendWhileLeft(context, page, extensionId);
      await homePage.lock();
      await page.getByTestId(SettingsSelectors.EnterPasswordInput).fill(TEST_PASSWORD);
      expect(await undelivered(page)).toMatchObject([sent]);
      await page.getByTestId(SettingsSelectors.UnlockWalletBtn).click();
      await homePage.signOut();
      await expect.poll(() => undelivered(page)).toEqual([]);
    });

    test('stores no signature when the window closes after the wallet was locked', async ({
      context,
      extensionId,
      homePage,
      page,
    }) => {
      await serveCoin(context);
      await context.route(
        url => url.pathname.endsWith('/tx'),
        route => route.fulfill({ status: 400, body: 'min relay fee not met' })
      );
      const { site, popup, answer } = await requestBroadcast(context, script);
      const left = answer.catch(() => 'left');
      await readAndTick(popup);
      await leave(context, site);
      expect(await left).toBe('left');
      await confirmButton(popup).click();
      await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answer']);
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await homePage.lock();
      await page.getByTestId(SettingsSelectors.EnterPasswordInput).waitFor();
      await closeOnceAnswered(popup);
      await expect
        .poll(() => page.evaluate(async () => Object.keys(await chrome.storage.session.get(null))))
        .not.toContainEqual(expect.stringMatching(/^(?:open-request|request-note)-/u));
      expect(await undelivered(page)).toEqual([]);
    });

    test('gives the refusal once the person is back, with the window still open', async ({
      context,
    }) => {
      await serveCoin(context);
      const { site, popup, answer } = await requestBroadcast(context, script);
      const left = answer.catch(() => 'left');
      await readAndTick(popup);
      await leave(context, site);
      expect(await left).toBe('left');
      await context.route(
        url => url.pathname.endsWith(`/tx/${txid}`),
        route => route.fulfill({ status: 503 })
      );
      await confirmButton(popup).click();
      await popup.waitForURL(/request-error/u);

      await goBack(site);
      expect(await site.evaluate('window.answer')).toMatchObject({ error: { code: -32600 } });
      await expect.poll(() => storedAnswers(popup)).toEqual(['answered: answered']);
      await closeOnceAnswered(popup);
    });
  });

  /** The service worker stops, as if it had not stored the window of the request yet. */
  async function stopBeforeWindowIsStored(context: BrowserContext, popup: Page) {
    await popup.evaluate(async () => {
      for (const [name, stored] of Object.entries(await chrome.storage.session.get(null))) {
        if (!name.startsWith('open-request-')) continue;
        const { windowId, ...request } = stored;
        if (windowId === undefined) throw new Error('The window of the request was not stored');
        await chrome.storage.session.set({ [name]: request });
      }
    });
    const browser = await context.newCDPSession(popup);
    await browser.send('ServiceWorker.enable');
    await browser.send('ServiceWorker.stopAllWorkers');
    await browser.detach();
  }

  test('gives the rejection when the background stopped before it knew the window', async ({
    context,
  }) => {
    await serveCoin(context);
    const { popup, answer } = await requestBroadcast(context, script);
    await readAndTick(popup);
    await stopBeforeWindowIsStored(context, popup);
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({ error: { code: 4001 } });
  });

  test('stays open when the background starts and finds its window', async ({ context }) => {
    await serveCoin(context);
    const { popup, answer } = await requestBroadcast(context, script);
    await readAndTick(popup);
    await stopBeforeWindowIsStored(context, popup);
    // The event of another window that closes starts the background.
    const windowId = await popup.evaluate(async () => {
      const other = await chrome.windows.create({ url: 'about:blank' });
      if (other?.id === undefined) throw new Error('No window');
      await chrome.windows.remove(other.id);
      return (await chrome.windows.getCurrent()).id;
    });
    await expect
      .poll(() =>
        popup.evaluate(async () =>
          Object.entries(await chrome.storage.session.get(null)).flatMap(([name, stored]) =>
            name.startsWith('open-request-') ? [stored.windowId] : []
          )
        )
      )
      .toEqual([windowId]);
    await expect(confirmButton(popup)).toBeEnabled();
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({ error: { code: 4001 } });
  });

  /** The window closes while a bitcoin API on this machine has the broadcast and no answer for it. */
  async function closeWhileSending(
    context: BrowserContext,
    page: Page,
    extensionId: string,
    { isListed }: { isListed: boolean }
  ) {
    const api = await startLoopbackBitcoinApi();
    try {
      const output = { scriptpubkey: bytesToHex(script), scriptpubkey_address: owner };
      api.transactions.set(txid, esploraTransaction(txid, [{ ...output, value: amount }]));
      await addNetwork(page, extensionId, {
        id: 'local',
        name: 'Local',
        chainId: 1,
        url: 'http://localhost:3999',
        bitcoinNetwork: 'mainnet',
        mode: 'mainnet',
        bitcoinUrl: api.url,
      });
      const { popup, answer } = await requestBroadcast(context, script, 'local');
      await tickEveryAsset(popup);
      await confirmSignature(popup);
      await expect.poll(() => api.posted).toHaveLength(1);
      const sent = btc.Transaction.fromRaw(hexToBytes(api.posted[0]));
      if (isListed) api.transactions.set(sent.id, esploraTransaction(sent.id, []));
      await expect(popup.getByTestId('sign-psbt-deny-button')).toBeDisabled();
      await waitForOpenRequests(popup, ['POST']);
      await popup.close();
      const told = await answer;
      expect(api.posted).toEqual([sent.hex]);
      return { txid: sent.id, told };
    } finally {
      await api.stop();
    }
  }

  test('gives the txid when the network has the transaction that was being sent', async ({
    context,
    page,
    extensionId,
  }) => {
    const sent = await closeWhileSending(context, page, extensionId, { isListed: true });
    expect(sent.told).toMatchObject({ result: { txid: sent.txid } });
  });

  test('says "not known" when the network does not have the transaction that was being sent', async ({
    context,
    page,
    extensionId,
  }) => {
    const sent = await closeWhileSending(context, page, extensionId, { isListed: false });
    expect(sent.told).toMatchObject({ error: { code: -32603, data: { txid: sent.txid } } });
  });
});

test('a sendTransfer request gives one rejection for Cancel when its page never learns its state', async ({
  context,
  extensionId,
  onboardingPage,
  page,
}) => {
  test.slow();
  const sent = await mockPlainSendAccount(context, [paymentCoin('a1', 100_000)]);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await onboardingPage.signInWithTestAccount(extensionId);
  await neverReadRequest(context);
  const { popup, approve, answer, close } = await openSendRequest(context, page, 20_000);
  await expect(approve).toBeVisible(requestReady);
  await expect(approve).toBeDisabled();
  // The test closes the window itself, once its reads are answered.
  await popup.evaluate(() => {
    window.close = () => Reflect.set(window, 'isToClose', true);
  });
  await popup.getByRole('button', { name: 'Cancel' }).click();
  expect(await popup.evaluate(() => Reflect.get(window, 'isToClose'))).toBe(true);
  await close();
  expect(await answer).toMatchObject({ error: { code: 4001 } });
  expect(sent).toEqual([]);
});
