import { CAT21_POSTAGE_SATS } from 'ordpool-sdk/core';

import type { Cat21Intent } from '@background/cat21/types';

import { type FundingPreviewState, truncateMiddle } from './cat21-funding-notice.model';

/** One part of what the person pays, in sats. */
interface CostPart {
  label: string;
  sats: number;
  testId: string;
  /** Where the part goes, shown on hover (a tip's address). */
  title?: string;
}

/**
 * The cost line of a confirm dialog (FORM-CONCEPT "Cost line"): what the
 * person pays and the size of the transaction, and behind "Details" each part
 * of the price, the change that comes back and the coin it is paid from.
 */
export interface CostLineModel {
  /** What leaves the coin that pays: the funding coin's value less the change. */
  youPaySats: number;
  vsize: number;
  /** The parts of `youPaySats`; they add up to it. */
  parts: CostPart[];
  /** Change back to the person; not part of what they pay. */
  changeSats: number;
  /** The coin the transaction is paid from. */
  paidFrom: { txid: string; vout: number };
  /**
   * A mint's tip, named in the line itself (not only in Details): a payment
   * to an address the intent names, which an agent may have filled in, so
   * where it goes is read before the click.
   */
  tip: { sats: number; address: string } | null;
}

/**
 * The cost line for a preview, or null while there is none to show: no
 * simulated transaction (still checking, nothing covers, the coin list must be
 * used first), or an action that funds nothing (a listing, an accept).
 *
 * Every number is the SDK simulation's or derived from it. What the person
 * pays is what leaves the funding coin, its value less the change; the parts
 * are the network fee, the price and the tip the intent names, and the sats
 * the cat lives on. For a mint those are the new cat's output, which the SDK
 * creates at `CAT21_POSTAGE_SATS`; for a buy, the seller's cat UTXO value,
 * which the buyer pays the seller with the price (ord's offer: output 1 is the
 * price plus that value) and gets back as the cat's UTXO. When the parts do
 * not add up to what leaves the coin, no line is shown: a wrong number is
 * worse than none.
 */
export function describeCostLine(
  intent: Cat21Intent | undefined,
  state: FundingPreviewState
): CostLineModel | null {
  if (intent == null) return null;
  if (state.status !== 'ready' && state.status !== 'asset-notice') return null;
  const { fundingUtxo, costs } = state;
  if (fundingUtxo == null || costs.vsize == null || costs.feeSats == null) return null;
  const changeSats = costs.changeSats ?? 0;
  const youPaySats = fundingUtxo.value - changeSats;
  const fee: CostPart = {
    label: 'Network fee',
    sats: costs.feeSats,
    testId: 'cat21-cost-part-fee',
  };

  let parts: CostPart[];
  let tip: CostLineModel['tip'] = null;
  if ('bidSats' in intent) {
    if (costs.catSats == null) return null;
    parts = [
      { label: 'Price', sats: intent.bidSats, testId: 'cat21-cost-part-price' },
      {
        label: 'Sats the cat lives on, yours with the cat',
        sats: costs.catSats,
        testId: 'cat21-cost-part-cat',
      },
      fee,
    ];
  } else if ('catId' in intent) {
    if ('priceSats' in intent) return null;
    parts = [fee];
  } else if ('recipient' in intent) {
    const tipSats = intent.tip && intent.tip.value > 0 ? intent.tip.value : 0;
    parts = [
      {
        label: 'Sats the new cat lives on',
        sats: CAT21_POSTAGE_SATS,
        testId: 'cat21-cost-part-cat',
      },
    ];
    if (intent.tip && tipSats > 0) {
      tip = { sats: tipSats, address: intent.tip.address };
      // Where the tip goes, as text (shortened, the full address on hover),
      // so it is read without a hover.
      parts.push({
        label: `Tip to ${truncateMiddle(intent.tip.address)}`,
        sats: tipSats,
        testId: 'cat21-cost-part-tip',
        title: intent.tip.address,
      });
    }
    parts.push(fee);
  } else {
    return null;
  }

  const sum = parts.reduce((total, part) => total + part.sats, 0);
  if (sum !== youPaySats || parts.some(part => part.sats <= 0)) return null;
  return {
    youPaySats,
    vsize: costs.vsize,
    parts,
    changeSats,
    paidFrom: { txid: fundingUtxo.txid, vout: fundingUtxo.vout },
    tip,
  };
}

