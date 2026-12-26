import type {
  ClassifyOutpointOptions,
  FundingNoticePick,
  UtxoAssetDetail,
  UtxoClassification,
} from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

/**
 * The two content indexes a coin scan reads, full ord (inscriptions, runes,
 * rare sats) and cat21-ord (cats), and the network they index with its rare
 * palindrome setting (`contentScan`). A network without them cannot have its
 * coins checked.
 */
export type ContentIndexEndpoints = Pick<
  ClassifyOutpointOptions,
  'ordApiUrl' | 'cat21OrdApiUrl' | 'contentScan'
>;

/** One coin's scan, as its query has it. */
export type CoinScan =
  | { state: 'scanning' }
  /** The scan failed, ord had not indexed the coin, or the scan did not run yet. */
  | { state: 'failed'; reason: string }
  | { state: 'scanned'; classification: UtxoClassification };

/** A payment coin the plain send keeps out because it names assets. */
interface AssetCoin {
  coin: OwnedUtxo;
  assets: UtxoAssetDetail;
}

/** A payment coin the plain send keeps out because its content is unknown. */
interface UnknownCoin {
  coin: OwnedUtxo;
  /** Why it is unknown: the scan failed, or it found assets it could not name. */
  reason: string;
  /**
   * The coin as the SDK's words take it (`keptOutCoinView`): `failed` when the
   * scan failed, `assets` (with the scan's detail, when it sent one) when it
   * answered has-assets but named nothing.
   */
  pick: FundingNoticePick;
}

export interface KeptOutCoins {
  assets: AssetCoin[];
  unknown: UnknownCoin[];
  /** Coins still being scanned: never selected until the scan answers. */
  scanning: OwnedUtxo[];
}

/**
 * Whether the coins of the current network can be checked at all:
 * `checked` on a network with content indexes, `not-checkable` on one
 * without (the coins are spent unchecked, never called clean).
 */
export type ContentCheck = 'checked' | 'not-checkable';

/**
 * What a plain send may spend, decided once for the send form, send max, the
 * fee list and loader, the custom fee, the spend validation and the dApp
 * `sendTransfer`.
 *
 * - `spendable`: payment-descriptor coins only, never a taproot coin. With
 *   `checked`, only coins that scanned clean; with `not-checkable`, every
 *   payment coin, unchecked.
 * - `status`: `checking` while the coin set loads or a coin scans,
 *   `coins-unknown` when the coin set could not be read, else `ready`.
 * - `unchecked`: the payment coins the cat probe could not check.
 */
export interface PlainSendCoins {
  status: 'ready' | 'checking' | 'coins-unknown';
  contentCheck: ContentCheck;
  spendable: OwnedUtxo[];
  keptOut: KeptOutCoins;
  /**
   * The payment coins the cat probe could not check, with its cause; also
   * kept out as unknown content. While there are any, what the send can pay
   * from is not known, and the screens show "Unknown" in its place.
   */
  unchecked: { coin: OwnedUtxo; cause: string }[];
}

/** What one signPsbt input the wallet signs carries, for the dialog's line. */
export type SignedInputContent =
  | { state: 'checking' }
  | { state: 'plain' }
  | { state: 'assets'; assets: UtxoAssetDetail }
  | { state: 'unknown'; reason: string }
  | { state: 'not-checkable' };
