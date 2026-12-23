import * as btc from '@scure/btc-signer';
import { type Cat21TransferCatInput, toScureNetwork } from 'ordpool-sdk/core';

import { SIGNED_NOT_AS_SHOWN } from '@app/features/cat21-confirmation/cat21-error-copy';

import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { toSdkNetwork } from './resolve-cat-funding-utxo';

/**
 * The last comparison before a signature: the transaction against the action
 * the confirm window shows at that moment. Recipient, tip, cat, price and
 * seller are read from the transaction's own inputs and outputs, so nothing
 * between the window and the signature can make them something else.
 */

interface ShownContext {
  networkLabel: 'mainnet' | 'testnet' | 'regtest';
  paymentAddress: string;
  ordinalsAddress: string;
  /** The coin the shown cat sits on; throws while it is not known. */
  resolveCatUtxo(catId: string): Pick<Cat21TransferCatInput, 'txid' | 'vout'>;
}

function refuse(part: string): never {
  throw new Error(`${SIGNED_NOT_AS_SHOWN}: ${part}`);
}

function sameScript(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function assertSignedAsShown(
  psbt: Uint8Array,
  shown: DeclaredCat21Intent | null,
  context: ShownContext
): void {
  const tx = btc.Transaction.fromPSBT(psbt);
  const network = toScureNetwork(toSdkNetwork(context.networkLabel));

  function pays(index: number, address: string): boolean {
    if (index >= tx.outputsLength) return false;
    const script = btc.OutScript.encode(btc.Address(network).decode(address));
    return sameScript(tx.getOutput(index).script, script);
  }
  function sats(index: number): bigint {
    return tx.getOutput(index).amount ?? refuse(`output ${index} has no amount`);
  }
  function spendsFirst(coin: { txid: string; vout: number }): boolean {
    const { txid, index } = tx.getInput(0);
    const spent = txid && Array.from(txid, byte => byte.toString(16).padStart(2, '0')).join('');
    return spent === coin.txid && index === coin.vout;
  }
  /** What output 1 pays the seller beside the value of the seller's own coin. */
  function price(): bigint {
    const coin = tx.getInput(0).witnessUtxo ?? refuse('the coin of the cat has no value');
    return sats(1) - coin.amount;
  }

  switch (shown?.kind) {
    case 'mint': {
      const { recipient, tip } = shown.intent;
      if (!pays(0, recipient)) refuse('recipient');
      if (!tip || tip.value === 0) return;
      for (let index = 1; index < tx.outputsLength; index++) {
        if (pays(index, tip.address) && sats(index) === BigInt(tip.value)) return;
      }
      return refuse('tip');
    }
    case 'transfer':
      if (!spendsFirst(context.resolveCatUtxo(shown.intent.catId))) refuse('cat');
      if (!pays(0, shown.intent.recipient)) refuse('recipient');
      return;
    case 'place_bid':
      if (!spendsFirst(context.resolveCatUtxo(shown.intent.catId))) refuse('cat');
      if (!pays(0, context.ordinalsAddress)) refuse('recipient');
      if (!pays(1, shown.intent.sellerPaymentAddress)) refuse('seller');
      if (price() !== BigInt(shown.intent.bidSats)) refuse('price');
      return;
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
