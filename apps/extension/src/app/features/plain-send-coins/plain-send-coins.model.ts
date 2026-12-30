import {
  type CoinLinkFor,
  type FundingNoticePick,
  type KeptOutCoinView,
  type UtxoAssetDetail,
  classificationAssets,
  classificationVerdict,
  coinAssetLines,
  keptOutCoinView,
  namesAssets,
} from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

import { heldCoinsText } from '@shared/cat21/spent-coin-refusals';
import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { textOfShown } from '@app/features/shown-fee/text-of-shown';

import { notEnoughText } from './not-enough-text';
import type {
  CoinScan,
  ContentCheck,
  KeptOutCoins,
  PlainSendCoins,
  SignedInputContent,
} from './plain-send-coins.types';

/** `<txid>:<vout>`, the key a coin's scan is cached under. */
export function coinOutpoint(coin: { txid: string; vout: number }): string {
  return `${coin.txid}:${coin.vout}`;
}

/**
 * A taproot address (witness v1, bech32m: `bc1p`, `tb1p`, `bcrt1p`). The
 * ordinals address is one; a plain send never chooses a coin on it.
 */
export function isTaprootAddress(address: string): boolean {
  return /^(bc|tb|bcrt)1p/u.test(address.toLowerCase());
}

/** Why a has-assets answer that names nothing counts as unknown content. */
const assetsNotNamed = 'The scan found assets it could not name.';

/** One coin's scan answer as what the send may do with it. */
type CoinVerdict =
  | { kind: 'clean' }
  | { kind: 'assets'; assets: NonNullable<ReturnType<typeof classificationAssets>> }
  | { kind: 'unknown'; reason: string; pick: FundingNoticePick }
  | { kind: 'scanning' };

/**
 * Clean only on a scan that answered clean. A has-assets answer whose detail
 * names nothing is unknown (the SDK's `namesAssets` rule: a notice that cannot
 * say what is on the coin informs nobody). A partial scan (`incomplete`: assets
 * found, the rest of the coin unchecked) keeps what it found, so the line names
 * it and says the rest could not be checked.
 */
export function coinVerdict(scan: CoinScan): CoinVerdict {
  if (scan.state === 'scanning') return { kind: 'scanning' };
  if (scan.state === 'failed') {
    return { kind: 'unknown', reason: scan.reason, pick: { bucket: 'failed' } };
  }
  if (classificationVerdict(scan.classification) === 'clean') return { kind: 'clean' };
  const assets = classificationAssets(scan.classification);
  if (assets && (namesAssets(assets) || foundSomething(assets))) return { kind: 'assets', assets };
  return { kind: 'unknown', reason: assetsNotNamed, pick: { bucket: 'assets', assets } };
}

/** A partial scan that found something to name (`incomplete`, with asset lines). */
function foundSomething(assets: UtxoAssetDetail): boolean {
  return assets.incomplete && coinAssetLines(assets).length > 0;
}

interface PlanPlainSendCoinsArgs {
  /** The payment descriptor's coin set read, `CoinSetState['state']`. */
  coinSet: 'loading' | 'unknown' | 'known';
  /** The payment descriptor's `available` coins. */
  coins: OwnedUtxo[];
  /**
   * The payment descriptor's coins the cat probe could not check
   * (`UtxoTotals.unchecked`): never spendable, always named before the CTA.
   */
  unchecked: { utxo: OwnedUtxo; cause: string }[];
  contentCheck: ContentCheck;
  /** The coin's scan; read only when `contentCheck` is `checked`. */
  scanOf(coin: OwnedUtxo): CoinScan;
}

/**
 * What a plain send may spend (HQ "Never let a user spend an asset to the
 * miners by accident"): every plain-send surface reads `spendable` and
 * nothing else.
 *
 * - A taproot coin is never spendable, on any network.
 * - `checked`: a payment coin is spendable only once its scan answered clean;
 *   an asset coin, a coin of unknown content and a coin still scanning are
 *   kept out (fail closed).
 * - `not-checkable`: every payment coin is spendable, unchecked; the screens
 *   say so before the CTA.
 * - A coin the cat probe could not check is kept out as unknown content, with
 *   the probe's cause, on every network.
 * - A coin set that is loading or could not be read spends nothing.
 */
export function planPlainSendCoins({
  coinSet,
  coins,
  unchecked,
  contentCheck,
  scanOf,
}: PlanPlainSendCoinsArgs): PlainSendCoins {
  const keptOut: KeptOutCoins = { assets: [], unknown: [], scanning: [] };
  if (coinSet !== 'known') {
    return {
      status: coinSet === 'loading' ? 'checking' : 'coins-unknown',
      contentCheck,
      spendable: [],
      keptOut,
      unchecked: [],
    };
  }
  const uncheckedPayment = unchecked
    .filter(({ utxo }) => !isTaprootAddress(utxo.address))
    .map(({ utxo, cause }) => ({ coin: utxo, cause }));
  for (const { coin, cause } of uncheckedPayment) {
    keptOut.unknown.push({ coin, reason: cause, pick: { bucket: 'failed' } });
  }
  const paymentCoins = coins.filter(coin => !isTaprootAddress(coin.address));
  if (contentCheck === 'not-checkable') {
    return {
      status: 'ready',
      contentCheck,
      spendable: paymentCoins,
      keptOut,
      unchecked: uncheckedPayment,
    };
  }
  const spendable: OwnedUtxo[] = [];
  for (const coin of paymentCoins) {
    const verdict = coinVerdict(scanOf(coin));
    if (verdict.kind === 'clean') spendable.push(coin);
    if (verdict.kind === 'assets') keptOut.assets.push({ coin, assets: verdict.assets });
    if (verdict.kind === 'unknown') {
      keptOut.unknown.push({ coin, reason: verdict.reason, pick: verdict.pick });
    }
    if (verdict.kind === 'scanning') keptOut.scanning.push(coin);
  }
  return {
    status: keptOut.scanning.length > 0 ? 'checking' : 'ready',
    contentCheck,
    spendable,
    keptOut,
    unchecked: uncheckedPayment,
  };
}

