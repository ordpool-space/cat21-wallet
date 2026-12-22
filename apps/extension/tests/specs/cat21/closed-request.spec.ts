import { bytesToHex } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import * as btc from '@scure/btc-signer';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { esploraTransaction } from '@tests/unit/esplora-tx-fetch';

import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import { test } from '../../fixtures/fixtures';
import { readReceiveAddress } from '../cat21-chain/regtest-harness';

/**
 * What a site hears when the window of its signPsbt request closes, in the real
 * browser: the page keeps the answer in session storage, the window's own close
 * event reaches the service worker, and that gives the answer. The bitcoin API
 * is answered here, the service worker's look-up included.
 */

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';
const txid = 'ab'.repeat(32);
const amount = 50_000;

/** The site asks to sign and broadcast a transaction that spends one coin of the wallet. */
async function requestBroadcast(context: BrowserContext, script: Uint8Array) {
  const tx = new btc.Transaction();
  tx.addInput({ txid, index: 0, witnessUtxo: { script, amount: BigInt(amount) } });
  tx.addOutput({ script, amount: BigInt(amount - 1_000) });

  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  const site = await context.newPage();
  await site.goto(siteUrl);
  // The content script adds the provider after the page has loaded.
  await site.waitForFunction(`'LeatherProvider' in window`);
  const popupOpens = context.waitForEvent('page');
  const params = { hex: bytesToHex(tx.toPSBT()), broadcast: true };
  const answer: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${JSON.stringify(params)}).catch(error => error)`
  );
  return { popup: await popupOpens, answer };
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
  });

  async function serveCoin(context: BrowserContext, value: number) {
    await context.route(
      url => url.pathname.endsWith(`/tx/${txid}`),
      route =>
        route.fulfill({
          json: esploraTransaction(txid, [
            { scriptpubkey: bytesToHex(script), scriptpubkey_address: owner, value },
          ]),
        })
    );
  }

  function confirmButton(popup: Page) {
    return popup.getByTestId('sign-psbt-confirm-button');
  }

  test('gives the refusal of the wallet when the dialog showed one', async ({ context }) => {
    await serveCoin(context, amount - 1);
    const { popup, answer } = await requestBroadcast(context, script);
    await popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal).waitFor();
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({
      error: { code: -32600, message: 'The wallet did not sign this request.' },
    });
  });

  test('gives the rejection of the person when the dialog could sign', async ({ context }) => {
    await serveCoin(context, amount);
    const { popup, answer } = await requestBroadcast(context, script);
    // Confirm waits for the coin's read, which may take 15 s.
    await expect(confirmButton(popup)).toBeEnabled({ timeout: 15_000 });
    await closeOnceAnswered(popup);
    expect(await answer).toMatchObject({ error: { code: 4001 } });
  });

  test('is not signed on the way back after the wallet refused', async ({ context }) => {
    await serveCoin(context, amount);
    const posted: string[] = [];
    await context.route(
      url => url.pathname.endsWith('/tx'),
      route => {
        posted.push(route.request().postData() ?? '');
        return route.fulfill({ body: 'ef'.repeat(32) });
      }
    );
    const { popup, answer } = await requestBroadcast(context, script);
    const requestUrl = popup.url();
    await expect(confirmButton(popup)).toBeEnabled({ timeout: 15_000 });
    // The read after Confirm fails; every read after that one works.
    await context.route(
      url => url.pathname.endsWith(`/tx/${txid}`),
      route => route.fulfill({ status: 503 }),
      { times: 1 }
    );
    await confirmButton(popup).click();
    await popup.waitForURL(/request-error/u);
    const refusal = { error: { code: -32600, message: 'The wallet did not sign this request.' } };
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

  test('gives the txid when the network has the transaction that was being sent', async ({
    context,
  }) => {
    await serveCoin(context, amount);
    const sent = Promise.withResolvers<string>();
    // The broadcast gets no answer before the window closes.
    await context.route(
      url => url.pathname.endsWith('/tx'),
      route => sent.resolve(route.request().postData() ?? '')
    );
    const { popup, answer } = await requestBroadcast(context, script);
    await confirmButton(popup).click();
    const sentTxid = btc.Transaction.fromRaw(Buffer.from(await sent.promise, 'hex')).id;
    await expect(popup.getByTestId('sign-psbt-deny-button')).toBeDisabled();
    await context.route(
      url => url.pathname.endsWith(`/tx/${sentTxid}`),
      route => route.fulfill({ json: esploraTransaction(sentTxid, []) })
    );
    await waitForOpenRequests(popup, ['POST']);
    await popup.close();
    expect(await answer).toMatchObject({ result: { txid: sentTxid } });
  });
});
