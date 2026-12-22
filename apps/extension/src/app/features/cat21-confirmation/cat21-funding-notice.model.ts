import {
  type AnnotatedFundingUtxo,
  type AssetConsentRequest,
  type CandidateFeeRow,
  type CoinCardView,
  type CoinLinkFor,
  type CoreFundingUtxo,
  type DroppedSelection,
  type ExpertRequiredCause,
  type FundingNoticePick,
  type FundingNoticeView,
  type FundingPinContent,
  type FundingRecommendationStatus,
  type LandingRefusal,
  type MintStatus,
  type UtxoAssetDetail,
  type WalletAddressTopology,
  coinCardView,
  defaultCoinLink,
  droppedPickLine,
  expertRequiredListLine,
  formatSatAmount,
  fundingNoticeView,
  namesAssets,
  previewFailure,
} from 'ordpool-sdk/core';

import type { CoinSats } from '@leather.io/services';

/**
 * The funding preview state: the resolved `MintStatus`, plus `not-applicable`
 * (no preview wired), `loading` (simulate in flight), `error` (the preview
 * failed), and `coins-not-read` (the wallet's coins could not be read, so
 * nobody knows whether funds are missing).
 *
 * `fundingUtxo` is the coin the preview resolved. `null` when the preview
 * produced no spendable pick (blocked / insufficient).
 *
 * `assets` is what the notice names: on `asset-notice` the coin that would be
 * spent, on `expert-required` the recommended coin that is blocked. `cause` is
 * the SDK's `expertRequiredCause` on `expert-required` (why the coin is
 * blocked), `null` on every other status.
 *
 * `picker` is what the coin picker lists, straight from the SDK's simulate.
 *
 * `assetConsentRequest` is what a transfer's cat coin needs confirmed before
 * the transfer can be built (the SDK's request for the simulated
 * transaction); absent or null when nothing beyond the cat's sat leaves.
 */
export type FundingPreviewState =
  | { status: 'not-applicable' }
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'coins-not-read';
      /** Whether the dialog reads them again by itself (`CoinReads`). */
      readsAgain: boolean;
    }
  | {
      status: MintStatus;
      assets: UtxoAssetDetail | null;
      /** The resolved coin, with what an information line or a box already names (`landingCovered`). */
      fundingUtxo:
        | (CoreFundingUtxo & FundingPinContent & Pick<AnnotatedFundingUtxo, 'landingCovered'>)
        | null;
      cause: ExpertRequiredCause | null;
      picker: FundingPickerSource;
      costs: FundingCosts;
      assetConsentRequest?: AssetConsentRequest | null;
      /**
       * A transfer's: the inputs the request was computed for
       * (`transferConsentKey`), so the dialog uses it only while those are
       * still its inputs.
       */
      consentKey?: string;
      /** A mint's: what the new cat lands on (`MintLanding`). */
      mintLanding?: MintLanding;
      /**
       * What one coin has to hold to pay the action, from the SDK
       * (`fundingRequirementSats`). Absent or 0: not known, and nothing is said
       * about it.
       */
      requirementSats?: number;
    };

/**
 * What the mint does with the funding coin's assets, as the SDK's preview
 * reports it (`previewMint`): the new cat lands on the coin's first sat, and
 * every other asset on the coin goes where the built transaction takes it
 * (the recipient, the miner as fee, another address, or home: as change or to
 * the wallet's own recipient address).
 * With `refusal` set no coin is resolved (`fundingUtxo` null, nothing pinned)
 * while the candidates stay listed.
 */
export interface MintLanding {
  /** The SDK's lines for what stays the wallet's own (`landingInfo`): information, never a gate. */
  info: string[];
  /** The confirmations the landing needs (`assetConsentRequests`); empty when none. */
  requests: AssetConsentRequest[];
  /**
   * The refusal's sentence shown with the boxes, for any landing code of the
   * SDK's (`isFundingLandingCode`); null with no request.
   */
  message: string | null;
  /**
   * A refusal no confirmation lifts (a cat on that sat, an asset without a
   * position): the SDK's sentence; Approve held, the coin list offered. Null
   * otherwise.
   */
  refusal: string | null;
}

