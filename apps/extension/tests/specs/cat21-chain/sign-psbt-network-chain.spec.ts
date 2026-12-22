import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import * as btc from '@scure/btc-signer';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';

import { BITCOIN_API_BASE_URL_TESTNET3 } from '@leather.io/models';

import { test } from '../../fixtures/fixtures';
import {
  fundCleanCoin,
  getEsploraTx,
  ignoreClosedContext,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  postRawTx,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitOrdStockIndexed,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * A site's signPsbt request on regtest: the wallet signs a coin the named
 * network has, and the node accepts the signature; it signs nothing when the
 * named network does not have the coin.
 *
 * The site is a page this spec answers itself. The content script runs on it
 * as on any site, so the request takes the way every site's request takes.
 *
 * MUTATION CHECK (by hand): in `coin-on-network.ts` make `refusalFor` return
 * null. Every refusal test goes RED.
 */

const siteUrl = 'https://site.example/';
const electrsUrl = process.env.E2E_ELECTRS_URL ?? 'http://localhost:3010';
const coinBtc = 0.0005;
const feeSats = 1_000n;
const regtest = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };

interface Coin {
  txid: string;
  vout: number;
}

function psbtSpending(coin: Coin, owner: string) {
  const amount = BigInt(Math.round(coinBtc * 1e8));
  const tx = new btc.Transaction();
  tx.addInput({
    txid: coin.txid,
    index: coin.vout,
    witnessUtxo: { script: btc.OutScript.encode(btc.Address(regtest).decode(owner)), amount },
  });
  tx.addOutputAddress(newRegtestAddress('bech32'), amount - feeSats, regtest);
  return bytesToHex(tx.toPSBT());
}

async function openSite(context: BrowserContext): Promise<Page> {
  await context.route(siteUrl, route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
  );
  const site = await context.newPage();
  await site.goto(siteUrl);
  // The content script adds the provider after the page has loaded.
  await site.waitForFunction(`'LeatherProvider' in window`);
  return site;
}

/** Sends the request and answers with the wallet's popup and the pending response. */
async function requestSignature(
  context: BrowserContext,
  site: Page,
  params: { hex: string; network: string }
) {
  const popupOpens = context.waitForEvent('page');
  const response: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${JSON.stringify({ ...params, broadcast: false })}).catch(error => error)`
  );
  return { popup: await popupOpens, response };
}

function signedHexOf(response: unknown): string {
  if (typeof response === 'object' && response !== null && 'result' in response) {
    const { result } = response;
    if (typeof result === 'object' && result !== null && 'hex' in result) return String(result.hex);
  }
  throw new Error(`The wallet returned no signed PSBT: ${JSON.stringify(response)}`);
}

test.describe('signPsbt on the network the request names (regtest)', () => {
  let owner = '';

  test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
    await switchToRegtestNetwork(page, extensionId);
    owner = await readReceiveAddress(page, extensionId, 'btc');
  });

  async function fundIndexedCoin(): Promise<Coin> {
    const coin = await fundCleanCoin(owner, coinBtc);
    mine(1);
    await waitElectrsSynced();
    await waitOutputIndexed(coin.txid, coin.vout);
    await waitOrdStockIndexed(coin.txid, coin.vout);
    return coin;
  }

  test('a coin regtest has is signed, and the node accepts the transaction', async ({
    context,
  }) => {
    const coin = await fundIndexedCoin();
    const site = await openSite(context);
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending(coin, owner),
      network: 'regtest',
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtNetwork)).toHaveText(
      'Network: Regtest'
    );
    await popup.getByRole('button', { name: 'Confirm' }).click();

    const signed = btc.Transaction.fromPSBT(hexToBytes(signedHexOf(await response)));
    signed.finalize();
    const broadcast = await postRawTx(signed.hex);
    expect(broadcast).toEqual({ status: 200, body: signed.id });
    mine(1);
    await waitElectrsSynced();
    const tx = await getEsploraTx(signed.id);
    expect(tx.status.confirmed).toBe(true);
    expect(tx.vin.map(input => `${input.txid}:${input.vout}`)).toEqual([
      `${coin.txid}:${coin.vout}`,
    ]);
  });

  test('a coin regtest does not have is not signed', async ({ context }) => {
    const site = await openSite(context);
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending({ txid: 'ab'.repeat(32), vout: 0 }, owner),
      network: 'regtest',
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
      'This request is for Regtest, but a coin in it could not be found there, so nothing was signed.'
    );
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await popup.close();
    expect(await response).toMatchObject({ error: { code: 4001 } });
  });

  test('a request naming testnet does not sign a coin of regtest', async ({ context }) => {
    // Testnet's bitcoin API is answered by the regtest electrs: it knows the
    // coin, at a regtest address.
    const testnetApi = BITCOIN_API_BASE_URL_TESTNET3;
    await context.route(
      url => url.href.startsWith(`${testnetApi}/`),
      ignoreClosedContext(async route => {
        const url = route.request().url().replace(testnetApi, electrsUrl);
        await route.fulfill({ response: await route.fetch({ url }) });
      })
    );
    const coin = await fundIndexedCoin();
    const site = await openSite(context);
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending(coin, owner),
      network: 'testnet',
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtNetwork)).toHaveText(
      'Network: Testnet3'
    );
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
      'This request is for Testnet3, but a coin in it could not be found there, so nothing was signed.'
    );
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await popup.close();
    expect(await response).toMatchObject({ error: { code: 4001 } });
  });
});
