import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { CAT21_POSTAGE_SATS, type Cat21TransferCatInput, toScureNetwork } from 'ordpool-sdk/core';

import {
  SIGNED_NOT_AS_SHOWN,
  SIGNED_NOT_AS_SHOWN_SENTENCE,
} from '@app/features/cat21-confirmation/cat21-error-copy';
import {
  type FundingPreviewState,
  fundingPreviewFee,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';

import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { toSdkNetwork } from './resolve-cat-funding-utxo';

/**
 * The last comparison before a signature: the transaction against the action
 * the confirm window shows at that moment. The transaction is compared with
 * the window, output by output: recipient, tip, cat, price and seller are read
 * from its own inputs and outputs, every other output is change to the
 * account's payment address, and what the inputs hold beyond the outputs is the
 * network fee, so nothing between the window and the signature can make them
 * something else.
 *
 * The outputs the SDK builds, in this order:
 *   - mint (`buildCat21MintPsbt`): the new cat at `CAT21_POSTAGE_SATS`, the tip
 *     if there is one, the change
 *   - transfer (`buildCat21TransferPsbt`): the cat at the value of its coin,
 *     the change
 *   - bid (`buildCat21BidPsbt`): the cat at the value of its coin, the seller's
 *     payment, the change
 * The change is absent when it is below the dust floor; it is then in the fee.
 */

/**
 * What the window says about the network fee, stated by the caller:
 *   - `person`: a person approves it, so the fee was on the window; null when
 *     there was none, and then nothing is signed
 *   - `agent`: an autonomous request confirms itself without a preview. The
 *     booking before the signature counts the fee of this very transaction
 *     against the limits per action and per day (`ownSpend` in
 *     background-signer.ts)
 *   - `buyer-pays`: a bid to accept, whose fee the buyer's inputs pay
 */
export type ShownFee =
  | { kind: 'person'; sats: number | null }
  | { kind: 'agent' }
  | { kind: 'buyer-pays' };

export function shownFeeOf(action: DeclaredCat21Intent, preview: FundingPreviewState): ShownFee {
  if (action.kind === 'accept_bid') return { kind: 'buyer-pays' };
  if (action.intent.mode === 'autonomous') return { kind: 'agent' };
  return { kind: 'person', sats: fundingPreviewFee(preview) };
}

interface ShownContext {
  networkLabel: 'mainnet' | 'testnet' | 'regtest';
  paymentAddress: string;
  ordinalsAddress: string;
  /** The coin the shown cat sits on; throws while it is not known. */
  resolveCatUtxo(catId: string): Pick<Cat21TransferCatInput, 'txid' | 'vout' | 'value'>;
  fee: ShownFee;
}

/** The part for a developer, then the sentence, which an agent reads in the answer's `detail`. */
function refuse(part: string): never {
  throw new Error(`${SIGNED_NOT_AS_SHOWN}: ${part}. ${SIGNED_NOT_AS_SHOWN_SENTENCE}`);
}

type BtcNetwork = typeof btc.NETWORK;

function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The parts of a transaction both comparisons read, of this account's payment address. */
function readParts(tx: btc.Transaction, network: BtcNetwork, paymentAddress: string) {
  function pays(index: number, address: string): boolean {
    if (index >= tx.outputsLength) return false;
    const script = btc.OutScript.encode(btc.Address(network).decode(address));
    return sameBytes(tx.getOutput(index).script, script);
  }
  function sats(index: number): bigint {
    return tx.getOutput(index).amount ?? refuse(`output ${index} has no amount`);
  }
  /** Every output but the first `named` ones is change to the account's payment address. */
  function assertRestIsChange(named: number) {
    for (let index = named; index < tx.outputsLength; index++) {
      if (!pays(index, paymentAddress)) refuse('change');
    }
  }
  function assertPaysFee(shownSats: number) {
    let fee = 0n;
    for (let index = 0; index < tx.inputsLength; index++) {
      fee += tx.getInput(index).witnessUtxo?.amount ?? refuse(`input ${index} has no value`);
    }
    for (let index = 0; index < tx.outputsLength; index++) fee -= sats(index);
    if (fee !== BigInt(shownSats)) refuse('fee');
  }
  return { pays, sats, assertRestIsChange, assertPaysFee };
}

export function assertSignedAsShown(
  psbt: Uint8Array,
  shown: DeclaredCat21Intent | null,
  context: ShownContext
): void {
  const tx = btc.Transaction.fromPSBT(psbt);
  const network = toScureNetwork(toSdkNetwork(context.networkLabel));
  const { pays, sats, assertRestIsChange, assertPaysFee } = readParts(
    tx,
    network,
    context.paymentAddress
  );

  function spendsFirst(coin: { txid: string; vout: number }): boolean {
    const { txid, index } = tx.getInput(0);
    const spent = txid && Array.from(txid, byte => byte.toString(16).padStart(2, '0')).join('');
    return spent === coin.txid && index === coin.vout;
  }
  function catCoinSats(): bigint {
    const coin = tx.getInput(0).witnessUtxo ?? refuse('the coin of the cat has no value');
    return coin.amount;
  }
  /** What output 1 pays the seller beside the value of the seller's own coin. */
  function price(): bigint {
    return sats(1) - catCoinSats();
  }

  /** Output 0 carries the cat, on exactly these sats. */
  function assertCatOn(value: number) {
    if (sats(0) !== BigInt(value)) refuse('value');
  }
  /** For an action whose fee this account pays. */
  function assertFee() {
    const { fee: shownFee } = context;
    if (shownFee.kind === 'agent' && shown?.intent.mode === 'autonomous') return;
    if (shownFee.kind !== 'person' || shownFee.sats === null) return refuse('no fee is shown');
    assertPaysFee(shownFee.sats);
  }

  switch (shown?.kind) {
    case 'mint': {
      const { recipient, tip } = shown.intent;
      if (!pays(0, recipient)) refuse('recipient');
      assertCatOn(CAT21_POSTAGE_SATS);
      const isTipped = tip !== undefined && tip.value !== 0;
      if (isTipped && !(pays(1, tip.address) && sats(1) === BigInt(tip.value))) refuse('tip');
      assertRestIsChange(isTipped ? 2 : 1);
      assertFee();
      return;
    }
    case 'transfer': {
      const coin = context.resolveCatUtxo(shown.intent.catId);
      if (!spendsFirst(coin)) refuse('cat');
      if (!pays(0, shown.intent.recipient)) refuse('recipient');
      assertCatOn(coin.value);
      assertRestIsChange(1);
      assertFee();
      return;
    }
    case 'place_bid': {
      const coin = context.resolveCatUtxo(shown.intent.catId);
      if (!spendsFirst(coin)) refuse('cat');
      if (!pays(0, context.ordinalsAddress)) refuse('recipient');
      if (!pays(1, shown.intent.sellerPaymentAddress)) refuse('seller');
      // The price counts from the value of the cat's coin, which is the one the wallet knows.
      if (catCoinSats() !== BigInt(coin.value)) refuse('value of the cat');
      if (price() !== BigInt(shown.intent.bidSats)) refuse('price');
      assertCatOn(coin.value);
      assertRestIsChange(2);
      assertFee();
      return;
    }
    // The buyer built this transaction. The seller gives input 0 alone, and its
    // whole value comes back in output 1 with the price, so every other output
    // and the fee are paid by the buyer's inputs.
    case 'accept_bid':
      if (!spendsFirst(shown.intent.expectedSellerUtxo)) refuse('cat');
      if (!pays(1, context.paymentAddress)) refuse('seller');
      // The window shows the price the bid pays, which may be above the one asked for.
      if (price() < BigInt(shown.intent.expectedPriceSats)) refuse('price');
      return;
    default:
      return refuse('no transaction is shown');
  }
}

/** What the review page of a plain send shows. */
interface ShownPayment {
  recipient: string;
  /** The typed amount in sats; null for "send max", which pays everything but the fee. */
  amountSats: number | null;
  feeSats: number;
  /** Where the change goes: this account's payment address. */
  paymentAddress: string;
  network: BtcNetwork;
}

function isSameTransaction(signed: btc.Transaction, unsigned: btc.Transaction) {
  return sameBytes(signed.unsignedTx, unsigned.unsignedTx);
}

/**
 * The same for a plain send, before it leaves the wallet: the signed transaction is the one
 * that was signed from `psbt`, whose inputs name their values, and that one is what the
 * page shows. The payment stands first; what follows is change.
 */
export function assertPaymentAsShown(
  signed: { tx: string; psbt: string },
  shown: ShownPayment
): void {
  const tx = btc.Transaction.fromPSBT(hexToBytes(signed.psbt));
  if (!isSameTransaction(btc.Transaction.fromRaw(hexToBytes(signed.tx)), tx)) {
    refuse('transaction');
  }
  const { pays, sats, assertRestIsChange, assertPaysFee } = readParts(
    tx,
    shown.network,
    shown.paymentAddress
  );
  if (!pays(0, shown.recipient)) refuse('recipient');
  if (shown.amountSats === null) {
    if (tx.outputsLength !== 1) refuse('change');
  } else {
    if (sats(0) !== BigInt(shown.amountSats)) refuse('amount');
    assertRestIsChange(1);
  }
  assertPaysFee(shown.feeSats);
}

/** The same for an ask, which is published instead of signed as a transaction. */
export function assertAskAsShown(
  ask: { catId: string; priceSats: number; paymentAddress: string },
  shown: DeclaredCat21Intent | null
): void {
  if (shown?.kind !== 'create_ask') return refuse('no ask is shown');
  if (ask.catId !== shown.intent.catId) refuse('cat');
  if (ask.priceSats !== shown.intent.priceSats) refuse('price');
  if (ask.paymentAddress !== shown.intent.paymentAddress) refuse('seller');
}