/**
 * The numbers of the simulated transaction, as the SDK's simulate returns
 * them (null where the simulation built nothing, e.g. without a covering
 * coin), plus the sats the target cat sits on for a buy (the seller's cat
 * UTXO value), which the buyer pays back to the seller with the price.
 */
export interface FundingCosts {
  vsize: number | null;
  feeSats: number | null;
  changeSats: number | null;
  /** Of `feeSats`, what the coin spent pays over the rate; null with no coin picked. */
  absorbedSubDustSats: number | null;
  catSats: number | null;
}

/** A funding candidate as the SDK annotates it: the coin plus its scan bucket and named assets. */
export type FundingCandidate = CoreFundingUtxo & AnnotatedFundingUtxo;

/**
 * The picker's input, as the SDK's simulate returns it: every covering
 * candidate (`recommendation.candidates`), the coin it recommends and the
 * recommendation's status (which badge that coin gets), the fee each candidate
 * would pay (`candidateFees`), the explicit pick it replaced
 * (`droppedSelection`, null when the pick held or none was made), and whether
 * the recommended coin may be shown as the best fit (`recommendedUsable`).
 */
export interface FundingPickerSource {
  candidates: readonly FundingCandidate[];
  recommended: FundingCandidate | null;
  recommendationStatus: FundingRecommendationStatus;
  candidateFees: readonly CandidateFeeRow[];
  droppedSelection: DroppedSelection | null;
  /**
   * The SDK's `recommendedUsable`: false when the landing check refuses the
   * recommended coin outright, which then shows no badge. True for a preview
   * without a landing check (transfer, buy).
   */
  recommendedUsable: boolean;
}

/**
 * The coin the confirm route pins into execution: the coin the preview showed,
 * so the coin spent is the coin shown.
 *
 * - An `asset-notice` coin, the one the human was shown WITH the assets it
 *   carries; pinning is what lets execution spend an asset coin
 *   (`'after-notice'`).
 * - A `ready` coin, the SDK's own choice or the one the human picked in the
 *   picker. The pin carries what the preview saw on it (clean), so a coin on
 *   which the click-time scan finds more is refused (`contents-changed`), and
 *   a coin gone from the set by the click is refused too: both deny
 *   `funding-selection-changed` before anything is signed.
 *
 * Every other state pins nothing (no coin was resolved), so execution runs
 * under the `'refuse'` policy: a clean coin is auto-selected and an asset coin
 * is refused.
 */
export function fundingPreviewCoin(
  state: FundingPreviewState
): (CoreFundingUtxo & FundingPinContent) | null {
  if (state.status === 'asset-notice' || state.status === 'ready') return state.fundingUtxo;
  return null;
}

/**
 * What the notice renders, decided purely so it is unit-testable without a
 * render harness (vitest can't resolve `leather-styles/jsx`). The two asset
 * kinds carry the coin the box is about; its words come from the SDK
 * (`fundingNoticeText`).
 */
/**
 * The coin an asset notice is about. Never a clean coin: the SDK has nothing to
 * say about one (`fundingNoticeView` returns null), so a box built for it would
 * render empty while Approve is live.
 */
type NoticeCoin = FundingNoticePick & { bucket: Exclude<FundingNoticePick['bucket'], 'clean'> };

export type FundingNoticeModel =
  | { kind: 'none' }
  | { kind: 'checking' }
  | { kind: 'insufficient'; reason: string }
  | { kind: 'unavailable'; reason: string }
  /**
   * The SDK stopped because the covering coins' assets could not be named, or
   * their scan failed, and the opened coin list says how to go on
   * (`expertRequiredListLine`); no box, CTA held until a deliberate pick.
   */
  | { kind: 'pick-required' }
  /** The coin the action will spend carries assets, or content that is unknown. */
  | { kind: 'assets'; pick: NoticeCoin }
  /** Every covering coin carries NAMED assets and this wallet may not spend
   * them (one address for everything): the box is the SDK's notice for the
   * recommended coin, CTA held. */
  | { kind: 'assets-blocked'; pick: NoticeCoin };

