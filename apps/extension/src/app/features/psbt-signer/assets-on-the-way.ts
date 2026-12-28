import { type FlowTx, satRangesOfInput } from 'ordpool-sdk/core';

import { type AssetTarget, targetsOf } from './asset-destination';
import type { OutputsFixed } from './carried-signatures';
import type { CoinAtInput, WalletAddresses } from './psbt-signing.types';
import type { PlacedAsset, ScopedInput } from './signature-scope';
import type { AddressAmount } from './signed-amounts';
import type { CoinContents } from './what-can-change';

/** What stands for everything on a coin that could not be named. */
export const unknownAsset = 'whatever is on this coin';

/**
 * How a sentence may name an asset. `unknown` is content nobody could name,
 * `many-rare-sats` one entry for more of them than the scan lists, and
 * `many-cats` one entry for more cats than the SDK names one by one ("12 cats").
 * None of them nor a `cat` ever stands behind "2 more", as `other` ones do.
 */
export type NamedKind = 'cat' | 'many-cats' | 'many-rare-sats' | 'unknown' | 'other';

/** An asset of a coin with the places it goes to, the heaviest reason first. */
export interface AssetOnTheWay {
  /** As a sentence names it. */
  name: string;
  kind: NamedKind;
  /** The asset by its own name where `name` is a count of several, or `null`. */
  behindCount: string | null;
  /** Whether `name` names more than one thing. */
  isSeveral: boolean;
  targets: AssetTarget[];
}

/** The assets of a coin the window names in a neutral tone, without a box. */
export interface AssetsInfo extends CoinAtInput {
  assets: AssetOnTheWay[];
}

/** The assets of a coin that leave this account or may leave it: one box to tick. */
export interface AssetsAtRisk extends CoinAtInput {
  assets: AssetOnTheWay[];
  /** What the coin holds. */
  value: bigint;
  /** Whether each of them goes to one output that takes the whole coin, so its value goes along. */
  isWholeCoin: boolean;
  /** What this account gets for the coin in a sale, or `null`. */
  price: bigint | null;
  /** The protected output that pays us whoever completes the transaction, or `null`. */
  exchange: AddressAmount | null;
}

/** A coin of ours, or one a key of ours signs for, in the transaction. */
export interface CoinOnTheWay extends CoinAtInput {
  /** What the signature made now fixes, or `null` when none is made for this coin. */
  scope: ScopedInput['scope'] | null;
  /** What older signatures of ours for it fix, or `null` when there are none. */
  signedFor: OutputsFixed | null;
  /** Only our keys can spend it. */
  isOurs: boolean;
  carries: CoinContents;
}

interface AssetsOnTheWayArgs {
  tx: FlowTx;
  coins: CoinOnTheWay[];
  /** For each input whether script and value of its coin are proven. */
  proven: readonly boolean[];
  wallet: Pick<WalletAddresses, 'own' | 'home'>;
}

interface AssetsOnTheWay {
  assets: AssetsAtRisk[];
  info: AssetsInfo[];
}

const wholeTransaction = { inputs: 'every', outputs: 'every' } as const;
const everyOutput = { inputs: 'own', outputs: 'every' } as const;
const almostNothing = { inputs: 'own', outputs: 'own-position' } as const;

/**
 * What the signature for a coin fixes. A coin that is not signed cannot move, so
 * its assets are followed through the transaction as it stands. An older
 * signature that does not fix every output counts as one that leaves all open.
 */
function scopeOf({ scope, signedFor }: CoinOnTheWay): ScopedInput['scope'] {
  if (scope) return scope;
  if (signedFor === null || signedFor === 'every') return wholeTransaction;
  return signedFor === 'every-output' ? everyOutput : almostNothing;
}

function isSigned({ scope, signedFor }: CoinOnTheWay): boolean {
  return scope !== null || signedFor !== null;
}

/**
 * Where the assets of our coins go, for the window and for the check of the
 * finished signatures: what needs a tick, and what is only said. A tick is for
 * a coin that is signed, now or before; one without a signature cannot move, and
 * neither can another account of this wallet lose what it gets.
 */
