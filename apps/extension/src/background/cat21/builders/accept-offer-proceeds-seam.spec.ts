import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { LEDGER_LABELS, formatSatAmount } from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import {
  describeProceedsLine,
  proceedsLedger,
} from '@app/features/cat21-confirmation/cat21-cost-line.model';

import type { Cat21AcceptOfferIntent } from '../types';
import { validateAcceptOffer } from './accept-offer-validator';
import { validateBuyOfferPsbtWithSdk } from './validate-buy-offer-psbt';

/**
 * SEAM test, load-bearing (do not delete as redundant with the stubbed
 * validator specs): the seller's proceeds line for an offer whose output 0
 * differs from the seller's coin, through the wallet's `validateAcceptOffer`
 * wired to the REAL SDK `validateCat21BuyOfferPsbt` and the SDK's
 * `buildProceedsLedger` behind `describeProceedsLine`.
 *
 * Output 0 is where the cat lands for the buyer and only has to clear the
 * buyer address's dust floor; output 1 pays the seller the price plus the
 * value of the coin the cat sat on. "Cat's sats back to you" is that coin's
 * value, so an offer landing the cat on 400 sats from a 546-sat coin shows
 * 546, never 400.
 */

const SELLER_PAYMENT = btc.p2wpkh(
  hex.decode('030000000000000000000000000000000000000000000000000000000000000003'),
  btc.NETWORK
);
const BUYER = btc.p2wpkh(
  hex.decode('020000000000000000000000000000000000000000000000000000000000000002'),
  btc.NETWORK
);
const SELLER_CAT = { txid: 'fe'.repeat(32), vout: 0 };
const SELLER_COIN_SATS = 546n;
const CAT_LANDING_SATS = 400n;
const PRICE_SATS = 100_000;

function addressOf(payment: { address?: string }): string {
  if (!payment.address) throw new Error('btc-signer returned no address');
  return payment.address;
}

/**
 * An ord-style buy offer whose output 0 holds less than the seller's coin:
 * input 0 the seller's (unsigned) 546-sat cat coin, input 1 the buyer's
 * funding coin, finalised; output 0 the cat to the buyer on 400 sats, output 1
 * the price plus the seller coin's 546 to the seller.
 */
function buyOffer(): Uint8Array {
  const tx = new btc.Transaction({ lockTime: 21, allowUnknownInputs: true });
  tx.addInput({
    txid: SELLER_CAT.txid,
    index: SELLER_CAT.vout,
    witnessUtxo: { script: SELLER_PAYMENT.script, amount: SELLER_COIN_SATS },
  });
  tx.addInput({
    txid: 'ab'.repeat(32),
    index: 1,
    witnessUtxo: { script: BUYER.script, amount: 200_000n },
  });
  tx.addOutputAddress(addressOf(BUYER), CAT_LANDING_SATS, btc.NETWORK);
  tx.addOutputAddress(
    addressOf(SELLER_PAYMENT),
    BigInt(PRICE_SATS) + SELLER_COIN_SATS,
    btc.NETWORK
  );
  // The buyer's finalised input, set last: a finalised input freezes the outputs.
  tx.updateInput(1, {
    finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
  });
  return tx.toPSBT();
}

const intent: Cat21AcceptOfferIntent = {
  offerPsbt: hex.encode(buyOffer()),
  expectedCatId: `${'fe'.repeat(32)}i0`,
  expectedInscriptionIds: [`${'fe'.repeat(32)}i0`],
  expectedPriceSats: PRICE_SATS,
  expectedSellerUtxo: SELLER_CAT,
};

function validate() {
  return validateAcceptOffer(
    {
      intent,
      psbtBytes: buyOffer(),
      expectedSellerPaymentAddress: addressOf(SELLER_PAYMENT),
      network: 'mainnet',
    },
    // The production adapter (use-cat21-rpc-deps.ts wires the same function).
    validateBuyOfferPsbtWithSdk
  );
}

describe('accept-offer seam: the cat sats back are the seller coin (real SDK validator)', () => {
  it('reads output 0 and the seller input apart', () => {
    const result = validate();
    if (!result.ok) throw new Error(`the offer was refused: ${result.reason}`);
    expect([result.pricePaidSats, result.postageSats, result.sellerInputValueSats]).toEqual([
      PRICE_SATS,
      400,
      546,
    ]);
  });

  it("shows the price and the seller coin's 546 as the cat's sats back, not output 0's 400", () => {
    const result = validate();
    if (!result.ok) throw new Error(`the offer was refused: ${result.reason}`);
    const model = describeProceedsLine(intent, null, {
      pricePaidSats: result.pricePaidSats,
      sellerInputValueSats: result.sellerInputValueSats,
    });
    if (model == null) throw new Error('an accepted offer has a proceeds line');
    expect(model.totalSats).toBe(PRICE_SATS);
    expect(
      proceedsLedger(model, () => null).rows.map(row => [row.label, row.sat, row.testId])
    ).toEqual([
      [LEDGER_LABELS.price, formatSatAmount(PRICE_SATS), 'cat21-proceeds-price'],
      [LEDGER_LABELS.catSatsBack, formatSatAmount(546), 'cat21-proceeds-cat-sats'],
    ]);
  });
});