/** Sats with a thin space between thousands, as the dialog rows show them. */
export function formatCostSats(sats: number): string {
  return `${sats.toLocaleString('en-US').replace(/,/gu, ' ')} sat`;
}

/** An amount in sats with its fiat value in brackets, or sats alone without a price. */
export function formatCostAmount(sats: number, fiat: string | null): string {
  return fiat == null ? formatCostSats(sats) : `${formatCostSats(sats)} (${fiat})`;
}

/**
 * The line of a dialog in which the person pays nothing and is paid: a listing
 * (the price they set) and an accept (what the offer pays them, read from the
 * offer as `acceptOffer` validates it, `acceptProceedsSats`; null while that
 * is unknown or the offer would be refused, and then no line). No size: the
 * buyer builds and pays for the transaction. `catSats` is what the cat's own
 * UTXO holds, which the sale pays back to the seller with the price (ord's
 * offer: output 1 is the price plus that value); null while unknown.
 */
export interface ProceedsLineModel {
  youGetSats: number;
  catSats: number | null;
}

export function describeProceedsLine(
  intent: Cat21Intent | undefined,
  catSats: number | null,
  acceptProceedsSats: number | null
): ProceedsLineModel | null {
  if (intent == null) return null;
  if ('priceSats' in intent) return { youGetSats: intent.priceSats, catSats };
  if ('expectedPriceSats' in intent) {
    return acceptProceedsSats == null ? null : { youGetSats: acceptProceedsSats, catSats };
  }
  return null;
}

/**
 * The approve button's label with the action and its amount (FORM-CONCEPT):
 * what the person pays for a mint, a transfer and a bid, what they get for a
 * listing and an accept. Null while that amount is not known yet; the button
 * then keeps its plain label.
 */
export function approveLabelWithAmount(
  intent: Cat21Intent | undefined,
  costLine: CostLineModel | null,
  proceeds: ProceedsLineModel | null
): string | null {
  if (intent == null) return null;
  if (proceeds != null) {
    if ('priceSats' in intent) return `List for ${formatCostSats(proceeds.youGetSats)}`;
    if ('expectedPriceSats' in intent) return `Accept for ${formatCostSats(proceeds.youGetSats)}`;
  }
  if (costLine == null) return null;
  if ('bidSats' in intent) return `Place bid for ${formatCostSats(costLine.youPaySats)}`;
  if ('catId' in intent) return `Send cat for ${formatCostSats(costLine.youPaySats)}`;
  if ('recipient' in intent) return `Mint for ${formatCostSats(costLine.youPaySats)}`;
  return null;
}

/**
 * Whether a mint's tip holds Approve: a tip pays an address the intent names,
 * and the cost line is where the person reads it before the click. Without the
 * line (no simulated transaction, or numbers that do not add up) the tip is
 * nowhere on screen, so the mint waits.
 */
export function tipHoldsApprove(
  intent: Cat21Intent | undefined,
  costLine: CostLineModel | null
): boolean {
  if (intent == null || !('recipient' in intent) || 'catId' in intent) return false;
  return intent.tip != null && intent.tip.value > 0 && costLine == null;
}

/** The tip as the cost line names it: ", incl. 500 sat tip to bc1qw508…7kv8f3t4". */
export function costLineTipText(tip: { sats: number; address: string }): string {
  return `, incl. ${formatCostSats(tip.sats)} tip to ${truncateMiddle(tip.address)}`;
}
