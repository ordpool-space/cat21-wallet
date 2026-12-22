import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import * as btc from '@scure/btc-signer';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { KnownOrdinalWalletType, Network, createChildInscribeTransactions } from 'ordpool-sdk';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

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
  params: { hex: string; network: string; signAtIndex?: number }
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
  let mnemonic = '';

  test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    mnemonic = generateMnemonic(wordlist);
    await onboardingPage.signInExistingUser(mnemonic);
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
    const answers: { path: string; status: number }[] = [];
    await context.route(
      url => url.href.startsWith(`${testnetApi}/`),
      ignoreClosedContext(async route => {
        const url = route.request().url().replace(testnetApi, electrsUrl);
        const answer = await route.fetch({ url });
        answers.push({ path: url.slice(electrsUrl.length), status: answer.status() });
        await route.fulfill({ response: answer });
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
      'This request describes a coin differently than the network does, so nothing was signed.'
    );
    expect(answers).toContainEqual({ path: `/tx/${coin.txid}`, status: 200 });
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await popup.close();
    expect(await response).toMatchObject({ error: { code: 4001 } });
  });

  test('a child inscription whose commit is not broadcast yet is signed, and the node accepts both transactions', async ({
    context,
    page,
    extensionId,
  }) => {
    // The keys the wallet derives, held against the addresses it shows.
    const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));
    const paymentKey = root.derive("m/84'/0'/0'/0/0").publicKey;
    const ordinalsKey = root.derive("m/86'/0'/0'/0/0").publicKey;
    if (!paymentKey || !ordinalsKey) throw new Error('No public keys for this account');
    const internalKey = ordinalsKey.slice(1);
    const ordinals = btc.p2tr(internalKey, undefined, regtest);
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
    expect(ordinals.address).toBe(ordinalsAddress);
    expect(btc.p2wpkh(paymentKey, regtest).address).toBe(owner);

    const parent = await seedDirtyCoin({
      asset: 'inscription',
      address: ordinalsAddress,
      valueSats: 546,
    });
    mine(1);
    await waitElectrsSynced();
    await waitOutputIndexed(parent.txid, parent.vout);
    await waitOrdStockIndexed(parent.txid, parent.vout);
    const funding = await fundIndexedCoin();

    const child = createChildInscribeTransactions({
      paymentOutput: {
        txid: funding.txid,
        vout: funding.vout,
        value: Math.round(coinBtc * 1e8),
        status: { confirmed: true },
      },
      paymentPublicKey: paymentKey,
      paymentAddress: owner,
      recipientAddress: ordinalsAddress,
      body: new TextEncoder().encode('child'),
      contentType: 'text/plain',
      feeRatePerVbyte: 5,
      walletType: KnownOrdinalWalletType.cat21wallet,
      parentInscriptionId: parent.assetId,
      parentUtxo: {
        utxo: {
          txid: parent.txid,
          vout: parent.vout,
          value: parent.value,
          scriptPubKey: ordinals.script,
          tapInternalKey: internalKey,
        },
        returnAddress: ordinalsAddress,
      },
      network: Network.Regtest,
    });
    // The reveal spends the commit by its amount and script only.
    const revealForWallet = btc.Transaction.fromPSBT(child.revealPsbtForWallet);
    expect(revealForWallet.getInput(1).nonWitnessUtxo).toBeUndefined();

    const site = await openSite(context);
    const commitRequest = await requestSignature(context, site, {
      hex: bytesToHex(child.commitPsbt),
      network: 'regtest',
      signAtIndex: 0,
    });
    await commitRequest.popup.getByRole('button', { name: 'Confirm' }).click();
    const commit = btc.Transaction.fromPSBT(hexToBytes(signedHexOf(await commitRequest.response)), {
      allowUnknownOutputs: true,
    });
    commit.finalize();
    expect(commit.id).toBe(child.commitTxid);

    const revealRequest = await requestSignature(context, site, {
      hex: bytesToHex(child.revealPsbtForWallet),
      network: 'regtest',
      signAtIndex: 0,
    });
    await expect(
      revealRequest.popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeUnknown)
    ).toContainText(
      'The fee could not be checked, because this transaction spends a coin that the network does not know yet.'
    );
    await revealRequest.popup.getByRole('button', { name: 'Confirm' }).click();
    const signedReveal = btc.Transaction.fromPSBT(
      hexToBytes(signedHexOf(await revealRequest.response))
    );
    const { tapKeySig } = signedReveal.getInput(0);
    expect(tapKeySig).toBeDefined();
    const reveal = btc.Transaction.fromPSBT(child.revealPsbt, { allowUnknownInputs: true });
    reveal.updateInput(0, { tapKeySig }, true);
    reveal.finalize();

    expect(await postRawTx(commit.hex)).toEqual({ status: 200, body: child.commitTxid });
    expect(await postRawTx(reveal.hex)).toEqual({ status: 200, body: child.revealTxid });
    mine(1);
    await waitElectrsSynced();
    for (const txid of [child.commitTxid, child.revealTxid]) {
      expect((await getEsploraTx(txid)).status.confirmed).toBe(true);
    }
  });
});
