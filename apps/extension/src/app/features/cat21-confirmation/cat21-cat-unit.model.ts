import {
  type AssetConsent,
  type AssetConsentRequest,
  type CatUtxoAsset,
  type CatUtxoContent,
  type CatUtxoContentPort,
  type CatUtxoRead,
  type CatUtxoRefusal,
  type CatUtxoRefusalReason,
  CatUtxoRefusedError,
  type CoinCardContentLine,
  type CoinLinkFor,
  NAMED_ONE_BY_ONE_MAX,
  type NamedCoinContent,
  type ToldSentence,
  assertCatUtxoMovable,
  bidAcceptRefusal,
  canonicalCatIds,
  canonicalInscriptionIds,
  catUtxoAssetLabel,
  coinAssetLines,
  consentGiven,
  readBidAcceptContent,
  readCatUtxoForAccept,
  readCatUtxoForTransfer,
} from 'ordpool-sdk/core';

import type { Cat21Intent } from '@background/cat21/types';

/**
 * What sits on the cat UTXO a transfer, a buy or an accept moves, or an ask
 * bids, as the dialog shows it before Approve, under the rule execute
 * applies, so a refusal shows before the click. A coin that is already spent is
 * refused with the SDK's sentence for the action. The rules:
 *
 * - transfer: everything on the cat's sat (its bonus cats, an ord inscription
 *   on the same sat) is one unit and moves together; anything on another sat,
 *   runes, a coin without a cat or content the indexes cannot place refuses
 *   (the SDK's `assertCatUtxoMovable`). A rare sat passes that rule; the read a
 *   person may confirm (`readCatUtxoForTransfer`) reports it, and the dialog
 *   asks for a tick when it leaves the wallet.
 * - ask, buy, accept: ord's offer rule (`bidAcceptRefusal`) with the
 *   names the action carries (`TradeNames`): an item not named or not on the
 *   coin, a name given twice, runes, an item away from the coin's first sat or
 *   unknown content refuses. A rare sat passes this rule too; the read a person
 *   may confirm (`readCatUtxoForAccept`) reports it on an accept, and the dialog
 *   asks for a tick when it leaves the wallet.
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
   * unnamed item, runes, a rare sat, content that could not be checked), and a person's
   * confirmation lifts that: the dialog shows the SDK's sentence and the
   * confirmation request (`AssetConsentRequest`), and holds the CTA until it
   * is confirmed (`consentHoldsApprove`).
   */
  | {
      status: 'needs-consent';
      rule: 'transfer' | 'bid';
      outpoint: string;
      reason: CatUtxoRefusalReason;
      /** The SDK's refusal a confirmation lifts; its sentence names what is on the coin. */
      refusal: CatUtxoRefusal;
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
 * `action` is what the coin is read for; it words the refusal of a spent one.
 */
export async function readCatUnit(
  port: CatUtxoContentPort,
  outpoint: string,
  action: 'transfer' | 'accept' | 'ask' | 'create-bid',
  bid?: TradeNames
): Promise<CatUnitState> {
  const rule = bid ? 'bid' : 'transfer';
  try {
    if (action === 'transfer' || !bid) {
      const content = await assertCatUtxoMovable(port, outpoint, 'transfer');
      return { status: 'movable', outpoint, assets: content.assets };
    }
    const content = await readBidAcceptContent(port, outpoint, action);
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
 * transfer: no cat, another cat than the request names, an asset without a
 * position) stays `refused`.
 */
export async function readConfirmableCatUnit(
  port: CatUtxoContentPort,
  outpoint: string,
  /** The cat a transfer's request names, or the names of an accept. */
  action: { transferOf: string } | { names: NamedCoinContent }
): Promise<CatUnitState> {
  const rule = 'transferOf' in action ? 'transfer' : 'bid';
  try {
    const read: CatUtxoRead =
      'transferOf' in action
        ? await readCatUtxoForTransfer(port, outpoint, action.transferOf)
        : await readCatUtxoForAccept(port, outpoint, action.names);
    if (read.leaving == null) return { status: 'movable', outpoint, assets: read.content.assets };
    return {
      status: 'needs-consent',
      rule,
      outpoint,
      reason: read.leaving.refusal.reason,
      refusal: read.leaving.refusal,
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
 *   leaves the wallet (everything goes back to its own addresses). `stays` is
 *   the SDK's lines for what the coin carries that stays the wallet's own.
 */
export type ConsentOutlook =
  | { status: 'unknown' }
  | { status: 'known'; request: AssetConsentRequest | null; stays: ToldSentence[] };

/** The request to confirm, once known; null while unknown or when nothing leaves. */
export function consentRequestOf(outlook: ConsentOutlook): AssetConsentRequest | null {
  return outlook.status === 'known' ? outlook.request : null;
}

/** What stays the wallet's own, once known; nothing while unknown. */
export function catCoinStaysOf(outlook: ConsentOutlook): ToldSentence[] {
  return outlook.status === 'known' ? outlook.stays : [];
}

/**
 * The coin as its notice describes it. A coin whose rare sats are all that asks
 * for a confirmation reads as leaving only when they leave: while it is not known
 * where they go it is still being checked, and when they stay the wallet's own it
 * moves like any cat's coin, beside the line that says so (`catCoinStaysOf`).
 * A bid the wallet refuses by itself (`isBidRefused`) may leave it unknown for
 * good, so its coin is shown as it was read.
 * Approve is held by the coin as it was read (`consentHoldsApprove`), not by this.
 */
export function shownCatUnit(
  state: CatUnitState,
  outlook: ConsentOutlook,
  isBidRefused: boolean
): CatUnitState {
  if (state.status !== 'needs-consent' || state.reason !== 'rare-sats') return state;
  if (outlook.status === 'unknown') return isBidRefused ? state : { status: 'loading' };
  if (outlook.request !== null || outlook.stays.length === 0) return state;
  return { status: 'movable', outpoint: state.outpoint, assets: state.assets };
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

/** Approve waits while the coin is read and stays held when the SDK refuses it. */
export function catUnitHoldsApprove(state: CatUnitState): boolean {
  return state.status === 'loading' || state.status === 'refused';
}

/**
 * Whether the coin is read again by itself: its content could not be read, and the
 * person can do nothing about it. That is a refused coin, and one that needs a
 * confirmation nobody can ask for yet. Beside a box it is not read again, because
 * that would empty a tick without a reason to see.
 */
export function catUnitReadsAgain(state: CatUnitState, outlook: ConsentOutlook): boolean {
  if (!('reason' in state) || state.reason !== 'content-unknown') return false;
  return state.status === 'refused' || outlook.status === 'unknown';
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

/**
 * One named asset: its label ("Cat #12", "inscription <id>") and where it
 * links; or a count ("12 inscriptions") with the line of every asset behind it.
 */
export interface CatUnitItem {
  label: string;
  href: string | null;
  lines?: CoinCardContentLine[];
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
 * The coin's assets as the notice lists them: one by one, and a kind with more
 * than anyone reads by name (`NAMED_ONE_BY_ONE_MAX`) as the SDK's one counted
 * line, where its first asset would stand.
 */
function itemsOf(assets: readonly CatUtxoAsset[], linkFor: CoinLinkFor): CatUnitItem[] {
  const counted = new Set<CatUtxoAsset['kind']>();
  return assets.flatMap(asset => {
    const alike = assets.filter(other => other.kind === asset.kind);
    if (alike.length <= NAMED_ONE_BY_ONE_MAX) return [itemOf(asset, linkFor)];
    if (counted.has(asset.kind)) return [];
    counted.add(asset.kind);
    return countedLines(alike, linkFor).map(itemOfLine);
  });
}

function itemOfLine(line: CoinCardContentLine): CatUnitItem {
  return { label: line.text, href: line.href, lines: line.items };
}

/** The runes and rare sats of a coin, each as the SDK's line names, counts and links it. */
function runeAndRareSatItems(content: CatUtxoContent | null, linkFor: CoinLinkFor): CatUnitItem[] {
  if (!content) return [];
  return coinAssetLines(
    {
      inscriptionIds: [],
      runeNames: content.runeNames,
      runeBalances: content.runeBalances,
      catIds: [],
      cats: [],
      catSat: null,
      rareSat: null,
      rareSats: content.rareSats,
      moreRareSats: content.moreRareSats,
      incomplete: false,
    },
    { linkFor }
  ).map(itemOfLine);
}

function countedLines(assets: readonly CatUtxoAsset[], linkFor: CoinLinkFor) {
  const cats = assets.flatMap(asset =>
    asset.kind === 'cat' ? [{ catId: asset.catId, number: asset.number, sat: asset.sat }] : []
  );
  return coinAssetLines(
    {
      inscriptionIds: assets.flatMap(asset =>
        asset.kind === 'inscription' ? [asset.inscriptionId] : []
      ),
      runeNames: [],
      runeBalances: null,
      catIds: cats.map(cat => cat.catId),
      cats,
      catSat: null,
      rareSat: null,
      rareSats: [],
      moreRareSats: false,
      incomplete: false,
    },
    { linkFor }
  );
}

/**
 * What the dialog renders, or null when the action moves no cat UTXO. A
 * movable coin names every asset on the cat's sat, the cat itself included,
 * so a bonus cat or an inscription that goes along is never a surprise.
 *
 * `request` is the confirmation the dialog offers for this coin, or null: the
 * SDK's sentence for a coin that could not be read points to the box only when
 * there is one.
 */
export function describeCatUnit(
  state: CatUnitState,
  linkFor: CoinLinkFor,
  request: AssetConsentRequest | null
): CatUnitView | null {
  if (state.status === 'not-applicable') return null;
  if (state.status === 'loading') return { kind: 'checking' };
  if (state.status === 'needs-consent') {
    return {
      kind: 'confirm',
      message: new CatUtxoRefusedError(state.outpoint, state.refusal, request).userMessage,
      items: [
        ...itemsOf(state.assets, linkFor),
        ...runeAndRareSatItems(state.refusal.content, linkFor),
      ],
    };
  }
  if (state.status === 'refused') {
    const bid = state.rule === 'bid';
    return {
      kind: 'refused',
      title: bid ? 'This coin can’t be traded' : 'This cat’s coin can’t move',
      message: state.message,
      items: bid ? itemsOf(state.assets, linkFor) : [],
    };
  }
  return {
    kind: 'moves',
    heading: 'On the cat’s sat, moving together:',
    items: itemsOf(state.assets, linkFor),
  };
}
