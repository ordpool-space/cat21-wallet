import {
  type CatUtxoAsset,
  type CatUtxoContentPort,
  type CatUtxoRefusalReason,
  CatUtxoRefusedError,
  type CoinLinkFor,
  assertCatUtxoMovable,
  catUtxoAssetLabel,
} from 'ordpool-sdk/core';

/**
 * What sits on the cat UTXO a transfer, a buy or an accept moves, or a listing
 * offers, as the dialog shows it before Approve. Everything on the cat's sat (its bonus
 * cats, an ord inscription on the same sat) is one unit and moves together;
 * anything on another sat, runes, a coin without a cat or content the indexes
 * cannot place refuses the action (the SDK's `assertCatUtxoMovable`). At
 * execute a transfer reads the coin again under the same rule; a listing, a
 * buy or an accept reads it again under ord's offer rule with the names it
 * carries, which also refuses an item away from the coin's first sat. What
 * moves is never more than the dialog names.
 */
export type CatUnitState =
  /** The action involves no cat UTXO (a mint). */
  | { status: 'not-applicable' }
  | { status: 'loading' }
  | { status: 'movable'; outpoint: string; assets: CatUtxoAsset[] }
  | {
      status: 'refused';
      outpoint: string;
      reason: CatUtxoRefusalReason;
      /** The SDK's sentence, naming what is on the coin and why it stays. */
      message: string;
      assets: CatUtxoAsset[];
    };

/**
 * Reads the cat UTXO through the port and applies the SDK's rule. A failed
 * read is refused as unknown content by the SDK, never read as "only the cat".
 */
export async function readCatUnit(
  port: CatUtxoContentPort,
  outpoint: string
): Promise<CatUnitState> {
  try {
    const content = await assertCatUtxoMovable(port, outpoint);
    return { status: 'movable', outpoint, assets: content.assets };
  } catch (err) {
    if (!(err instanceof CatUtxoRefusedError)) throw err;
    return {
      status: 'refused',
      outpoint,
      reason: err.reason,
      message: err.message,
      assets: err.content?.assets ?? [],
    };
  }
}

/** Approve waits while the coin is read and stays held when the SDK refuses it. */
export function catUnitHoldsApprove(state: CatUnitState): boolean {
  return state.status === 'loading' || state.status === 'refused';
}

/** One named asset: its label ("Cat #12", "inscription <id>") and where it links. */
export interface CatUnitItem {
  label: string;
  href: string | null;
}

export type CatUnitView =
  | { kind: 'checking' }
  | { kind: 'moves'; heading: string; items: CatUnitItem[] }
  | { kind: 'refused'; message: string };

function hrefOf(asset: CatUtxoAsset, linkFor: CoinLinkFor): string | null {
  if (asset.kind === 'inscription') return linkFor('inscription', asset.id);
  // A cat page is addressed by its number; without one there is no page to open.
  if (asset.number === null) return null;
  return linkFor('cat', String(asset.number));
}

/**
 * What the dialog renders, or null when the action moves no cat UTXO. A
 * movable coin names every asset on the cat's sat, the cat itself included,
 * so a bonus cat or an inscription that goes along is never a surprise.
 */
export function describeCatUnit(state: CatUnitState, linkFor: CoinLinkFor): CatUnitView | null {
  if (state.status === 'not-applicable') return null;
  if (state.status === 'loading') return { kind: 'checking' };
  if (state.status === 'refused') return { kind: 'refused', message: state.message };
  return {
    kind: 'moves',
    heading: 'On the cat’s sat, moving together:',
    items: state.assets.map(asset => ({
      label: catUtxoAssetLabel(asset),
      href: hrefOf(asset, linkFor),
    })),
  };
}
