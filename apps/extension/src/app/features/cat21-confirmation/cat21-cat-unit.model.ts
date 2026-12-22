import {
  type AssetConsent,
  type AssetConsentRequest,
  type CatUtxoAsset,
  type CatUtxoContentPort,
  type CatUtxoRead,
  type CatUtxoRefusalReason,
  CatUtxoRefusedError,
  type CoinLinkFor,
  type NamedCoinContent,
  assertCatUtxoMovable,
  bidAcceptRefusal,
  canonicalCatIds,
  canonicalInscriptionIds,
  catUtxoAssetLabel,
  consentGiven,
  readBidAcceptContent,
  readCatUtxoForAccept,
  readCatUtxoForTransfer,
} from 'ordpool-sdk/core';

import type { Cat21Intent } from '@background/cat21/types';

/**
 * What sits on the cat UTXO a transfer, a buy or an accept moves, or an ask
 * bids, as the dialog shows it before Approve, under the rule execute
 * applies, so a refusal shows before the click:
 *
 * - transfer: everything on the cat's sat (its bonus cats, an ord inscription
 *   on the same sat) is one unit and moves together; anything on another sat,
 *   runes, a coin without a cat or content the indexes cannot place refuses
 *   (the SDK's `assertCatUtxoMovable`).
 * - ask, buy, accept: ord's offer rule (`bidAcceptRefusal`) with the
 *   names the action carries (`TradeNames`): an item not named or not on the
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
      /** Which rule refused: a refused bid lists everything on the coin. */
      rule: 'transfer' | 'bid';
      outpoint: string;
      /** The SDK's reason, or `names-invalid` when the request's names are no list of ids. */
      reason: CatUtxoRefusalReason | 'names-invalid';
      /** The SDK's sentence, naming what is on the coin and why it stays. */
      message: string;
      assets: CatUtxoAsset[];
    }
  /**
   * The coin carries more than the action names (an item on another sat, an
   * unnamed item, runes, content that could not be checked), and a person's
   * confirmation lifts that: the dialog shows the SDK's sentence and the
   * confirmation request (`AssetConsentRequest`), and holds the CTA until it
   * is confirmed (`consentHoldsApprove`).
   */
  | {
      status: 'needs-consent';
      rule: 'transfer' | 'bid';
      outpoint: string;
      reason: CatUtxoRefusalReason;
      /** The SDK's sentence, naming what is on the coin and what leaves with it. */
      message: string;
      assets: CatUtxoAsset[];
    };

/**
 * The names a bid's coin is checked against:
 *
 * - `coin`: the popup's own ask and bid forms, which name the chosen cat;
 *   everything else the dialog shows on the coin is named with it
 *   (`withShownCoinNames` does the same at Approve).
 * - `request`: an agent's request, its names as the SDK gate normalised them.
 * - `invalid`: an agent's request whose names the gate refuses; `message` is
 *   the sentence for it.
 */
export type TradeNames =
  | { source: 'coin'; chosenCatId: string }
  | { source: 'request'; names: NamedCoinContent }
  | { source: 'invalid'; message: string };

/**
 * Everything on a coin as ord's repeatable `--inscription` names it, in two
 * lists: the cats by cat id (their mint txids) with `chosenCatIds` among
 * them, the ord inscriptions by inscription id; each in canonical order,
 * each once. A lockTime-21 reveal is a cat and an inscription, so it is in
 * both lists.
 */
export function namesOnCoin(
  assets: readonly CatUtxoAsset[],
  chosenCatIds: readonly string[] = []
): NamedCoinContent {
  return {
    catIds: canonicalCatIds([
      ...chosenCatIds,
      ...assets.flatMap(asset => (asset.kind === 'cat' ? [asset.catId] : [])),
    ]),
    inscriptionIds: canonicalInscriptionIds(
      assets.flatMap(asset => (asset.kind === 'inscription' ? [asset.inscriptionId] : []))
    ),
  };
}

/**
 * Reads the cat UTXO through the port and applies the rule of the action:
 * the transfer rule without `bid`, ord's offer rule with it. A failed read
 * is refused as unknown content by the SDK, never read as "only the cat".
 */
export async function readCatUnit(
  port: CatUtxoContentPort,
  outpoint: string,
  bid?: TradeNames
): Promise<CatUnitState> {
  const rule = bid ? 'bid' : 'transfer';
  try {
    if (!bid) {
      const content = await assertCatUtxoMovable(port, outpoint);
      return { status: 'movable', outpoint, assets: content.assets };
    }
    const content = await readBidAcceptContent(port, outpoint);
    if (bid.source === 'invalid') {
      return {
        status: 'refused',
        rule,
        outpoint,
        reason: 'names-invalid',
        message: bid.message,
        assets: content.assets,
      };
    }
    const names =
      bid.source === 'coin' ? namesOnCoin(content.assets, [bid.chosenCatId]) : bid.names;
    const refusal = bidAcceptRefusal(content, names);
    if (refusal) throw new CatUtxoRefusedError(outpoint, refusal);
    return { status: 'movable', outpoint, assets: content.assets };
  } catch (err) {
    return refusedState(err, rule, outpoint);
  }
}

