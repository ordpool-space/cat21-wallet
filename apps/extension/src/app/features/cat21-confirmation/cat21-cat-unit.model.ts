import {
  type CatUtxoAsset,
  type CatUtxoContentPort,
  type CatUtxoRefusalReason,
  CatUtxoRefusedError,
  type CoinLinkFor,
  assertCatUtxoMovable,
  canonicalInscriptionIds,
  catUtxoAssetLabel,
  offerAcceptRefusal,
  readOfferAcceptContent,
} from 'ordpool-sdk/core';

/**
 * What sits on the cat UTXO a transfer, a buy or an accept moves, or a listing
 * offers, as the dialog shows it before Approve, under the rule execute
 * applies, so a refusal shows before the click:
 *
 * - transfer: everything on the cat's sat (its bonus cats, an ord inscription
 *   on the same sat) is one unit and moves together; anything on another sat,
 *   runes, a coin without a cat or content the indexes cannot place refuses
 *   (the SDK's `assertCatUtxoMovable`).
 * - listing, buy, accept: ord's offer rule (`offerAcceptRefusal`) with the
 *   names the action carries (`OfferNames`): an item not named or not on the
 *   coin, a name given twice, runes, an item away from the coin's first sat or
 *   unknown content refuses.
 *
 * Execute reads the coin again under the same rule, so what moves is never
 * more than the dialog names.
 */
export type CatUnitState =
  /** The action involves no cat UTXO (a mint). */
  | { status: 'not-applicable' }
  | { status: 'loading' }
  | { status: 'movable'; outpoint: string; assets: CatUtxoAsset[] }
  | {
      status: 'refused';
      /** Which rule refused: a refused offer lists everything on the coin. */
      rule: 'transfer' | 'offer';
      outpoint: string;
      /** The SDK's reason, or `names-invalid` when the request's names are no list of ids. */
      reason: CatUtxoRefusalReason | 'names-invalid';
      /** The SDK's sentence, naming what is on the coin and why it stays. */
      message: string;
      assets: CatUtxoAsset[];
    };

/**
 * The names an offer's coin is checked against:
 *
 * - `coin`: the popup's own listing and bid forms, which name the chosen cat;
 *   everything else the dialog shows on the coin is named with it
 *   (`withShownCoinNames` does the same at Approve).
 * - `request`: an agent's request, its names as the SDK gate normalised them.
 * - `invalid`: an agent's request whose names the gate refuses; `message` is
 *   the sentence for it.
 */
export type OfferNames =
  | { source: 'coin'; chosenCatId: string }
  | { source: 'request'; names: readonly string[] }
  | { source: 'invalid'; message: string };

/**
 * Reads the cat UTXO through the port and applies the rule of the action:
 * the transfer rule without `offer`, ord's offer rule with it. A failed read
 * is refused as unknown content by the SDK, never read as "only the cat".
 */
export async function readCatUnit(
  port: CatUtxoContentPort,
  outpoint: string,
  offer?: OfferNames
): Promise<CatUnitState> {
  const rule = offer ? 'offer' : 'transfer';
  try {
    if (!offer) {
      const content = await assertCatUtxoMovable(port, outpoint);
      return { status: 'movable', outpoint, assets: content.assets };
    }
    const content = await readOfferAcceptContent(port, outpoint);
    if (offer.source === 'invalid') {
      return {
        status: 'refused',
        rule,
        outpoint,
        reason: 'names-invalid',
        message: offer.message,
        assets: content.assets,
      };
    }
    const names =
      offer.source === 'coin'
        ? canonicalInscriptionIds([offer.chosenCatId, ...content.assets.map(asset => asset.id)])
        : offer.names;
    const refusal = offerAcceptRefusal(content, names);
    if (refusal) throw new CatUtxoRefusedError(outpoint, refusal);
    return { status: 'movable', outpoint, assets: content.assets };
  } catch (err) {
    if (!(err instanceof CatUtxoRefusedError)) throw err;
    return {
      status: 'refused',
      rule,
      outpoint,
      reason: err.reason,
      message: err.userMessage,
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
  | {
      kind: 'refused';
      /** The notice's heading: a transfer's coin can't move, an offer's coin can't be traded. */
      title: string;
      /** The SDK's sentence, naming what is on the coin and why it stays. */
      message: string;
      /** What a refused offer's coin carries, each named and linked; empty for a transfer. */
      items: CatUnitItem[];
    };

function hrefOf(asset: CatUtxoAsset, linkFor: CoinLinkFor): string | null {
  if (asset.kind === 'inscription') return linkFor('inscription', asset.id);
  // A cat page is addressed by its number; without one there is no page to open.
  if (asset.number === null) return null;
  return linkFor('cat', String(asset.number));
}

function itemOf(asset: CatUtxoAsset, linkFor: CoinLinkFor): CatUnitItem {
  return { label: catUtxoAssetLabel(asset), href: hrefOf(asset, linkFor) };
}

/**
 * What the dialog renders, or null when the action moves no cat UTXO. A
 * movable coin names every asset on the cat's sat, the cat itself included,
 * so a bonus cat or an inscription that goes along is never a surprise.
 */
export function describeCatUnit(state: CatUnitState, linkFor: CoinLinkFor): CatUnitView | null {
  if (state.status === 'not-applicable') return null;
  if (state.status === 'loading') return { kind: 'checking' };
  if (state.status === 'refused') {
    const offer = state.rule === 'offer';
    return {
      kind: 'refused',
      title: offer ? 'This coin can’t be traded' : 'This cat’s coin can’t move',
      message: state.message,
      items: offer ? state.assets.map(asset => itemOf(asset, linkFor)) : [],
    };
  }
  return {
    kind: 'moves',
    heading: 'On the cat’s sat, moving together:',
    items: state.assets.map(asset => itemOf(asset, linkFor)),
  };
}
