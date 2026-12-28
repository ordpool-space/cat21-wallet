import * as secp from '@noble/secp256k1';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  KnownOrdinalWalletType,
  Network,
  buildCat21BidPsbt,
  catIdOfCat21OrdKey,
  formatRunePile,
  keepNumbersOnOneLine,
  rareSatInSentence,
} from 'ordpool-sdk/core';
import {
  type SeededCatCoin,
  type StockOrdOutput,
  getStockOrdOutput,
  getStockOrdSatPlace,
  seedCatCoin,
  waitForCat21OrdSatpoint,
} from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import {
  type BroadcastCapture,
  approveUntilBroadcast,
  fundCleanCoin,
  getAddressUtxos,
  getEsploraOutspend,
  getEsploraTx,
  getStockOrdOutputSpent,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  openCat21RequestPopup,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  waitEsploraSynced,
  waitForUtxoAt,
  waitOrdStockIndexed,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * The asset-safety matrix, rows 3 and 4, on the regtest chain: the wallet is
 * the seller and accepts a bid a second regtest account (the buyer) signed.
 * The request comes over the native host as a manual request, the way an
 * agent hands one to the seller's popup.
 *
 * Row 3: the seller's cat coin carries an extra besides the cat. One unticked
 * box per asset, with the SDK's statements naming the buyer's address in
 * full; Approve waits for every tick; on chain the buyer holds the cat and the
 * extra on output 0, at the incoming coin's value, and the seller is paid. The
 * extra is a rune (row 3a) or a rare sat.
 * Row 4c: the bid points at a coin with no cat (the SDK's sentence, no box,
 * Approve held, nothing broadcast, the coin unspent), or at a cat coin the
 * seller has already sent away (the SDK reads it as content not yet known: its
 * sentence and an unticked box, Approve held until the tick, the send the
 * only broadcast, the seller's coins as they were).
 *
 * Row 3b: an inscription away from the cat's sat is refused outright by the
 * SDK's accept rule, so the lane pins that refusal. Rows 4a (a name given
 * twice) and 4b (a cat away from the coin's first sat) are DOM lanes in
 * `cat21-accept-hard-cases.spec.tsx`.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
const PRICE_SATS = 50_000;
const FEE_SATS = 1_000;
const BUYER_PRIV = hex.decode('2233445566778899001122334455667788990011223344556677889900112233');

/** The seller: the wallet signed in on regtest, with its two receive addresses and a broadcast capture. */
async function sellerOnRegtest(
  context: BrowserContext,
  page: Page,
  extensionId: string,
  signIn: () => Promise<void>
) {
  const broadcasts = newCapture();
  await installRegtestRoutes(context, broadcasts);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await signIn();
  await switchToRegtestNetwork(page, extensionId);
  const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
  const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
  return { broadcasts, paymentAddress, ordinalsAddress };
}

/** The buyer's half-signed bid on the seller's coin at `PRICE_SATS`. */
async function buyerBid(
  coin: { txid: string; vout: number; value: number; scriptPubKey: string },
  sellerPaymentAddress: string
) {
  const buyer = btc.p2wpkh(secp.getPublicKey(BUYER_PRIV, true), REGTEST);
  const buyerAddress = buyer.address;
  if (!buyerAddress) throw new Error('no buyer address');
  await fundCleanCoin(buyerAddress, 0.01);
  await waitEsploraSynced();
  const funding = await waitForUtxoAt(buyerAddress, 1_000_000);
  const bid = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Regtest,
    sellerInput: {
      txid: coin.txid,
      vout: coin.vout,
      value: coin.value,
      scriptPubKey: hex.decode(coin.scriptPubKey),
    },
    buyerInputs: [
      {
        txid: funding.txid,
        vout: funding.vout,
        value: funding.value,
        scriptPubKey: buyer.script,
      },
    ],
    destinations: {
      buyerReceiveAddress: buyerAddress,
      sellerPaymentAddress,
      buyerChangeAddress: buyerAddress,
    },
    priceSats: PRICE_SATS,
    feeSats: FEE_SATS,
  });
  const tx = btc.Transaction.fromPSBT(bid.psbt);
  tx.signIdx(BUYER_PRIV, 1, [btc.SigHash.ALL]);
  return { buyerAddress, bidPsbt: base64.encode(tx.toPSBT()) };
}