/**
 * What the notice box and the coin cards need besides the preview: the fee rate
 * the coins are priced at (named in "too small at 5 sat/vB"), where an asset
 * line links (`linkFor`; it resolves a rune's etching itself, because the SDK
 * consults only `linkFor` once one is given), and the wallet's address layout
 * for the box's layout line.
 */
export interface FundingViewContext {
  feeRate: number | null;
  linkFor: CoinLinkFor;
  topology: WalletAddressTopology;
}

/** The box's words for an asset notice, from the SDK (`fundingNoticeView`). */
export function fundingNoticeText(
  model: { pick: NoticeCoin },
  context: FundingViewContext
): FundingNoticeView | null {
  return fundingNoticeView(model.pick, { linkFor: context.linkFor, topology: context.topology });
}

/**
 * Where an asset line links, for the wallet's network. On mainnet the SDK's
 * family pages (`defaultCoinLink`, a rune via its resolved etching); elsewhere
 * those pages do not exist, so an inscription and a rune etching link to the
 * network's explorer (`txLink`), a cat and a sat link nowhere. The SDK consults
 * only this function once one is given, so the rune etching is resolved here.
 */
export function walletCoinLink(options: {
  mainnet: boolean;
  runeEtchingTxid(runeName: string): string | null;
  txLink(txid: string): string | null;
}): CoinLinkFor {
  return (kind, ref) => {
    if (options.mainnet) return defaultCoinLink(kind, ref, options.runeEtchingTxid);
    if (kind === 'inscription') return options.txLink(txidOfInscriptionId(ref));
    if (kind === 'rune') {
      const etching = options.runeEtchingTxid(ref);
      return etching ? options.txLink(etching) : null;
    }
    return null;
  };
}

/**
 * The testid and the one action of the two asset notices. The testid is what
 * makes the CTA gate observable in e2e.
 */
export function assetNoticeChrome(model: { kind: 'assets' | 'assets-blocked' }): {
  testId: string;
  /** The box's one action, which opens the coin list (FORM-CONCEPT "The notice box"). */
  action: string;
} {
  return model.kind === 'assets-blocked'
    ? { testId: 'cat21-funding-notice-blocked', action: 'Choose a coin' }
    : { testId: 'cat21-funding-notice', action: 'Choose another coin' };
}

/**
 * Nothing covers the action. A coin counts once it is in a block, the wallet's
 * own change included (`getUtxoTotals`), and the dialog reads the coins again
 * while this shows (`useCat21FundingPreview`).
 */
const INSUFFICIENT_REASON =
  'Not enough spendable Bitcoin to cover this action’s postage and network fee. Add funds to the payment address. This window finds them by itself once they are confirmed, so you can leave it open.';

/** The coin set could not be read, and is read again only when the person acts: after a click, or while a limit holds the button. */
export const COINS_NOT_READ =
  'Your coins could not be read. Check your connection, then try again.';

/** The same while the dialog reads them again by itself. */
const COINS_READ_AGAIN =
  'Your coins could not be read. Check your connection. This window tries again by itself.';

/** One coin pays an action, so a deposit that only fills the gap does not help. */
export const ONE_COIN_PAYS =
  'One coin has to pay for the whole action, so your deposit has to cover it on its own.';

/**
 * Whether to say `ONE_COIN_PAYS`: no coin covers the action, and the free coins
 * at the payment address (`freeCoins`, as `<txid>:<vout>`) together hold what
 * one coin would have to. The SDK works that amount out only when a coin covers
 * the action without its fee (a bid: the price and the cat's coin); without it
 * nothing is said.
 */