export function assetsOnTheWay({ tx, coins, proven, wallet }: AssetsOnTheWayArgs): AssetsOnTheWay {
  function targetsAt(coin: CoinOnTheWay, asset: PlacedAsset): AssetTarget[] {
    const signed = { position: coin.position, scope: scopeOf(coin) };
    return targetsOf({ tx, signed, asset, proven, own: wallet.own, home: wallet.home });
  }
  const followed = [...coins]
    .sort((a, b) => a.position - b.position)
    .map(coin => {
      const { assets, isComplete } = coin.carries;
      const unknown = {
        inSentence: unknownAsset,
        isSeveral: false,
        namedKind: 'unknown' as const,
        behindCount: null,
        asset: { kind: 'unknown' as const },
      };
      const named = [...assets, ...(isComplete ? [] : [unknown])];
      const onTheWay = named.map(({ inSentence, isSeveral, namedKind, behindCount, asset }) => ({
        name: inSentence,
        kind: namedKind,
        behindCount,
        isSeveral,
        targets: targetsAt(coin, asset),
      }));
      return { coin, onTheWay };
    });
  function onlyWith(assets: AssetOnTheWay[], isWanted: (target: AssetTarget) => boolean) {
    return assets.flatMap(asset => {
      const wanted = asset.targets.filter(isWanted);
      return wanted.length > 0 ? [{ ...asset, targets: wanted }] : [];
    });
  }
  function isLeaving({ reason }: AssetTarget): boolean {
    return reason !== 'own-account';
  }

  const leaving = followed.filter(({ onTheWay }) => onlyWith(onTheWay, isLeaving).length > 0);

  function isWholeCoin(position: number, assets: AssetOnTheWay[]): boolean {
    if (proven.slice(0, position).includes(false)) return false;
    const ranges = satRangesOfInput(tx, position);
    return (
      ranges.length === 1 &&
      ranges[0].vout !== null &&
      assets.every(({ targets: [{ output }] }) => output?.vout === ranges[0].vout)
    );
  }
  /**
   * What this account gets beyond our other coins, when the one coin with assets
   * is given away. Beside another coin with its own rules there is no such
   * figure, because how much of that one is ours is not known.
   */
  function priceOf(coin: CoinOnTheWay, assets: AssetOnTheWay[]): bigint | null {
    const isSale =
      leaving.length === 1 &&
      coins.every(({ isOurs, position }) => isOurs || position === coin.position) &&
      scopeOf(coin).outputs === 'every' &&
      isWholeCoin(coin.position, assets) &&
      assets.every(({ targets: [{ reason }] }) => reason === 'foreign');
    if (!isSale) return null;
    const paid = tx.outputs
      .filter(({ address }) => address !== null && wallet.home.includes(address))
      .reduce((sum, { value }) => sum + value, 0n);
    const spent = coins
      .filter(({ isOurs, position }) => isOurs && position !== coin.position)
      .reduce((sum, { position }) => sum + tx.inputValues[position], 0n);
    return paid > spent ? paid - spent : null;
  }
  /**
   * An open sale is a signature for this coin and its own output alone (SINGLE with
   * ANYONECANPAY). Only one made now is known to protect the output at its own position.
   */
  function exchangeOf({ position, scope }: CoinOnTheWay): AddressAmount | null {
    if (scope?.outputs !== 'own-position' || scope.inputs !== 'own') return null;
    const { address, value } = tx.outputs[position];
    return address !== null && wallet.home.includes(address) ? { address, amount: value } : null;
  }

  return {
    assets: leaving.flatMap(({ coin, onTheWay }) => {
      if (!isSigned(coin)) return [];
      const { outpoint, position } = coin;
      const assets = onlyWith(onTheWay, isLeaving);
      return [
        {
          position,
          outpoint,
          assets,
          value: tx.inputValues[position],
          isWholeCoin: isWholeCoin(position, assets),
          price: priceOf(coin, assets),
          exchange: exchangeOf(coin),
        },
      ];
    }),
    info: followed.flatMap(({ coin, onTheWay }) => {
      const { outpoint, position } = coin;
      const assets = onlyWith(onTheWay, target => !isSigned(coin) || !isLeaving(target));
      return assets.length > 0 ? [{ position, outpoint, assets }] : [];
    }),
  };
}