/** The seller's manual accept, as the native host stashes it and opens the popup. */
async function openAccept(
  context: BrowserContext,
  page: Page,
  extensionId: string,
  requestId: string,
  accept: { bidPsbt: string; catId: string; seller: { txid: string; vout: number } }
): Promise<Page> {
  await stashCat21Request(page, requestId, {
    bidPsbt: accept.bidPsbt,
    expectedCatId: accept.catId,
    expectedCatIds: [accept.catId],
    expectedInscriptionIds: [],
    expectedPriceSats: PRICE_SATS,
    expectedSellerUtxo: accept.seller,
    mode: 'manual',
  });
  return openCat21RequestPopup(context, extensionId, 'cat21-accept-bid-confirm', requestId);
}

/** The statement items for what leaves beside the cat, from stock ord's answer before the move. */
function runeItems(before: StockOrdOutput): string[] {
  return Object.entries(before.runes ?? {}).map(
    ([name, pile]) => `Rune ${name} ${formatRunePile(pile)}`
  );
}

/** An id in the short form the SDK's sentences name it by: its first and last eight characters. */
function shortId(id: string): string {
  return `${id.slice(0, 8)}…${id.slice(-8)}`;
}

/** Nothing has been broadcast so far. */
function expectNothingBroadcast(broadcasts: BroadcastCapture) {
  expect(broadcasts.txids).toHaveLength(0);
}

/**
 * The seller's dialog on a coin no confirmation lifts: the SDK's sentence,
 * no box, and Approve held under the wallet's label ("Can’t accept this
 * coin", `cantAcceptLabel`).
 */