export function oneCoinHasToCover(
  state: FundingPreviewState,
  freeCoins: readonly string[]
): boolean {
  if (state.status !== 'insufficient') return false;
  const needed = state.requirementSats ?? 0;
  if (needed <= 0) return false;
  const free = new Set(freeCoins);
  const together = state.picker.candidates
    .filter(coin => free.has(outpointOf(coin)))
    .reduce((sum, coin) => sum + coin.value, 0);
  return together >= needed;
}

/** The sats at the payment address that no payment takes by itself. */
export type HeldBackSats = Pick<CoinSats, 'protectedSats' | 'uncheckedSats'>;

/**
 * What stands under the missing funds about sats that are there but kept back,
 * one line per cause. It never says that no deposit is needed: one coin pays
 * an action, and a kept-back coin that covers it alone is offered in the coin
 * list instead of this notice. Only a cat, or a coin the cat check could not
 * read, is kept back; `otherAssets` says that a cat coin carries more as well.
 */
export function heldBackLines(
  { protectedSats, uncheckedSats }: HeldBackSats,
  otherAssets: boolean
): string[] {
  function line(sats: number, cause: string) {
    if (sats <= 0) return [];
    return [`${formatSatAmount(sats)} at the payment address are kept back because they ${cause}.`];
  }
  return [
    ...line(protectedSats, otherAssets ? 'carry cats and other assets' : 'carry cats'),
    ...line(uncheckedSats, 'could not be checked'),
  ];
}

/**
 * A preview that could not be prepared, in the SDK's words (`preview-failed`):
 * it names no cause, as the wallet does not know one.
 */
function previewFailedReason(): string {
  return previewFailure('preview could not be prepared').userMessage;
}

/** Head…tail so a 64-hex id fits one popup line while staying recognisable. */
export function truncateMiddle(value: string, head = 8, tail = 8): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** An inscription id is `<txid>i<index>`; strip the index to get the txid. */
export function txidOfInscriptionId(inscriptionId: string): string {
  return inscriptionId.replace(/i\d+$/u, '');
}

/** Map preview state to notice content. CTA gating is `isApproveBlocked`. */
export function describeFundingNotice(state: FundingPreviewState): FundingNoticeModel {
  if (state.status === 'not-applicable') return { kind: 'none' };
  if (state.status === 'loading') return { kind: 'checking' };
  if (state.status === 'coins-not-read') {
    return { kind: 'unavailable', reason: state.readsAgain ? COINS_READ_AGAIN : COINS_NOT_READ };
  }
  if (state.status === 'error') return { kind: 'unavailable', reason: previewFailedReason() };
  // A mint's landing no confirmation lifts: the SDK's sentence, Approve held;
  // the coin list stays (`describeFundingPicker` opens it).
  if (state.mintLanding?.refusal) return { kind: 'unavailable', reason: state.mintLanding.refusal };
  if (state.status === 'ready') return { kind: 'none' };
  if (state.status === 'insufficient') return { kind: 'insufficient', reason: INSUFFICIENT_REASON };
  if (state.status === 'expert-required') {
    // The SDK's cause, not a guess from the bucket: a named-asset block names
    // each asset in the box. Unnamed assets or a failed scan leave the words to
    // the opened coin list, and the gate is held on exactly the line the list
    // shows (`pickerListLine`), so Approve is never held without it. The SDK
    // names such a cause only with the recommended coin among the candidates
    // and that line present; a state without them is outside its contract and
    // holds Approve with the SDK's preview-failed sentence.
    if (state.cause === 'named-assets' && state.assets) {
      return { kind: 'assets-blocked', pick: { bucket: 'assets', assets: state.assets } };
    }
    if (state.picker.candidates.length > 0 && pickerListLine(state.picker, null) != null) {
      return { kind: 'pick-required' };
    }
    return { kind: 'unavailable', reason: previewFailedReason() };
  }
  if (state.status === 'scanning') return { kind: 'checking' };
  if (state.status === 'asset-notice') {
    // The coin being spent, with its scan answer: a deliberately picked coin
    // whose content is unknown gets the SDK's "could not be checked" box.
    const pick = state.fundingUtxo;
    if (pick?.bucket == null || pick.bucket === 'clean') {
      return { kind: 'unavailable', reason: previewFailedReason() };
    }
    // The resolved coin as the SDK returns it, `landingCovered` included: the
    // notice leaves out what an information line or a box already names, so it
    // names what comes home as change, and says nothing when nothing is left.
    const coin = { ...pick, bucket: pick.bucket };
    if (fundingNoticeView(coin) == null) return { kind: 'none' };
    return { kind: 'assets', pick: coin };
  }
  return failClosedOnUnknownStatus(state.status);
}