/** The SDK's refusal as the dialog's state; any other error is thrown on. */
function refusedState(err: unknown, rule: 'transfer' | 'bid', outpoint: string): CatUnitState {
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

/**
 * Reads the cat UTXO of an action a person may confirm (a transfer, or the
 * seller's accept with the names the bid carries) under the SDK's
 * confirmable read: what a confirmation lifts is `needs-consent`, a refusal
 * no confirmation lifts (for an accept: a name given twice, nothing on the
 * coin, a named item missing, an item away from the first sat; for a
 * transfer: no cat, an asset without a position) stays `refused`.
 */
export async function readConfirmableCatUnit(
  port: CatUtxoContentPort,
  outpoint: string,
  acceptNames: NamedCoinContent | null
): Promise<CatUnitState> {
  const rule = acceptNames ? 'bid' : 'transfer';
  try {
    const read: CatUtxoRead = acceptNames
      ? await readCatUtxoForAccept(port, outpoint, acceptNames)
      : await readCatUtxoForTransfer(port, outpoint);
    if (read.leaving == null) return { status: 'movable', outpoint, assets: read.content.assets };
    return {
      status: 'needs-consent',
      rule,
      outpoint,
      reason: read.leaving.refusal.reason,
      message: new CatUtxoRefusedError(outpoint, read.leaving.refusal).userMessage,
      assets: read.content.assets,
    };
  } catch (err) {
    return refusedState(err, rule, outpoint);
  }
}

/**
 * What the dialog knows about the confirmation a coin needs:
 *
 * - `unknown`: no request has been computed for the dialog's current inputs
 *   yet (the preview is loading or failed, or its result belongs to other
 *   inputs, a stale or late one).
 * - `known`: computed for the current inputs; `request` is null when nothing
 *   leaves the wallet (everything goes back to its own addresses).
 */
export type ConsentOutlook =
  | { status: 'unknown' }
  | { status: 'known'; request: AssetConsentRequest | null };

/** The request to confirm, once known; null while unknown or when nothing leaves. */
export function consentRequestOf(outlook: ConsentOutlook): AssetConsentRequest | null {
  return outlook.status === 'known' ? outlook.request : null;
}

/**
 * Whether a confirmation still holds the CTA. Either source asks for one:
 * the coin's read (`needs-consent`) or a request (the transfer's preview or
 * the accept's own read). While no request is known for the current inputs a
 * coin that needs a confirmation holds; a known request holds until its box is
 * ticked (`consents` carries its token); a known "nothing leaves" holds
 * nothing.
 */
export function consentHoldsApprove(
  state: CatUnitState,
  outlook: ConsentOutlook,
  consents: readonly AssetConsent[]
): boolean {
  if (outlook.status === 'unknown') return state.status === 'needs-consent';
  const { request } = outlook;
  if (request == null) return false;
  return !consentGiven(request, consents);
}

/**
 * Whether the coin's notice shows the confirmation box: a request is there
 * and the coin is neither still being read nor refused outright (a refusal no
 * confirmation lifts stands alone).
 */
export function consentBoxShown(
  view: CatUnitView | null,
  request: AssetConsentRequest | null
): boolean {
  if (request == null || view == null) return false;
  return view.kind === 'confirm' || view.kind === 'moves';
}

/**
 * Whether the coin's content is not known for a technical reason: an index did
 * not answer, answered with an error, or has not caught up. A later read can
 * tell; every other refusal is about what is on the coin and stays.
 */
export function catContentUnknown(state: CatUnitState): boolean {
  return (
    (state.status === 'refused' || state.status === 'needs-consent') &&
    state.reason === 'content-unknown'
  );
}

/** Approve waits while the coin is read and stays held when the SDK refuses it. */
export function catUnitHoldsApprove(state: CatUnitState): boolean {
  return state.status === 'loading' || state.status === 'refused';
}

/** The held accept button's words: it says why, instead of offering the accept. */
export const cantAcceptLabel = 'Can’t accept this coin';

/**
 * The accept button's words while the seller's coin cannot be accepted: the
 * SDK refuses it under ord's offer rule, or its content is unknown (both are
 * `refused`). Null for every other action and state, which keep their label.
 */
export function refusedAcceptLabel(
  intent: Cat21Intent | undefined,
  state: CatUnitState
): string | null {
  if (intent == null || !('expectedPriceSats' in intent)) return null;
  return state.status === 'refused' ? cantAcceptLabel : null;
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
      kind: 'confirm';
      /** The SDK's sentence: what is on the coin and that it leaves with the action. */
      message: string;
      /** What the coin carries, each named and linked. */
      items: CatUnitItem[];
    }
  | {
      kind: 'refused';
      /** The notice's heading: a transfer's coin can't move, a bid's coin can't be traded. */
      title: string;
      /** The SDK's sentence, naming what is on the coin and why it stays. */
      message: string;
      /** What a refused bid's coin carries, each named and linked; empty for a transfer. */
      items: CatUnitItem[];
    };

function hrefOf(asset: CatUtxoAsset, linkFor: CoinLinkFor): string | null {
  if (asset.kind === 'inscription') return linkFor('inscription', asset.inscriptionId);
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
  if (state.status === 'needs-consent') {
    return {
      kind: 'confirm',
      message: state.message,
      items: state.assets.map(asset => itemOf(asset, linkFor)),
    };
  }
  if (state.status === 'refused') {
    const bid = state.rule === 'bid';
    return {
      kind: 'refused',
      title: bid ? 'This coin can’t be traded' : 'This cat’s coin can’t move',
      message: state.message,
      items: bid ? state.assets.map(asset => itemOf(asset, linkFor)) : [],
    };
  }
  return {
    kind: 'moves',
    heading: 'On the cat’s sat, moving together:',
    items: state.assets.map(asset => itemOf(asset, linkFor)),
  };
}
