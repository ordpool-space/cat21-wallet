import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp from '@noble/secp256k1';
import { type BrowserContext, type Page, type Response, expect } from '@playwright/test';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import * as btc from '@scure/btc-signer';
import { stackAddress } from '@tests/browser-run';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { KnownOrdinalWalletType, Network, createChildInscribeTransactions } from 'ordpool-sdk';
import { buildCat21BidPsbt, buildCat21MintPsbt, buildCat21TransferPsbt } from 'ordpool-sdk/core';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { addNetwork } from '../../fixtures/add-network';
import {
  closeOnceAnswered,
  followRequests,
  waitForOpenRequests,
} from '../../fixtures/close-once-answered';
import {
  confirmSignature,
  confirmVeryHighFee,
  confirmWithAssetTick,
} from '../../fixtures/confirm-signature';
import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';
import { startLoopbackBitcoinApi } from '../../fixtures/loopback-bitcoin-api';
import {
  cat21OrdKeyOf,
  coinbaseTxidAt,
  fundCleanCoin,
  getCatIdAtOutput,
  getEsploraTx,
  ignoreClosedContext,
  installRegtestRoutes,
  mine,
  mintCatViaRawTx,
  newCapture,
  newRegtestAddress,
  postRawTx,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitForCatAtOutput,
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

// On this machine and answered by a route: nothing listens on the port.
const siteUrl = 'http://localhost:4821/';
const electrsUrl = stackAddress(process.env, 'E2E_ELECTRS_HOST_PORT');
const coinBtc = 0.0005;
const feeSats = 1_000n;
const regtest = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };

/** What the networks this spec adds have in common. */
const localNetwork = { chainId: 2147483648, url: 'http://localhost:3999' };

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
  await connectSite(context, siteUrl);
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
  {
    broadcast = false,
    ...params
  }: { hex: string; network: string; signAtIndex?: number; broadcast?: boolean }
) {
  const popupOpens = context.waitForEvent('page');
  const response: Promise<unknown> = site.evaluate(
    `window.LeatherProvider.request('signPsbt', ${JSON.stringify({ ...params, broadcast })}).catch(error => error)`
  );
  return { popup: await popupOpens, response };
}

/** The answers the regtest electrs gives the wallet for a transaction. */
function isElectrsAnswerFor(txid: string) {
  return (response: Response) => response.url() === `${electrsUrl}/tx/${txid}`;
}

/** The answer came from the server itself: no route of a test has an address. */
async function expectFromElectrs(response: Response, status: number) {
  expect(await response.serverAddr()).toMatchObject({ port: Number(new URL(electrsUrl).port) });
  expect(response.headers()['x-powered-by']).toContain('electrs');
  expect(response.status()).toBe(status);
}

/** A URL on this machine where nothing listens: the port was free a moment ago. */
async function closedUrl() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port was given');
  server.close();
  await once(server, 'close');
  return `http://127.0.0.1:${address.port}`;
}

function signedHexOf(response: unknown): string {
  if (typeof response === 'object' && response !== null && 'result' in response) {
    const { result } = response;
    if (typeof result === 'object' && result !== null && 'hex' in result) return String(result.hex);
  }
  throw new Error(`The wallet returned no signed PSBT: ${JSON.stringify(response)}`);
}

/**
 * The site asks for a signature of one input, or of every input of the wallet, the person
 * confirms, and the site gets the PSBT. With `statement` the person ticks it first, and
 * then the very high fee when the request has one.
 */
async function signedBySite(
  context: BrowserContext,
  site: Page,
  psbt: Uint8Array,
  signAtIndex?: number,
  statement?: RegExp,
  isFeeVeryHigh = false
) {
  const { popup, response } = await requestSignature(context, site, {
    hex: bytesToHex(psbt),
    network: 'regtest',
    signAtIndex,
  });
  const confirm = isFeeVeryHigh ? confirmVeryHighFee : confirmSignature;
  if (statement) await confirmWithAssetTick(popup, statement, confirm);
  else await confirm(popup);
  return btc.Transaction.fromPSBT(hexToBytes(signedHexOf(await response)));
}