/**
 * The SDK's `FUNDING_STATUSES` are all handled above; the `never` parameter
 * makes a status outside them a compile error. A value that bypassed the
 * types holds the CTA with the SDK's preview-failed sentence.
 */
function failClosedOnUnknownStatus(_status: never): FundingNoticeModel {
  return { kind: 'unavailable', reason: previewFailedReason() };
}

/**
 * Hold the CTA whenever a click could spend a coin the human may not spend:
 * `checking` (scan in flight), `unavailable` (the preview failed or a refusal
 * no confirmation lifts), `pick-required` (the covering coins' content is
 * unknown or unnamed, until a deliberate pick) and `assets-blocked` (named
 * assets on a one-address wallet); and when a click could only be refused:
 * `insufficient`, where nothing covers the action.
 */
export function isApproveBlocked(model: FundingNoticeModel): boolean {
  return (
    model.kind === 'checking' ||
    model.kind === 'insufficient' ||
    model.kind === 'unavailable' ||
    model.kind === 'pick-required' ||
    model.kind === 'assets-blocked'
  );
}

/** `<txid>:<vout>`, the key a picker row and a selection share. */
export function outpointOf(coin: { txid: string; vout: number }): string {
  return `${coin.txid}:${coin.vout}`;
}

export interface FundingPickerRow {
  /** Every string of the card, from the SDK (`coinCardView`), rendered verbatim. */
  card: CoinCardView;
  /**
   * Whether the radio is enabled: every coin the SDK can fund the action with.
   * A coin whose scan failed or named nothing is pickable deliberately, and
   * the notice for it then says what is unknown (`fundingNoticeView`).
   */
  pickable: boolean;
  /** The content lines name assets (not "Plain bitcoin" or what is unknown about the coin). */
  namedAssets: boolean;
  /**
   * The landing check's refusal of this coin, for a coin it read: the SDK's
   * code, sentence and kind. Null when it found nothing to say or did not
   * read the coin.
   */
  landingRefusal: LandingRefusal | null;
}

export interface FundingPickerModel {
  rows: FundingPickerRow[];
  /** Approve is held until the person picks: the picker opens on its own. */
  mustChoose: boolean;
  /** Why the coin the person picked was replaced, or null (`droppedPickLine`). */
  dropped: string | null;
  /** The line above the opened list when the SDK stopped on unknown or unnamed content (`expertRequiredListLine`). */
  listLine: string | null;
}

/**
 * The coin picker, decided purely from the preview (the SDK's candidates,
 * recommendation, per-coin fees and resolved pick) and rendered from the SDK's
 * `coinCardView`. `null` when there is nothing to choose from: no settled
 * preview, or no covering coin. It opens by itself whenever the SDK stops
 * (`expert-required`): a deliberate pick is the way on.
 */
