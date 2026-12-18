import {
  type CoinCardContentLine,
  type CoinLinkFor,
  type UtxoAssetDetail,
  classificationAssets,
  classificationVerdict,
  coinAssetLines,
  fundingNoticeView,
  namesAssets,
} from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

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
  | { kind: 'unknown'; reason: string }
  | { kind: 'scanning' };

/**
 * Clean only on a scan that answered clean. A has-assets answer whose detail
 * names nothing is unknown (the SDK's `namesAssets` rule: a notice that cannot
 * say what is on the coin informs nobody). A partial scan (`incomplete`: assets
 * found, the rest of the coin unchecked) keeps what it found, so the line names
 * it and says the rest could not be checked.
 */
function coinVerdict(scan: CoinScan): CoinVerdict {
  if (scan.state === 'scanning') return { kind: 'scanning' };
  if (scan.state === 'failed') return { kind: 'unknown', reason: scan.reason };
  if (classificationVerdict(scan.classification) === 'clean') return { kind: 'clean' };
  const assets = classificationAssets(scan.classification);
  if (assets && (namesAssets(assets) || foundSomething(assets))) return { kind: 'assets', assets };
  return { kind: 'unknown', reason: assetsNotNamed };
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
 * - A coin set that is loading or could not be read spends nothing.
 */
export function planPlainSendCoins({
  coinSet,
  coins,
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
    };
  }
  const paymentCoins = coins.filter(coin => !isTaprootAddress(coin.address));
  if (contentCheck === 'not-checkable') {
    return { status: 'ready', contentCheck, spendable: paymentCoins, keptOut };
  }
  const spendable: OwnedUtxo[] = [];
  for (const coin of paymentCoins) {
    const verdict = coinVerdict(scanOf(coin));
    if (verdict.kind === 'clean') spendable.push(coin);
    if (verdict.kind === 'assets') keptOut.assets.push({ coin, assets: verdict.assets });
    if (verdict.kind === 'unknown') keptOut.unknown.push({ coin, reason: verdict.reason });
    if (verdict.kind === 'scanning') keptOut.scanning.push(coin);
  }
  return {
    status: keptOut.scanning.length > 0 ? 'checking' : 'ready',
    contentCheck,
    spendable,
    keptOut,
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

/** What the kept-out line says, before the CTA. */
interface KeptOutView {
  /**
   * One SDK line per asset on every kept-out asset coin a full scan named
   * (`coinAssetLines`: each rare sat its own line).
   */
  assetLines: CoinCardContentLine[];
  /**
   * Per kept-out coin a scan checked only in part (`incomplete`), the SDK's
   * lines for it (`fundingNoticeView`): what it found, then "Other content on
   * this coin could not be checked". One group per coin, each under its own
   * heading, because the coin is not known to carry only what is named.
   */
  uncheckedCoins: CoinCardContentLine[][];
  /** Coins whose content is unknown: "Content unknown", with Retry. */
  unknownCount: number;
  /** On a network without indexes: the coins are spent unchecked. */
  notCheckable: boolean;
}

/** The kept-out line's content, or null when there is nothing to say. */
export function keptOutView(coins: PlainSendCoins, linkFor: CoinLinkFor): KeptOutView | null {
  const assetLines = coins.keptOut.assets.flatMap(({ assets }) =>
    assets.incomplete ? [] : coinAssetLines(assets, { linkFor })
  );
  const uncheckedCoins = coins.keptOut.assets.flatMap(({ assets }) =>
    assets.incomplete ? [partialScanLines(assets, linkFor)] : []
  );
  const unknownCount = coins.keptOut.unknown.length;
  const notCheckable = coins.contentCheck === 'not-checkable';
  if (
    assetLines.length === 0 &&
    uncheckedCoins.length === 0 &&
    unknownCount === 0 &&
    !notCheckable
  ) {
    return null;
  }
  return { assetLines, uncheckedCoins, unknownCount, notCheckable };
}

/** The SDK's lines for a partly scanned coin: what was found, then what is unknown. */
function partialScanLines(assets: UtxoAssetDetail, linkFor: CoinLinkFor): CoinCardContentLine[] {
  return fundingNoticeView({ bucket: 'assets', assets }, { linkFor })?.assetLines ?? [];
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