async function expectRefusedAccept(popup: Page, sentence: string) {
  // The text: the SDK's sentence, word for word.
  await expect(popup.getByTestId('cat21-cat-unit-refused')).toContainText(sentence);
  // The gate: no box, Approve held.
  await expect(popup.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
  const approve = popup.getByTestId('cat21-confirmation-approve');
  await expect(approve).toHaveText('Can’t accept this coin');
  await expect(approve).toBeDisabled();
}

/** The seller's coins at both addresses, as outpoints, sorted. */
async function sellerUtxos(paymentAddress: string, ordinalsAddress: string): Promise<string[]> {
  const utxos = [
    ...(await getAddressUtxos(paymentAddress)),
    ...(await getAddressUtxos(ordinalsAddress)),
  ];
  return utxos.map(u => `${u.txid}:${u.vout}`).sort();
}

/** The coin is still unspent at the seller's address. */
async function expectUnspent(address: string, coin: { txid: string; vout: number }) {
  const utxos = await getAddressUtxos(address);
  expect(utxos.map(u => `${u.txid}:${u.vout}`)).toContain(`${coin.txid}:${coin.vout}`);
}

test.describe('the asset-safety matrix, rows 3 and 4: the wallet accepts a bid as the seller (regtest chain truth)', () => {
  test('row 3a: the seller’s cat coin carries a rune: one box per asset naming the buyer, Approve after the tick, the buyer holds the cat and the rune, the seller is paid', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await sellerOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    const coin: SeededCatCoin = await seedCatCoin({ ordinalsAddress, extras: { rune: true } });
    const before = await getStockOrdOutput(`${coin.txid}:${coin.vout}`);
    expect(Object.keys(before.runes ?? {})).toEqual(coin.runeName === null ? [] : [coin.runeName]);
    const items = runeItems(before);
    expect(items).toHaveLength(1);
    const { buyerAddress, bidPsbt } = await buyerBid(
      { txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: before.script_pubkey },
      paymentAddress
    );

    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-row-3a', {
      bidPsbt,
      catId: coin.txid,
      seller: { txid: coin.txid, vout: coin.vout },
    });

    // The text: the SDK's statements, the buyer's address in full.
    await expect(popup.getByTestId('cat21-asset-consent-statement')).toHaveText(
      items.map(item =>
        keepNumbersOnOneLine(`I know that ${item} goes to the buyer (${buyerAddress}).`)
      )
    );
    // The gate: one unticked box per request, Approve held until it is ticked.
    const boxes = popup.getByTestId('cat21-asset-consent-checkbox');
    await expect(boxes).toHaveCount(1);
    await expect(boxes).not.toBeChecked();
    await expect(popup.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    expectNothingBroadcast(broadcasts);

    await boxes.check();
    await expect(popup.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    const settleTxid = await approveUntilBroadcast(popup, broadcasts);

    mine(1);
    await waitEsploraSynced();
    await waitOrdStockIndexed(settleTxid, 0);
    // The buyer holds the cat on output 0's first sat, and the rune as it was.
    const cat = await waitForCat21OrdSatpoint(coin.cat.id, `${settleTxid}:0:0`);
    expect(cat.address).toBe(buyerAddress);
    const output = await getStockOrdOutput(`${settleTxid}:0`);
    expect(output.address).toBe(buyerAddress);
    expect(output.value).toBe(coin.value);
    expect(output.runes ?? {}).toEqual(before.runes ?? {});
    // The seller is paid the price and the value of the coin the cat sat on.
    const settle = await getEsploraTx(settleTxid);
    expect(settle.vout[1]?.scriptpubkey_address).toBe(paymentAddress);
    expect(settle.vout[1]?.value).toBe(PRICE_SATS + coin.value);
  });

  test('a rare sat on the seller’s cat coin: it is named and asks for the tick first, and the buyer holds it', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await sellerOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    const rareSatAt = 5_000;
    const coin = await seedCatCoin({ ordinalsAddress, valueSats: 9_000, extras: { rareSatAt } });
    const { rareSat } = coin;
    if (!rareSat) throw new Error('the seed put no rare sat on the coin');
    const { rarity, block } = await getStockOrdSatPlace(rareSat.sat);
    const name = rareSatInSentence({ sat: String(rareSat.sat), block, kind: rarity });
    const before = await getStockOrdOutput(`${coin.txid}:${coin.vout}`);
    const { buyerAddress, bidPsbt } = await buyerBid(
      { txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: before.script_pubkey },
      paymentAddress
    );

    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-rare-sat', {
      bidPsbt,
      catId: coin.txid,
      seller: { txid: coin.txid, vout: coin.vout },
    });

    await expect(popup.getByTestId('cat21-asset-consent-statement')).toHaveText([
      keepNumbersOnOneLine(`I know that ${name} goes to the buyer (${buyerAddress}).`),
    ]);
    const box = popup.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).toHaveCount(1);
    await expect(box).not.toBeChecked();
    await expect(popup.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    expectNothingBroadcast(broadcasts);

    await box.check();
    await expect(popup.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    const settleTxid = await approveUntilBroadcast(popup, broadcasts);

    mine(1);
    await waitEsploraSynced();
    await waitOrdStockIndexed(settleTxid, 0);
    const cat = await waitForCat21OrdSatpoint(coin.cat.id, `${settleTxid}:0:0`);
    expect(cat.address).toBe(buyerAddress);
    expect(await getStockOrdSatPlace(rareSat.sat)).toMatchObject({
      satpoint: `${settleTxid}:0:${rareSatAt}`,
      address: buyerAddress,
    });
    const settle = await getEsploraTx(settleTxid);
    expect(settle.vout[1]?.scriptpubkey_address).toBe(paymentAddress);
    expect(settle.vout[1]?.value).toBe(PRICE_SATS + coin.value);
  });

  // The matrix asks for a box here. ord's accept rule, as the SDK implements
  // it (`acceptCheck`), refuses an item away from offset 0 outright
  // (`offset-not-zero`): no confirmation lifts it, so the lane pins what the
  // seller sees today.
  test('row 3b: the seller’s cat coin carries an inscription away from the cat’s sat: the SDK refuses it outright, no box, Approve held, nothing broadcast, the coin unspent', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await sellerOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    const coin = await seedCatCoin({
      ordinalsAddress,
      valueSats: 2_000,
      extras: { inscriptionAt: 1_000 },
    });
    const [inscription] = coin.inscriptions;
    if (!inscription) throw new Error('the seed put no inscription on the coin');
    const before = await getStockOrdOutput(`${coin.txid}:${coin.vout}`);
    const { bidPsbt } = await buyerBid(
      { txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: before.script_pubkey },
      paymentAddress
    );

    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-row-3b', {
      bidPsbt,
      catId: coin.txid,
      seller: { txid: coin.txid, vout: coin.vout },
    });

    await expectRefusedAccept(
      popup,
      `Inscription ${shortId(inscription.id)} does not sit on the first sat of this coin. A coin like this cannot be traded for now.`
    );
    expectNothingBroadcast(broadcasts);
    await expectUnspent(ordinalsAddress, coin);
  });

  test('row 4c: the bid points at a coin with no cat: the SDK’s sentence, no box, Approve held, nothing broadcast, the coin unspent', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await sellerOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    // A plain coin at the seller's ordinals address, the one this funding made:
    // no cat and no inscription.
    const { txid: fundingTxid } = await fundCleanCoin(ordinalsAddress, 0.00002);
    const funding = await getEsploraTx(fundingTxid);
    const vout = funding.vout.findIndex(o => o.scriptpubkey_address === ordinalsAddress);
    const out = funding.vout[vout];
    if (vout < 0 || !out?.scriptpubkey) throw new Error('the funding paid no coin to the seller');
    const plain = { txid: fundingTxid, vout, value: out.value };
    // The wallet reads the coin from both indexes and calls it "not known yet"
    // while either one lags, so the coin's own sentence needs both.
    await waitOutputIndexed(plain.txid, plain.vout);
    await waitOrdStockIndexed(plain.txid, plain.vout);
    const { bidPsbt } = await buyerBid(
      { ...plain, scriptPubKey: out.scriptpubkey },
      paymentAddress
    );

    // The bid names a cat the coin does not carry.
    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-row-4c', {
      bidPsbt,
      catId: 'c4'.repeat(32),
      seller: { txid: plain.txid, vout: plain.vout },
    });

    await expectRefusedAccept(popup, 'This coin carries no cat and no inscription.');
    // Nothing went out, and the coin stays where it is. Behind the held button
    // the service refuses such a coin too (the SDK's accept rule), so a lane
    // here proves both layers; the gate alone is pinned by the DOM lanes.
    expectNothingBroadcast(broadcasts);
    await expectUnspent(ordinalsAddress, plain);
  });

  test('row 4c: the bid points at a cat coin the seller has already sent away: the SDK’s sentence, no box, Approve held, nothing broadcast beyond that send', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await sellerOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    await fundCleanCoin(paymentAddress, 0.001);
    const coin = await seedCatCoin({ ordinalsAddress });
    const before = await getStockOrdOutput(`${coin.txid}:${coin.vout}`);

    // The seller sends the cat coin away, a plain transfer, confirmed.
    await stashCat21Request(page, 'e2e-matrix-row-4c-send', {
      catId: coin.txid,
      recipient: newRegtestAddress('bech32m'),
      feeRate: 5,
      mode: 'manual',
    });
    const send = await openCat21RequestPopup(
      context,
      extensionId,
      'cat21-transfer-confirm',
      'e2e-matrix-row-4c-send'
    );
    const transferTxid = await approveUntilBroadcast(send, broadcasts);
    mine(1);
    await waitEsploraSynced();
    await waitOrdStockIndexed(transferTxid, 0);
    // The setup happened: the transfer is mined, rbitcoin names it as the
    // spender of the old outpoint, and stock ord answers that outpoint as
    // spent (so the dialog reads it, rather than meeting a failed read).
    const transfer = await getEsploraTx(transferTxid);
    expect(transfer.status.confirmed).toBe(true);
    expect(transfer.vin.map(i => `${i.txid}:${i.vout}`)).toContain(`${coin.txid}:${coin.vout}`);
    expect(await getEsploraOutspend(coin.txid, coin.vout)).toMatchObject({
      spent: true,
      txid: transferTxid,
    });
    expect(await getStockOrdOutputSpent(`${coin.txid}:${coin.vout}`)).toEqual({
      status: 200,
      spent: true,
    });

    // The buyer bids on the old outpoint; the seller accepts over the native host.
    const { bidPsbt } = await buyerBid(
      { txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: before.script_pubkey },
      paymentAddress
    );
    const utxosBefore = await sellerUtxos(paymentAddress, ordinalsAddress);
    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-row-4c-spent', {
      bidPsbt,
      catId: coin.txid,
      seller: { txid: coin.txid, vout: coin.vout },
    });

    await expectRefusedAccept(
      popup,
      'The coin this bid asks for has already been spent, so the bid cannot be accepted.'
    );
    await expect(popup.getByTestId('cat21-cat-unit-confirm')).toHaveCount(0);
    // The send is the only transaction, and the seller's coins are as they were.
    expect(broadcasts.txids).toEqual([transferTxid]);
    expect(await sellerUtxos(paymentAddress, ordinalsAddress)).toEqual(utxosBefore);
  });

  test('row 4b: the seller’s cat sits away from the coin’s first sat: the SDK’s sentence, no box, Approve held, nothing broadcast, the coin unspent', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await sellerOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    // The cat sits 700 sats into the coin; the coin is the move's output, and
    // the cat keeps the id of its mint.
    const coin = await seedCatCoin({
      ordinalsAddress,
      valueSats: 3_000,
      extras: { catOffset: 700 },
    });
    const before = await getStockOrdOutput(`${coin.txid}:${coin.vout}`);
    const { bidPsbt } = await buyerBid(
      { txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: before.script_pubkey },
      paymentAddress
    );

    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-row-4b', {
      bidPsbt,
      catId: catIdOfCat21OrdKey(coin.cat.id),
      seller: { txid: coin.txid, vout: coin.vout },
    });

    await expectRefusedAccept(
      popup,
      `Cat #${coin.cat.catNumber} does not sit on the first sat of this coin. A coin like this cannot be traded for now.`
    );
    expectNothingBroadcast(broadcasts);
    await expectUnspent(ordinalsAddress, coin);
  });
});