export function describeFundingPicker(
  state: FundingPreviewState,
  context: FundingViewContext
): FundingPickerModel | null {
  if (
    state.status === 'not-applicable' ||
    state.status === 'loading' ||
    state.status === 'error' ||
    state.status === 'coins-not-read' ||
    state.status === 'scanning'
  ) {
    return null;
  }
  const {
    candidates,
    recommended,
    recommendationStatus,
    candidateFees,
    droppedSelection,
    recommendedUsable,
  } = state.picker;
  if (candidates.length === 0) return null;
  const pickedOutpoint = state.fundingUtxo ? outpointOf(state.fundingUtxo) : null;
  // A recommended coin the landing check refuses outright gets no badge.
  const recommendation = {
    status: recommendationStatus,
    recommended: recommendedUsable ? recommended : null,
  };
  const rows = candidates.map(candidate => {
    const fee =
      candidateFees.find(row => row.txid === candidate.txid && row.vout === candidate.vout) ?? null;
    const card = coinCardView(candidate, {
      feeRate: context.feeRate,
      recommendation,
      pickedOutpoint,
      fee,
      linkFor: context.linkFor,
    });
    const namedAssets = candidate.bucket === 'assets' && namesAssets(candidate.assets);
    return {
      card,
      pickable: card.disabledReason == null,
      namedAssets,
      landingRefusal: candidate.landingRefusal ?? null,
    };
  });
  return {
    rows,
    mustChoose: state.status === 'expert-required' || state.mintLanding?.refusal != null,
    dropped: droppedPickLine(droppedSelection),
    listLine: pickerListLine(state.picker, pickedOutpoint),
  };
}

/**
 * The SDK's line above the opened list (`expertRequiredListLine`) while nothing
 * is picked. After a deliberate pick the recommendation still says
 * expert-required, but "pick one below" no longer applies.
 */
function pickerListLine(source: FundingPickerSource, pickedOutpoint: string | null): string | null {
  if (pickedOutpoint != null) return null;
  return expertRequiredListLine({
    status: source.recommendationStatus,
    recommended: source.recommended,
  });
}

/** Rune names whose etching links the picker resolves: the runes on every candidate. */
export function fundingPickerRuneNames(state: FundingPreviewState): string[] {
  if (!('picker' in state)) return [];
  return state.picker.candidates.flatMap(candidate =>
    candidate.bucket === 'assets' ? (candidate.assets?.runeNames ?? []) : []
  );
}

/**
 * The notice to show beside a refusal by the person's own limits, so the
 * dialog carries one problem box per decision (FAMILY_UX "a screen stays
 * calm"). A limit holds Approve whatever the wallet holds, so an
 * `insufficient` notice steps back while the limit's sentence is on screen,
 * and while the action runs, which spends the coin itself. Beside any other
 * error it stays: it is the reason Approve is held. Every other
 * notice always stays: `checking`, `unavailable` and `pick-required` (with the
 * list's line) say why Approve is held, and the asset notices name what a
 * click would spend.
 */
export function noticeBesideLimit(
  model: FundingNoticeModel,
  limitShownOrRunning: boolean
): FundingNoticeModel {
  if (limitShownOrRunning && model.kind === 'insufficient') return { kind: 'none' };
  return model;
}

/**
 * Where the coin list opens from, so it stays reachable whenever there are
 * coins to choose (HQ: the picker stays REACHABLE): `'open'` when Approve
 * waits for a pick (it is open on its own), `'cost-line'` when the cost line's
 * "Change" is there, `'notice'` when the asset notice's action is there, and
 * `'own'` when neither is (no cost line and no asset notice, e.g. a preview
 * whose numbers the line refuses, or coins the scan could not name), so the
 * dialog shows its own "Choose a coin". `'none'` without coins to list.
 */
export function coinListOpener(
  picker: FundingPickerModel | null,
  hasCostLine: boolean,
  notice: FundingNoticeModel
): 'open' | 'cost-line' | 'notice' | 'own' | 'none' {
  if (picker == null || picker.rows.length === 0) return 'none';
  if (picker.mustChoose) return 'open';
  if (hasCostLine) return 'cost-line';
  if (notice.kind === 'assets' || notice.kind === 'assets-blocked') return 'notice';
  return 'own';
}