/** Sends a complete transaction to the node and mines it. */
async function sendAndMine(tx: btc.Transaction) {
  expect(await postRawTx(tx.hex)).toEqual({ status: 200, body: tx.id });
  mine(1);
  await waitElectrsSynced();
  return getEsploraTx(tx.id);
}

/** The statements about the one cat of a request, by where it goes. */
const goesToFee = /^I know that .+ goes to the miner as fee and is lost\.$/u;
const givesAway = /^I give away .+ and the .+ it sits on to \S+\.$/u;
const givesAwayForPrice = /^I give away .+ and the .+ it sits on to \S+ for .+\.$/u;

/** Somebody else in a trade, with one key for payment and cats; a fixed test key. */
const tradePartnerKey = new Uint8Array(32).fill(0x21);
const tradePartner = btc.p2wpkh(secp.getPublicKey(tradePartnerKey, true), regtest);

test.describe('signPsbt on the network the request names (regtest)', () => {
  let owner = '';
  let mnemonic = '';

  test.beforeEach(async ({ context, page, extensionId, onboardingPage }) => {
    followRequests(context);
    await installRegtestRoutes(context, newCapture());
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    mnemonic = generateMnemonic(wordlist);
    await onboardingPage.signInExistingUser(mnemonic);
    await switchToRegtestNetwork(page, extensionId);
    owner = await readReceiveAddress(page, extensionId, 'btc');
  });

  async function fundIndexedCoin(address = owner): Promise<Coin> {
    const coin = await fundCleanCoin(address, coinBtc);
    mine(1);
    await waitElectrsSynced();
    await waitOutputIndexed(coin.txid, coin.vout);
    await waitOrdStockIndexed(coin.txid, coin.vout);
    return coin;
  }

  /** The keys the wallet derives, held against the addresses it shows. */
  async function walletKeys(page: Page, extensionId: string) {
    const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));
    const paymentKey = root.derive("m/84'/0'/0'/0/0").publicKey;
    const ordinalsKey = root.derive("m/86'/0'/0'/0/0").publicKey;
    if (!paymentKey || !ordinalsKey) throw new Error('No public keys for this account');
    const internalKey = ordinalsKey.slice(1);
    const payment = btc.p2wpkh(paymentKey, regtest);
    const ordinals = btc.p2tr(internalKey, undefined, regtest);
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
    expect(ordinals.address).toBe(ordinalsAddress);
    expect(payment.address).toBe(owner);
    return { paymentKey, payment, internalKey, ordinals, ordinalsAddress };
  }

  /** A payment coin of `address`, in the shape the SDK's builders take. */
  async function fundingInput(address: string, scriptPubKey: Uint8Array) {
    const coin = await fundIndexedCoin(address);
    return { ...coin, value: Math.round(coinBtc * 1e8), scriptPubKey };
  }

  /** A fresh cat on `address`, in the shape the SDK's builders take, with its id. */
  async function catInput(address: string, scriptPubKey: Uint8Array) {
    const txid = mintCatViaRawTx(address);
    await waitElectrsSynced();
    const catId = await getCatIdAtOutput(txid, 0);
    const [{ value }] = (await getEsploraTx(txid)).vout;
    return { catId, input: { txid, vout: 0, value, scriptPubKey } };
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
    await confirmSignature(popup);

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
    const txid = 'ab'.repeat(32);
    const site = await openSite(context);
    const electrsAnswers = context.waitForEvent('response', isElectrsAnswerFor(txid));
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending({ txid, vout: 0 }, owner),
      network: 'regtest',
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
      'This request is for Regtest, but a coin in it could not be found there, so nothing was signed.'
    );
    const answer = await electrsAnswers;
    await expectFromElectrs(answer, 404);
    expect(await answer.text()).toBe('Transaction not found');
    expect(answer.headers()['content-type']).toBe('text/plain');
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await closeOnceAnswered(popup);
    expect(await response).toMatchObject({
      error: { code: -32600, message: 'The wallet returned no signature for this request.' },
    });
  });

  test('an output past the last one of a transaction regtest has is not signed', async ({
    context,
  }) => {
    const { txid } = await fundIndexedCoin();
    const vout = (await getEsploraTx(txid)).vout.length;
    const site = await openSite(context);
    const electrsAnswers = context.waitForEvent('response', isElectrsAnswerFor(txid));
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending({ txid, vout }, owner),
      network: 'regtest',
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
      'This request describes a coin differently than the network does, so nothing was signed.'
    );
    await expectFromElectrs(await electrsAnswers, 200);
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await closeOnceAnswered(popup);
    expect(await response).toMatchObject({
      error: { code: -32600, message: 'The wallet returned no signature for this request.' },
    });
  });

  test('a coin is not signed when the server of the network cannot be reached', async ({
    context,
    page,
    extensionId,
  }) => {
    const unreachable = {
      ...localNetwork,
      id: 'local-unreachable',
      name: 'Local unreachable',
      bitcoinNetwork: 'regtest',
      mode: 'regtest',
      bitcoinUrl: await closedUrl(),
    };
    await addNetwork(page, extensionId, unreachable);
    const txid = 'ab'.repeat(32);
    const site = await openSite(context);
    const failedReads = context.waitForEvent(
      'requestfailed',
      request => request.url() === `${unreachable.bitcoinUrl}/tx/${txid}`
    );
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending({ txid, vout: 0 }, owner),
      network: unreachable.id,
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
      'The coins in this request could not be checked just now, so nothing was signed. Try again in a moment.'
    );
    expect((await failedReads).failure()?.errorText).toBe('net::ERR_CONNECTION_REFUSED');
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await closeOnceAnswered(popup);
    expect(await response).toMatchObject({
      error: { code: -32600, message: 'The wallet returned no signature for this request.' },
    });
  });

  /**
   * Closes the window while its broadcast has no answer: the route sends the
   * POST on to a server that never answers, and `submit` decides whether the
   * node gets the transaction. The look-up after that goes to electrs itself.
   */
  async function closeWhileSending(
    context: BrowserContext,
    submit: (tx: btc.Transaction) => Promise<void>
  ) {
    const coin = await fundIndexedCoin();
    const site = await openSite(context);
    const sink = await startLoopbackBitcoinApi();
    try {
      await context.route(`${electrsUrl}/tx`, route => route.continue({ url: `${sink.url}/tx` }));
      const { popup, response } = await requestSignature(context, site, {
        hex: psbtSpending(coin, owner),
        network: 'regtest',
        broadcast: true,
      });
      await confirmSignature(popup);
      await expect.poll(() => sink.posted).toHaveLength(1);
      const tx = btc.Transaction.fromRaw(hexToBytes(sink.posted[0]));
      expect(tx.getInput(0)).toMatchObject({ txid: hexToBytes(coin.txid), index: coin.vout });
      // The broadcast of the wallet did not reach electrs.
      expect((await fetch(`${electrsUrl}/tx/${tx.id}`)).status).toBe(404);
      await submit(tx);
      await waitForOpenRequests(popup, ['POST']);
      const lookUp = context.waitForEvent('response', isElectrsAnswerFor(tx.id));
      await popup.close();
      const answer = await lookUp;
      const told = await response;
      expect(sink.posted).toEqual([tx.hex]);
      return { txid: tx.id, lookUp: answer, response: told };
    } finally {
      await sink.stop();
    }
  }

  test('a window closed while sending gives the txid when electrs has the transaction', async ({
    context,
  }) => {
    const { txid, lookUp, response } = await closeWhileSending(context, async tx => {
      expect(await postRawTx(tx.hex)).toEqual({ status: 200, body: tx.id });
      await getEsploraTx(tx.id);
    });
    await expectFromElectrs(lookUp, 200);
    expect(lookUp.headers()['content-type']).toBe('application/json');
    expect(response).toMatchObject({ result: { txid } });
  });

  test('a window closed while sending says "not known" when electrs does not have the transaction', async ({
    context,
  }) => {
    const { txid, lookUp, response } = await closeWhileSending(context, () => Promise.resolve());
    await expectFromElectrs(lookUp, 404);
    expect(response).toMatchObject({ error: { code: -32603, data: { txid } } });
  });

  test('a request naming a testnet does not sign a coin of regtest', async ({
    context,
    page,
    extensionId,
  }) => {
    // A testnet of the wallet's own network list, with its bitcoin API on this
    // machine. The regtest electrs answers for it: it knows the coin, at a
    // regtest address.
    const testnet = {
      ...localNetwork,
      id: 'local-testnet',
      name: 'Local testnet',
      bitcoinNetwork: 'testnet3',
      mode: 'testnet',
      bitcoinUrl: `${siteUrl}testnet/api`,
    };
    await addNetwork(page, extensionId, testnet);
    const answers: { path: string; status: number }[] = [];
    await context.route(
      url => url.href.startsWith(`${testnet.bitcoinUrl}/`),
      ignoreClosedContext(async route => {
        const url = route.request().url().replace(testnet.bitcoinUrl, electrsUrl);
        const answer = await route.fetch({ url });
        answers.push({ path: url.slice(electrsUrl.length), status: answer.status() });
        await route.fulfill({ response: answer });
      })
    );
    const coin = await fundIndexedCoin();
    const site = await openSite(context);
    const { popup, response } = await requestSignature(context, site, {
      hex: psbtSpending(coin, owner),
      network: testnet.id,
    });

    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtNetwork)).toHaveText(
      `Network: ${testnet.name}`
    );
    await expect(popup.getByTestId(SendCryptoAssetSelectors.PsbtRefusal)).toContainText(
      'This request describes a coin differently than the network does, so nothing was signed.'
    );
    expect(answers).toContainEqual({ path: `/tx/${coin.txid}`, status: 200 });
    await expect(popup.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await closeOnceAnswered(popup);
    expect(await response).toMatchObject({
      error: { code: -32600, message: 'The wallet returned no signature for this request.' },
    });
  });

  test('a child inscription whose commit is not broadcast yet is signed, and the node accepts both transactions', async ({
    context,
    page,
    extensionId,
  }) => {
    const { paymentKey, internalKey, ordinals, ordinalsAddress } = await walletKeys(
      page,
      extensionId
    );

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
    await confirmSignature(commitRequest.popup);
    const commit = btc.Transaction.fromPSBT(hexToBytes(signedHexOf(await commitRequest.response)), {
      allowUnknownOutputs: true,
    });
    commit.finalize();
    expect(commit.id).toBe(child.commitTxid);

    const commitLookUp = context.waitForEvent('response', isElectrsAnswerFor(child.commitTxid));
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
    // The commit was looked up on regtest, and electrs does not have it.
    await expectFromElectrs(await commitLookUp, 404);
    await expect(
      revealRequest.popup.getByTestId(SendCryptoAssetSelectors.PsbtFeeNamed)
    ).toContainText('Fee according to the request:');
    // The signature of the parent fixes that fee, and the coin nobody knows yet is not the wallet's.
    await expect(revealRequest.popup.getByRole('checkbox')).toHaveCount(0);
    await confirmSignature(revealRequest.popup);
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

  test('a mint and the transfer of its cat, as the SDK builds them, are signed and accepted', async ({
    context,
    page,
    extensionId,
  }) => {
    const { payment, internalKey, ordinals, ordinalsAddress } = await walletKeys(page, extensionId);
    const site = await openSite(context);
    const mint = buildCat21MintPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Regtest,
      fundingInput: await fundingInput(owner, payment.script),
      destinations: { recipientAddress: ordinalsAddress, senderChangeAddress: owner },
      feeSats: Number(feeSats),
    });
    const signedMint = await signedBySite(context, site, mint.psbt, 0);
    signedMint.finalize();
    const minted = await sendAndMine(signedMint);
    expect(minted.locktime).toBe(21);
    const catId = await getCatIdAtOutput(signedMint.id, 0);

    const recipient = newRegtestAddress('bech32m');
    const transfer = buildCat21TransferPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Regtest,
      catUtxo: {
        txid: signedMint.id,
        vout: 0,
        value: minted.vout[0].value,
        scriptPubKey: ordinals.script,
        tapInternalKey: internalKey,
      },
      fundingInputs: [await fundingInput(owner, payment.script)],
      destinations: { recipientAddress: recipient, senderChangeAddress: owner },
      feeSats: Number(feeSats),
    });
    // A site asks for one input at a time and hands the signed PSBT on, which the wallet
    // reads anew: the cat it signed for leaves, so it is ticked again.
    const catSigned = await signedBySite(context, site, transfer.psbt, 0, givesAway);
    const signedTransfer = await signedBySite(context, site, catSigned.toPSBT(), 1, givesAway);
    signedTransfer.finalize();
    await sendAndMine(signedTransfer);
    const output = await waitForCatAtOutput(signedTransfer.id, 0);
    expect(output.address).toBe(recipient);
    expect(output.cats).toContain(cat21OrdKeyOf(catId));
  });

  test('a bid, as the SDK builds it, is signed, and the seller settles with it', async ({
    context,
    page,
    extensionId,
  }) => {
    const { payment, ordinalsAddress } = await walletKeys(page, extensionId);
    const seller = tradePartner.address;
    if (!seller) throw new Error('No address for the seller');
    const cat = await catInput(seller, tradePartner.script);
    const bid = buildCat21BidPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Regtest,
      sellerInput: cat.input,
      buyerInputs: [await fundingInput(owner, payment.script)],
      destinations: {
        buyerReceiveAddress: ordinalsAddress,
        sellerPaymentAddress: seller,
        buyerChangeAddress: owner,
      },
      priceSats: 20_000,
      feeSats: Number(feeSats),
    });
    const signedBid = await signedBySite(context, await openSite(context), bid.psbt, 1);
    expect(signedBid.getInput(0).partialSig).toBeUndefined();

    signedBid.signIdx(tradePartnerKey, 0);
    signedBid.finalize();
    await sendAndMine(signedBid);
    const output = await waitForCatAtOutput(signedBid.id, 0);
    expect(output.address).toBe(ordinalsAddress);
    expect(output.cats).toContain(cat21OrdKeyOf(cat.catId));
  });

  test('accepting a bid, as the SDK builds it, is signed, and the node accepts the settlement', async ({
    context,
    page,
    extensionId,
  }) => {
    const { ordinals, ordinalsAddress } = await walletKeys(page, extensionId);
    const buyer = tradePartner.address;
    if (!buyer) throw new Error('No address for the buyer');
    const cat = await catInput(ordinalsAddress, ordinals.script);
    const bid = buildCat21BidPsbt({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: Network.Regtest,
      sellerInput: cat.input,
      buyerInputs: [await fundingInput(buyer, tradePartner.script)],
      destinations: {
        buyerReceiveAddress: buyer,
        sellerPaymentAddress: owner,
        buyerChangeAddress: buyer,
      },
      priceSats: 20_000,
      feeSats: Number(feeSats),
    });
    const signedByBuyer = btc.Transaction.fromPSBT(bid.psbt);
    signedByBuyer.signIdx(tradePartnerKey, 1);
    signedByBuyer.finalizeIdx(1);
    const offer = signedByBuyer.toPSBT();

    const settlement = await signedBySite(
      context,
      await openSite(context),
      offer,
      0,
      givesAwayForPrice
    );
    settlement.finalizeIdx(0);
    const settled = await sendAndMine(settlement);
    expect(settled.vout[1]).toMatchObject({
      scriptpubkey_address: owner,
      value: 20_000 + cat.input.value,
    });
    const output = await waitForCatAtOutput(settlement.id, 0);
    expect(output.address).toBe(buyer);
    expect(output.cats).toContain(cat21OrdKeyOf(cat.catId));
  });

  test.describe('where the cat of a request goes', () => {
    interface CatRequest {
      /** The cat first, or a payment coin of the wallet before it. */
      isCatFirst: boolean;
      /** What the outputs pay, given the value of the cat's coin and of a payment coin. */
      outputs(cat: bigint, coin: bigint): [address: string, amount: bigint][];
      /** What the person ticks; without it the window has no box. */
      statement?: RegExp;
      /** The fee is so high that it takes a tick of its own. */
      isFeeVeryHigh?: boolean;
    }

    /** The wallet signs a request with a cat and payment coins, and the node takes it. */
    async function settle(
      context: BrowserContext,
      keys: Awaited<ReturnType<typeof walletKeys>>,
      { isCatFirst, outputs, statement, isFeeVeryHigh }: CatRequest
    ) {
      const { internalKey, ordinals, ordinalsAddress, payment } = keys;
      const cat = await catInput(ordinalsAddress, ordinals.script);
      const coin = await fundingInput(owner, payment.script);
      const last = await fundingInput(owner, payment.script);
      const tx = new btc.Transaction();
      for (const input of isCatFirst ? [cat.input, coin, last] : [coin, cat.input, last]) {
        tx.addInput({
          txid: input.txid,
          index: input.vout,
          witnessUtxo: { script: input.scriptPubKey, amount: BigInt(input.value) },
          ...(input === cat.input ? { tapInternalKey: internalKey } : {}),
        });
      }
      for (const [address, amount] of outputs(BigInt(cat.input.value), BigInt(coin.value))) {
        tx.addOutputAddress(address, amount, regtest);
      }
      const site = await openSite(context);
      const signed = await signedBySite(
        context,
        site,
        tx.toPSBT(),
        undefined,
        statement,
        isFeeVeryHigh
      );
      signed.finalize();
      await sendAndMine(signed);
      return { txid: signed.id, catKey: cat21OrdKeyOf(cat.catId) };
    }

    test('back to the wallet, without a box', async ({ context, page, extensionId }) => {
      const keys = await walletKeys(page, extensionId);
      const { txid, catKey } = await settle(context, keys, {
        isCatFirst: true,
        outputs: (cat, coin) => [
          [keys.ordinalsAddress, cat],
          [owner, 2n * coin - feeSats],
        ],
      });
      const output = await waitForCatAtOutput(txid, 0);
      expect(output.address).toBe(keys.ordinalsAddress);
      expect(output.cats).toContain(catKey);
    });

    test('to a foreign address, with its tick', async ({ context, page, extensionId }) => {
      const keys = await walletKeys(page, extensionId);
      const recipient = newRegtestAddress('bech32m');
      const { txid, catKey } = await settle(context, keys, {
        isCatFirst: true,
        outputs: (cat, coin) => [
          [recipient, cat],
          [owner, 2n * coin - feeSats],
        ],
        statement: givesAway,
      });
      const output = await waitForCatAtOutput(txid, 0);
      expect(output.address).toBe(recipient);
      expect(output.cats).toContain(catKey);
    });

    test('to a foreign address behind a payment coin of the wallet, with its tick', async ({
      context,
      page,
      extensionId,
    }) => {
      const keys = await walletKeys(page, extensionId);
      const recipient = newRegtestAddress('bech32m');
      const { txid, catKey } = await settle(context, keys, {
        isCatFirst: false,
        outputs: (cat, coin) => [
          [keys.ordinalsAddress, cat],
          [recipient, coin],
          [owner, coin - feeSats],
        ],
        statement: givesAway,
      });
      const output = await waitForCatAtOutput(txid, 1);
      expect(output.address).toBe(recipient);
      expect(output.cats).toContain(catKey);
    });

    test('into the fee, with its tick and the one of a very high fee', async ({
      context,
      page,
      extensionId,
    }) => {
      const keys = await walletKeys(page, extensionId);
      const { txid, catKey } = await settle(context, keys, {
        isCatFirst: false,
        outputs: (_, coin) => [[owner, coin]],
        statement: goesToFee,
        // The cat's coin and a whole payment coin are the fee.
        isFeeVeryHigh: true,
      });
      // The miner has the cat: it is on the coinbase output of the block.
      const { status } = await getEsploraTx(txid);
      if (status.block_height === undefined) throw new Error(`${txid} is in no block`);
      const output = await waitForCatAtOutput(coinbaseTxidAt(status.block_height), 0);
      expect(output.cats).toContain(catKey);
    });
  });
});
