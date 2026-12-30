import {
  CAT21_POSTAGE_SATS,
  type FiatRate,
  LEDGER_LABELS,
  type ProceedsLedger,
  buildProceedsLedger,
  formatFiatAmount,
  formatSatAmount,
} from 'ordpool-sdk/core';

import type { Money } from '@leather.io/models';

import type { AcceptBidProceeds } from '@background/cat21/cat21-rpc.service';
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
 * of the price, then the change that comes back or, with no change output,
 * the leftover the miners keep, and the coin it is paid from.
 */
export interface CostLineModel {
  /** What leaves the coin that pays: the funding coin's value less the change. */
  youPaySats: number;
  vsize: number;
  /** The parts of `youPaySats`; they add up to it. */
  parts: CostPart[];
  /** Change back to the person; not part of what they pay. */
  changeSats: number;
  /**
   * With no change output, what the network fee pays the miners beyond the
   * rate at the size built (the remainder that could not come back as
   * change): the SDK simulation's `absorbedSubDustSats` for the coin spent,
   * already inside the network fee. Null when the simulation reports none.
   */
  leftoverSats: number | null;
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
 * used first), or an action that funds nothing (an ask, an accept).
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
    label: LEDGER_LABELS.networkFee,
    sats: costs.feeSats,
    testId: 'cat21-cost-part-fee',
  };

  let parts: CostPart[];
  let tip: CostLineModel['tip'] = null;
  if ('bidSats' in intent) {
    if (costs.catSats == null) return null;
    parts = [
      { label: LEDGER_LABELS.price, sats: intent.bidSats, testId: 'cat21-cost-part-price' },
      {
        label: LEDGER_LABELS.newAsset('cat'),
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
        label: LEDGER_LABELS.newAsset('cat'),
        sats: CAT21_POSTAGE_SATS,
        testId: 'cat21-cost-part-cat',
      },
    ];
    if (intent.tip && tipSats > 0) {
      tip = { sats: tipSats, address: intent.tip.address };
      // Where the tip goes, as text (shortened, the full address on hover),
      // so it is read without a hover.
      parts.push({
        label: LEDGER_LABELS.tipTo(intent.tip.address),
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
    leftoverSats: costs.absorbedSubDustSats,
    paidFrom: { txid: fundingUtxo.txid, vout: fundingUtxo.vout },
    tip,
  };
}

/** One row of a Details table: its label, its sats and their fiat value. */
export interface LedgerRow {
  label: string;
  sat: string;
  /** Null when the table shows no fiat (no price). */
  fiat: string | null;
  testId: string;
  /** Where the row's sats go, shown on hover (a tip's address). */
  title?: string;
  /**
   * A sub-row of the row above it, part of its amount, not a row that adds to
   * the total (the leftover under the network fee).
   */
  sub: boolean;
}

interface LedgerEntry {
  label: string;
  sats: number;
  testId: string;
  title?: string;
  sub?: boolean;
}

/**
 * A Details table (FORM-CONCEPT "Cost line"): each entry as a row with its
 * sats and, with a price, their fiat value. Without a price no row shows a
 * fiat value, rather than one that is stale or zero.
 */
function ledger(
  entries: LedgerEntry[],
  fiat: (sats: number) => string | null,
  totalSats: number
): { rows: LedgerRow[]; showFiat: boolean } {
  const showFiat = fiat(totalSats) != null;
  return {
    showFiat,
    rows: entries.map(entry => ({
      label: entry.label,
      sat: formatSatAmount(entry.sats),
      fiat: showFiat ? fiat(entry.sats) : null,
      testId: entry.testId,
      title: entry.title,
      sub: entry.sub ?? false,
    })),
  };
}

/**
 * The Details table under the cost line: one row per part, then what happens
 * to the rest of the coin. Change comes back as "Change back to you"; with no
 * change output, what the fee pays beyond the rate is "Leftover to the
 * miners", a sub-row directly under the network fee, which already contains
 * it (FORM-CONCEPT "Cost line"), so the main rows still add up to what the
 * person pays; with neither there is no such row. The network fee is always
 * the last part, so the sub-row follows it. "Paid from" follows as its own
 * row.
 */
export function costLedger(
  model: CostLineModel,
  fiat: (sats: number) => string | null
): { rows: LedgerRow[]; showFiat: boolean } {
  const entries: LedgerEntry[] = [...model.parts];
  if (model.changeSats > 0) {
    entries.push({
      label: LEDGER_LABELS.change,
      sats: model.changeSats,
      testId: 'cat21-cost-part-change',
    });
  } else if (model.leftoverSats != null && model.leftoverSats > 0) {
    entries.push({
      label: LEDGER_LABELS.leftoverToMiners,
      sats: model.leftoverSats,
      testId: 'cat21-cost-part-leftover',
      sub: true,
    });
  }
  return ledger(entries, fiat, model.youPaySats);
}

/** A proceeds row's test id by the SDK label it carries, by position for any other. */
function proceedsRowTestId(label: string, index: number): string {
  if (label === LEDGER_LABELS.price) return 'cat21-proceeds-price';
  if (label === LEDGER_LABELS.catSatsBack) return 'cat21-proceeds-cat-sats';
  return `cat21-proceeds-row-${index}`;
}

/**
 * The Details table of an ask or an accept: the SDK's rows, the price and
 * then the cat's sats that come back with it (`back`, not part of the total).
 */
export function proceedsLedger(
  model: ProceedsLineModel,
  fiat: (sats: number) => string | null
): { rows: LedgerRow[]; showFiat: boolean } {
  const entries: LedgerEntry[] = model.rows.map((row, index) => ({
    label: row.label,
    sats: row.sats,
    testId: proceedsRowTestId(row.label, index),
  }));
  return ledger(entries, fiat, model.totalSats);
}

/**
 * The fiat value of a sat amount at the wallet's BTC price, formatted by the
 * SDK. The price hook hands over a `Money` in the currency's fractional unit
 * (cents for USD), so it is shifted by its decimals to a price per BTC first.
 * Without a price (null, or a price that is not above zero) there is none.
 */
export function fiatAtPrice(price: Money | null): (sats: number) => string | null {
  const fiat = fiatRateOf(price);
  if (!fiat) return () => null;
  return sats => formatFiatAmount(sats, fiat.rate, fiat);
}

/** The price of one BTC as the SDK's coin cards take it, by the same rule. */
export function fiatRateOf(price: Money | null): FiatRate | null {
  if (!price) return null;
  const rate = price.amount.shiftedBy(-price.decimals).toNumber();
  return rate > 0 ? { rate, currency: price.symbol } : null;
}

/** An amount in sats with its fiat value in brackets, or sats alone without a price. */
export function formatCostAmount(sats: number, fiat: string | null): string {
  return fiat == null ? formatSatAmount(sats) : `${formatSatAmount(sats)} (${fiat})`;
}

/**
 * The line of a dialog in which the person pays nothing and is paid, a
 * ask or an accept: the SDK's `buildProceedsLedger`, so the wallet shows
 * the same total and rows as cat21.space. No size: the buyer builds and pays
 * for the transaction.
 */
export type ProceedsLineModel = ProceedsLedger;

/**
 * An ask: the price set, and the cat's own coin as the seller input of the
 * sale (`catValueSats`, the value the ask is built on); no line while
 * that value is unknown. An accept: the bid as validated, its seller input
 * read from the bid itself; no line while unknown or when the bid would be
 * refused.
 */
export function describeProceedsLine(
  intent: Cat21Intent | undefined,
  catValueSats: number | null,
  acceptBid: AcceptBidProceeds | null
): ProceedsLineModel | null {
  if (intent == null) return null;
  if ('priceSats' in intent) {
    return catValueSats == null
      ? null
      : buildProceedsLedger({
          pricePaidSats: intent.priceSats,
          sellerInputValueSats: catValueSats,
        });
  }
  if ('expectedPriceSats' in intent) {
    return acceptBid == null ? null : buildProceedsLedger(acceptBid);
  }
  return null;
}

/**
 * The approve button's label with the action and its amount (FORM-CONCEPT):
 * what the person pays for a mint, a transfer and a bid, what they receive for
 * an ask and an accept. Null while that amount is not known yet; the button
 * then keeps its plain label.
 */
export function approveLabelWithAmount(
  intent: Cat21Intent | undefined,
  costLine: CostLineModel | null,
  proceeds: ProceedsLineModel | null
): string | null {
  if (intent == null) return null;
  if (proceeds != null) {
    if ('priceSats' in intent) return `List for ${formatSatAmount(proceeds.totalSats)}`;
    if ('expectedPriceSats' in intent) return `Accept for ${formatSatAmount(proceeds.totalSats)}`;
  }
  if (costLine == null) return null;
  if ('bidSats' in intent) return `Place bid for ${formatSatAmount(costLine.youPaySats)}`;
  if ('catId' in intent) return `Send cat for ${formatSatAmount(costLine.youPaySats)}`;
  if ('recipient' in intent) return `Mint for ${formatSatAmount(costLine.youPaySats)}`;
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
  return `, incl. ${formatSatAmount(tip.sats)} tip to ${truncateMiddle(tip.address)}`;
}
