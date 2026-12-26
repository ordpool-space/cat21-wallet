import {
  type FlowTx,
  runeDestinationVout,
  satDestinationVout,
  satRangesOfInput,
} from 'ordpool-sdk/core';

import {
  type PlacedAsset,
  type ScopedInput,
  isLandingCertain,
  isTransactionFixed,
} from './signature-scope';

/**
 * Why an asset is named before a signature, the heaviest reason first:
 *   - `fee`: it goes to the miner
 *   - `unspendable`: it goes to an output nobody can spend, or no output can hold it
 *   - `foreign`: it goes to an address that is not one of this wallet
 *   - `unchecked-coin`: a coin before its own is not proven, so its way is not known
 *   - `unchecked-runes`: a rune message decides, which the wallet does not read
 *   - `can-change`: others can still send it elsewhere after signing
 *   - `own-account`: it goes to another account of this wallet
 */
export const targetReasons = [
  'fee',
  'unspendable',
  'foreign',
  'unchecked-coin',
  'unchecked-runes',
  'can-change',
  'own-account',
] as const;
/** @knipignore -- used in this file; exported for its spec. */
export type TargetReason = (typeof targetReasons)[number];

/** One place an asset goes to that is not an address of the account in use. */
export interface AssetTarget {
  reason: TargetReason;
  /** The output that takes it, or `null` where there is none or none is known. */
  output: { vout: number; script: string; address: string | null } | null;
  /** Whether the asset goes there for sure, and not only a part of its coin. */
  isCertain: boolean;
  /** Whether no sat of the coin goes there, and runes would, if content nobody could name has any. */
  isOnlyForRunes: boolean;
}

interface TargetsArgs {
  /** The whole transaction: the value of every coin and every output, in order. */
  tx: FlowTx;
  /** The input that spends the coin, with what its signature fixes. */
  signed: ScopedInput;
  asset: PlacedAsset;
  /** For each input whether script and value of its coin are proven. */
  proven: readonly boolean[];
  /** Our addresses, derived from our keys: of every account, and of the one in use. */
  own: ReadonlySet<string>;
  home: readonly string[];
}

/** OP_RETURN, and OP_RETURN OP_13: a rune message. */
const opReturn = '6a';
const runeMessage = '6a5d';

const back = 'back';
type Place = Pick<AssetTarget, 'reason' | 'output'> | typeof back;

/** Who gets what goes there, whichever of their outputs takes it. */
function takerOf(place: Place): string {
  if (place === back) return back;
  const isSomebody = place.reason === 'foreign' || place.reason === 'own-account';
  return isSomebody ? `${place.reason} ${place.output?.script}` : place.reason;
}

/**
 * Where an asset on a coin goes with this transaction, the heaviest reason
 * first; empty when it comes back to the account in use. Sats go by ord's
 * first-in first-out rule. An asset whose sat is not known may be on any sat of
 * its coin, so the way of every sat counts. Runes go by the rune message or to
 * the first output that can hold them, whatever the sats do. Content nobody
 * could name goes both ways. This is the one place that works it out, for the
 * window and for the check of the finished signature.
 */
export function targetsOf({ tx, signed, asset, proven, own, home }: TargetsArgs): AssetTarget[] {
  const { position } = signed;

  function placeAt(vout: number | null): Place {
    if (vout === null) return { reason: 'fee', output: null };
    const { address, script } = tx.outputs[vout];
    const output = { vout, script, address };
    if (script.startsWith(opReturn)) return { reason: 'unspendable', output };
    if (address !== null && home.includes(address)) return back;
    const isOwn = address !== null && own.has(address);
    return { reason: isOwn ? 'own-account' : 'foreign', output };
  }

  function placesOfSats(offset: bigint | null): Place[] {
    if (proven.slice(0, position).includes(false)) {
      return [{ reason: 'unchecked-coin', output: null }];
    }
    if (offset !== null && offset < tx.inputValues[position]) {
      return [placeAt(satDestinationVout(tx, position, offset))];
    }
    return satRangesOfInput(tx, position).map(({ vout }) => placeAt(vout));
  }

  function placeOfRunes(): Place {
    if (tx.outputs.some(({ script }) => script.startsWith(runeMessage))) {
      return { reason: 'unchecked-runes', output: null };
    }
    const vout = runeDestinationVout(tx);
    return vout === null ? { reason: 'unspendable', output: null } : placeAt(vout);
  }

  const satPlaces =
    asset.kind === 'rune' ? [] : placesOfSats(asset.kind === 'sat' ? asset.offset : null);
  const places = asset.kind === 'sat' ? satPlaces : [...satPlaces, placeOfRunes()];
  // Runes decide only where the asset is one.
  const takers = (satPlaces.length > 0 ? satPlaces : places).map(takerOf);
  function targetAt(place: Exclude<Place, typeof back>): AssetTarget {
    const taker = takerOf(place);
    const isCertain = takers.every(other => other === taker) || !isSplit(place.reason);
    return { ...place, isCertain, isOnlyForRunes: !isCertain && !takers.includes(taker) };
  }

  const canChange: AssetTarget = {
    reason: 'can-change',
    output: null,
    isCertain: true,
    isOnlyForRunes: false,
  };
  const isCertainHere = isLandingCertain({
    signed,
    asset,
    inputAmounts: tx.inputValues,
    outputAmounts: tx.outputs.map(({ value }) => value),
  });
  // A signature for one output leaves the others to somebody else, so where the sats go now says nothing.
  if (!isCertainHere && signed.scope.outputs !== 'every') return [canChange];

  const byPlace = new Map(places.map(place => [JSON.stringify(place), place]));
  const targets = [...byPlace.values()].flatMap(place => (place === back ? [] : [targetAt(place)]));
  if (!isCertainHere && !isTransactionFixed(signed)) targets.push(canChange);
  return targets.sort((a, b) => targetReasons.indexOf(a.reason) - targetReasons.indexOf(b.reason));
}

/** Whether the reason names a place that only a part of the coin may go to. */
function isSplit(reason: TargetReason): boolean {
  return reason !== 'unchecked-coin' && reason !== 'unchecked-runes';
}
