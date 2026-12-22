import { CAT21_POSTAGE_SATS } from 'ordpool-sdk/core';

import type { Cat21MintIntent, Cat21PlaceBidIntent, Cat21TransferIntent } from './types';

/**
 * What an action spends against the limits: the sats of the account's own
 * coins that do not come back to its payment address. The check before the
 * click, the click's policy gate and the booking before the signature all
 * count with `spendSats`: the first two on what the action pays, the booking
 * on the built transaction.
 */

/** One output: where it goes, as an address or as a script, and its sats. */
interface SpendOutput {
  to: string;
  sats: number;
}

/** The sats of `outputs` that go to `payment`, named the way the outputs are. */
export function sentBackSats(outputs: readonly SpendOutput[], payment: string): number {
  // An address in capitals is the same address (BIP-173); hex is lower case.
  return outputs
    .filter(({ to }) => payment !== '' && to.toLowerCase() === payment.toLowerCase())
    .reduce((sum, { sats }) => sum + sats, 0);
}

/** The account's own sats less what `payment` gets back; an action that earns spends 0. */
export function spendSats(
  ownSats: number,
  outputs: readonly SpendOutput[],
  payment: string
): number {
  return Math.max(0, ownSats - sentBackSats(outputs, payment));
}

/**
 * The intent's side of `spendSats`. `paidSats` is what leaves the funding coin
 * less its change, network fee included; null while no transaction is
 * simulated, which leaves the fee out.
 */
function paidSpendSats(
  outputs: readonly SpendOutput[],
  payment: string,
  paidSats: number | null
): number {
  const paidByOutputs = outputs.reduce((sum, { sats }) => sum + sats, 0);
  return spendSats(paidSats ?? paidByOutputs, outputs, payment);
}

/** A mint pays the new cat's postage and the tip. */
export function mintSpendSats(
  intent: Cat21MintIntent,
  payment: string,
  paidSats: number | null
): number {
  const { recipient, tip } = intent;
  const outputs = [{ to: recipient, sats: CAT21_POSTAGE_SATS }];
  if (tip) outputs.push({ to: tip.address, sats: tip.value });
  return paidSpendSats(outputs, payment, paidSats);
}

/** A transfer moves the whole cat coin to the recipient; the funding coin pays the fee. */
export function transferSpendSats(
  intent: Cat21TransferIntent,
  catSats: number,
  payment: string,
  paidSats: number | null
): number {
  const outputs = [{ to: intent.recipient, sats: catSats }];
  return spendSats(catSats + (paidSats ?? 0), outputs, payment);
}

/**
 * A bid pays the price and gives the seller the sats of the cat's coin, which
 * the buyer gets at the ordinals address. `catSats` is 0 where only the
 * intent is known, so the price alone counts there.
 */
export function bidSpendSats(
  intent: Cat21PlaceBidIntent,
  catSats: number,
  payment: string,
  paidSats: number | null
): number {
  const outputs = [{ to: intent.sellerPaymentAddress, sats: intent.bidSats + catSats }];
  return paidSpendSats(outputs, payment, paidSats);
}
