import * as secp from '@noble/secp256k1';
import { type BrowserContext, type Page, expect } from '@playwright/test';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  KnownOrdinalWalletType,
  Network,
  buildCat21BidPsbt,
  formatRunePile,
} from 'ordpool-sdk/core';
import {
  type SeededCatCoin,
  type StockOrdOutput,
  getStockOrdOutput,
  seedCatCoin,
  waitForCat21OrdSatpoint,
} from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import {
  type BroadcastCapture,
  approveUntilBroadcast,
  fundAddress,
  getAddressUtxos,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  openCat21RequestPopup,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitForUtxoAt,
  waitOrdStockIndexed,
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
 * extra on output 0, at the incoming coin's value, and the seller is paid.
 * Row 4c: the bid points at a coin with no cat: the SDK's sentence, no box,
 * Approve held, nothing broadcast, the coin unspent.
 *
 * Rows 3b (an inscription away from the cat's sat), 4a (a name given twice)
 * and 4b (a cat away from the coin's first sat) are in
 * `cat21-accept-hard-cases.spec.tsx` or marked below: the SDK's accept rule
 * refuses an item away from offset 0 outright.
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
  fundAddress(buyerAddress, 0.01);
  await waitElectrsSynced();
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
    ([name, pile]) => `${name} ${formatRunePile(pile)}`
  );
}

/** Nothing has been broadcast so far. */
function expectNothingBroadcast(broadcasts: BroadcastCapture) {
  expect(broadcasts.txids).toHaveLength(0);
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
      items.map(item => `I know that ${item} goes to the buyer (${buyerAddress}).`)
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
    await waitElectrsSynced();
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

  // ord's accept rule, as the SDK implements it (`acceptCheck`), refuses an
  // item away from offset 0 outright (`offset-not-zero`), so the box the
  // matrix asks for here does not exist: the dialog shows the SDK's
  // "does not sit on the first sat" sentence instead (row 4b's DOM spec).
  test.fixme(
    'row 3b: the seller’s cat coin carries an inscription away from the cat’s sat (the SDK refuses it outright)',
    () => undefined
  );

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
    // A plain coin at the seller's ordinals address: no cat and no inscription.
    fundAddress(ordinalsAddress, 0.00002);
    mine(1);
    await waitElectrsSynced();
    const plain = await waitForUtxoAt(ordinalsAddress, 2_000);
    await waitOrdStockIndexed(plain.txid, plain.vout);
    const funding = await getEsploraTx(plain.txid);
    const script = funding.vout[plain.vout]?.scriptpubkey;
    if (!script) throw new Error('the plain coin has no script');
    const { bidPsbt } = await buyerBid(
      { txid: plain.txid, vout: plain.vout, value: plain.value, scriptPubKey: script },
      paymentAddress
    );

    // The bid names a cat the coin does not carry.
    const popup = await openAccept(context, page, extensionId, 'e2e-matrix-row-4c', {
      bidPsbt,
      catId: 'c4'.repeat(32),
      seller: { txid: plain.txid, vout: plain.vout },
    });

    // The text: the SDK's sentence for a coin with nothing on it.
    await expect(popup.getByTestId('cat21-cat-unit-refused')).toContainText(
      'This coin carries no cat and no inscription.'
    );
    // No box, and Approve held under its refused label.
    await expect(popup.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
    const approve = popup.getByTestId('cat21-confirmation-approve');
    await expect(approve).toHaveText('Can’t accept this coin');
    await expect(approve).toBeDisabled();
    // A click on the held button sends nothing, and the coin stays where it is.
    await approve.dispatchEvent('click');
    expectNothingBroadcast(broadcasts);
    const utxos = await getAddressUtxos(ordinalsAddress);
    expect(utxos.map(u => `${u.txid}:${u.vout}`)).toContain(`${plain.txid}:${plain.vout}`);
  });
});