/** The total of the spendable coins in sats. */
export function spendableSats(coins: PlainSendCoins): number {
  return coins.spendable.reduce((sum, coin) => sum + coin.value, 0);
}

/**
 * What a plain send can pay from, as the screens show it: the spendable
 * coins' total once the coins are settled (on a network without indexes, the
 * unchecked coins' total), null while they are checked or could not be read,
 * when the total is not known.
 */
export function plainSendAvailableSats(coins: PlainSendCoins): number | null {
  return coins.status === 'ready' ? spendableSats(coins) : null;
}

/** The CTA while the coins are not settled: held, with why. */
export function plainSendCta(coins: PlainSendCoins): { held: boolean; label: string | null } {
  if (coins.status === 'checking') return { held: true, label: 'Checking your coins…' };
  if (coins.status === 'coins-unknown') return { held: true, label: null };
  return { held: false, label: null };
}

/** A send's coins, and how a transaction of this wallet holds others that would pay. */
type CoinsAndUse = PlainSendCoins & { held: HeldAs | null };

/** The send form's CTA: held too while no coin pays for a send, with why. */
export function plainSendFormCta(coins: CoinsAndUse): { held: boolean; label: string | null } {
  const cta = plainSendCta(coins);
  if (cta.held || spendableSats(coins) > 0) return cta;
  if (!coins.held) return { held: true, label: 'No bitcoin to spend' };
  const isCertain = coins.held === 'sent';
  return { held: true, label: `Your coins ${isCertain ? 'are' : 'may be'} in use` };
}

/** What a send says of the coins it leaves out because a transaction holds them, or null. */
export function heldCoinsLine(coins: CoinsAndUse): string | null {
  if (!coins.held) return null;
  // With nothing else to spend, when to try again.
  if (coins.status === 'ready' && spendableSats(coins) === 0) return notEnoughText(coins.held, '');
  return `${heldCoinsText(coins.held)} This send leaves them out.`;
}

/** What the kept-out line says, before the CTA. */
interface KeptOutView {
  /**
   * One entry per kept-out coin, in the SDK's words (`keptOutCoinView`): why
   * it is kept out, and the lines of what it carries.
   */
  coins: KeptOutCoinView[];
  /** Coins whose scan failed or named nothing: Retry scans them again. */
  unknownCount: number;
  /** On a network without indexes: the coins are spent unchecked. */
  notCheckable: boolean;
}

/** The kept-out line's content, or null when there is nothing to say. */
export function keptOutView(coins: PlainSendCoins, linkFor: CoinLinkFor): KeptOutView | null {
  const picks: FundingNoticePick[] = [
    ...coins.keptOut.assets.map(({ assets }): FundingNoticePick => ({ bucket: 'assets', assets })),
    ...coins.keptOut.unknown.map(({ pick }) => pick),
  ];
  const views = picks.flatMap(pick => keptOutCoinView(pick, { linkFor }) ?? []);
  const unknownCount = coins.keptOut.unknown.length;
  const notCheckable = coins.contentCheck === 'not-checkable';
  if (views.length === 0 && !notCheckable) return null;
  return { coins: views, unknownCount, notCheckable };
}

/**
 * Whether the line before the CTA says something. The line itself asks here, and so does a
 * screen whose footer gets taller with it. `isUseSaid`: the screen says itself that coins are in use.
 */
export function isCoinsNoticeShown(coins: CoinsAndUse, isUseSaid: boolean): boolean {
  const isUseShown = !isUseSaid && heldCoinsLine(coins) !== null;
  return isUseShown || keptOutView(coins, () => null) !== null;
}

/** Everything the kept-out line says, as one text for `useSeen`. A link is not part of it. */
export function keptOutText(coins: CoinsAndUse): string {
  return textOfShown([
    heldCoinsLine(coins),
    keptOutView(coins, () => null),
    coins.unchecked.map(({ cause }) => cause),
  ]);
}

/** What one signed signPsbt input carries, from its scan. */
export function signedInputContent(contentCheck: ContentCheck, scan: CoinScan): SignedInputContent {
  if (contentCheck === 'not-checkable') return { state: 'not-checkable' };
  const verdict = coinVerdict(scan);
  if (verdict.kind === 'clean') return { state: 'plain' };
  if (verdict.kind === 'assets') return { state: 'assets', assets: verdict.assets };
  if (verdict.kind === 'unknown') return { state: 'unknown', reason: verdict.reason };
  return { state: 'checking' };
}
