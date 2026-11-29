import {
  type AnnotatedFundingUtxo,
  type CandidateFeeRow,
  type CoinCardView,
  type CoreFundingUtxo,
  type DroppedSelection,
  type ExpertRequiredCause,
  type FundingPinContent,
  type FundingRecommendationStatus,
  type MintStatus,
  type UtxoAssetDetail,
  coinCardView,
  droppedPickLine,
  namesAssets,
} from 'ordpool-sdk/core';

import { noBreakSpace } from '@app/common/no-break-space';

/**
 * The funding preview state: the resolved `MintStatus`, plus `not-applicable`
 * (no preview wired), `loading` (simulate in flight), and `error` (scan failed).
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
 */
export type FundingPreviewState =
  | { status: 'not-applicable' }
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: MintStatus;
      assets: UtxoAssetDetail | null;
      fundingUtxo: (CoreFundingUtxo & FundingPinContent) | null;
      cause: ExpertRequiredCause | null;
      picker: FundingPickerSource;
      costs: FundingCosts;
    };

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
  catSats: number | null;
}

/** A funding candidate as the SDK annotates it: the coin plus its scan bucket and named assets. */
export type FundingCandidate = CoreFundingUtxo & AnnotatedFundingUtxo;

/**
 * The picker's input, as the SDK's simulate returns it: every covering
 * candidate (`recommendation.candidates`), the coin it recommends and the
 * recommendation's status (which badge that coin gets), the fee each candidate
 * would pay (`candidateFees`), and the explicit pick it replaced
 * (`droppedSelection`, null when the pick held or none was made).
 */
export interface FundingPickerSource {
  candidates: readonly FundingCandidate[];
  recommended: FundingCandidate | null;
  recommendationStatus: FundingRecommendationStatus;
  candidateFees: readonly CandidateFeeRow[];
  droppedSelection: DroppedSelection | null;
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
 * render harness (vitest can't resolve `leather-styles/jsx`). The component adds
 * only the async rune etching link on top.
 */
export type FundingNoticeModel =
  | { kind: 'none' }
  | { kind: 'checking' }
  | { kind: 'insufficient'; reason: string }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'assets'; intro: string; rows: FundingAssetRow[] }
  /** Every covering coin carries NAMED assets and this wallet may not spend
   * them (one address for everything): the SDK's recommended coin is named
   * like `assets`, CTA held. */
  | { kind: 'assets-blocked'; intro: string; rows: FundingAssetRow[] };

/**
 * The render decisions of the two named-asset notices, kept here (not in the
 * component) so they are unit-testable: vitest can't resolve the component's
 * `leather-styles/jsx`. The testid is what makes the CTA gate observable in e2e.
 */
export function namedNoticeChrome(model: { kind: 'assets' | 'assets-blocked' }): {
  testId: string;
  heading: string;
  /** The box's one action, which opens the coin list (FORM-CONCEPT "The notice box"). */
  action: string;
} {
  // One title for both (FORM-CONCEPT "The notice box"); the testid tells the
  // blocked state apart.
  const heading = 'This payment uses a coin that carries assets';
  return model.kind === 'assets-blocked'
    ? { testId: 'cat21-funding-notice-blocked', heading, action: 'Choose a coin' }
    : { testId: 'cat21-funding-notice', heading, action: 'Choose another coin' };
}

/** Rune names whose etching links the component resolves: every named notice. */
export function noticeRuneNames(model: FundingNoticeModel): string[] {
  if (model.kind !== 'assets' && model.kind !== 'assets-blocked') return [];
  return model.rows.flatMap(row => (row.runeName ? [row.runeName] : []));
}

export interface FundingAssetRow {
  /** Stable React key. */
  key: string;
  label: 'Inscription' | 'Rune' | 'Cat' | 'Rare sat';
  /** Display text: a truncated id, a rune name, or a rare-sat description. */
  name: string;
  /** The full value behind a shortened `name` (the inscription or cat id), for the tooltip. */
  title: string | null;
  /** Sync tx link (inscription/cat ids embed a txid). `null` for a rare sat and
   * for a rune (etching tx resolved async by the component). */
  linkTxid: string | null;
  /** The sat a rare-sat row names, for a link to its sat page; null on every other row. */
  linkSat: string | null;
  /** Set for a rune row so the component can resolve its etching-tx link. */
  runeName?: string;
}

const INSUFFICIENT_REASON =
  'Not enough spendable Bitcoin to cover this action’s postage and network fee. Add funds to the payment address and try again.';
const SCAN_FAILED_REASON =
  'A funding coin could not be content-checked (the ord index is unreachable), so it is not safe to spend automatically. Try again in a moment.';
const UNNAMED_ASSETS_REASON =
  'The only coins that cover this action carry assets the scan could not identify, so they are not spent automatically. Send plain Bitcoin to the payment address and try again.';
// Where an asset lands depends on where it sits in the coin (sats flow in
// order through the outputs). The notice does not resolve that per asset, so
// it names the three places an asset can go and claims none of them.
const ASSET_NOTICE_INTRO =
  'They leave the coin and go to whoever this transaction pays, back to you as change, or to the miners.';
const ASSETS_BLOCKED_INTRO =
  'No plain Bitcoin coin covers this action. Every coin that does carries assets, and this wallet keeps assets and payments on one address, so none is spent unless you pick one in the list below. Or send plain Bitcoin to the address and try again.';

/** "uncommon" -> "Uncommon": ord's rarity names are lowercase. */
function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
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
  if (state.status === 'error') return { kind: 'unavailable', reason: SCAN_FAILED_REASON };
  if (state.status === 'ready') return { kind: 'none' };
  if (state.status === 'insufficient') return { kind: 'insufficient', reason: INSUFFICIENT_REASON };
  if (state.status === 'expert-required') {
    // The SDK's cause, not a guess from the bucket: a named-asset block names
    // each asset; unnamed assets get their own reason; a failed scan (or no
    // cause at all) fails closed to the scan-failure reason.
    if (state.cause === 'named-assets') {
      return { kind: 'assets-blocked', intro: ASSETS_BLOCKED_INTRO, rows: assetRows(state.assets) };
    }
    if (state.cause === 'unnamed-assets') {
      return { kind: 'unavailable', reason: UNNAMED_ASSETS_REASON };
    }
    return { kind: 'unavailable', reason: SCAN_FAILED_REASON };
  }
  if (state.status === 'scanning') return { kind: 'checking' };
  if (state.status === 'asset-notice') {
    return { kind: 'assets', intro: ASSET_NOTICE_INTRO, rows: assetRows(state.assets) };
  }
  return failClosedOnUnknownStatus(state.status);
}

/**
 * A status this model does not know (a later SDK may add one) fails closed: the
 * CTA is held. The `never` parameter makes an unhandled status a compile error
 * at the call site first; the runtime answer covers a value that bypassed types.
 */
function failClosedOnUnknownStatus(_status: never): FundingNoticeModel {
  return { kind: 'unavailable', reason: SCAN_FAILED_REASON };
}

/** One row per named asset, in inscription / rune / cat / rare-sat order. */
function assetRows(assets: UtxoAssetDetail | null): FundingAssetRow[] {
  const rows: FundingAssetRow[] = [];
  for (const id of assets?.inscriptionIds ?? []) {
    rows.push({
      key: `insc-${id}`,
      label: 'Inscription',
      name: truncateMiddle(id),
      title: id,
      linkTxid: txidOfInscriptionId(id),
      linkSat: null,
    });
  }
  for (const name of assets?.runeNames ?? []) {
    rows.push({
      key: `rune-${name}`,
      label: 'Rune',
      name,
      title: null,
      linkTxid: null,
      linkSat: null,
      runeName: name,
    });
  }
  for (const id of assets?.catIds ?? []) {
    // "Cat #1234" when the scan looked the cat number up; the inscription id
    // otherwise (no number, or a lookup that failed). `catIds` stays the source
    // of truth for which cats are on the coin.
    const number = assets?.cats?.find(cat => cat.id === id)?.number ?? null;
    rows.push({
      key: `cat-${id}`,
      label: 'Cat',
      name: number != null ? `Cat${noBreakSpace}#${number}` : truncateMiddle(id),
      title: id,
      linkTxid: txidOfInscriptionId(id),
      linkSat: null,
    });
  }
  const rareSat = assets?.rareSat ?? null;
  if (rareSat) {
    rows.push({
      key: 'raresat',
      label: 'Rare sat',
      // The family wording (FORM-CONCEPT "The notice box"): "Uncommon sat from block 73".
      name: `${capitalize(rareSat.rarity)} sat from block${noBreakSpace}${rareSat.block}`,
      title: null,
      linkTxid: null,
      linkSat: rareSat.sat,
    });
  }
  return rows;
}

/**
 * Hold the CTA whenever a click could spend a coin the human may not spend:
 * `checking` (scan in flight), `unavailable` (scan failed, or assets the scan
 * could not name) and `assets-blocked` (named assets on a one-address wallet).
 * `insufficient` stays live: no covering coin exists to lose, and the service
 * blocks the click.
 */
export function isApproveBlocked(model: FundingNoticeModel): boolean {
  return (
    model.kind === 'checking' || model.kind === 'unavailable' || model.kind === 'assets-blocked'
  );
}

/** `<txid>:<vout>`, the key a picker row and a selection share. */
export function outpointOf(coin: { txid: string; vout: number }): string {
  return `${coin.txid}:${coin.vout}`;
}

/**
 * What a coin card needs besides the preview: the fee rate the coins are priced
 * at (named in "too small at 5 sat/vB"), whether the SDK's links may be shown
 * (they point at the mainnet explorers, cat21.space and ordpool.space), and the
 * rune etching txids resolved so far (a rune line links once its etching is known).
 */
interface FundingPickerContext {
  feeRate: number | null;
  mainnet: boolean;
  runeEtchingTxids: Readonly<Record<string, string>>;
}

export interface FundingPickerRow {
  /** Every string of the card, from the SDK (`coinCardView`), rendered verbatim. */
  card: CoinCardView;
  /** Whether the radio is enabled. */
  pickable: boolean;
  /**
   * Why the radio is disabled: `'cannot-fund'` with the SDK's
   * `disabledReason`, or `'unknown-content'` for a coin whose scan failed or
   * named nothing, whose card content line already says so.
   */
  held: 'cannot-fund' | 'unknown-content' | null;
  /** The content lines name assets (not "Plain bitcoin" or what is unknown about the coin). */
  namedAssets: boolean;
}

export interface FundingPickerModel {
  rows: FundingPickerRow[];
  /** Approve is held until the person picks: the picker opens on its own. */
  mustChoose: boolean;
  /** Why the coin the person picked was replaced, or null (`droppedPickLine`). */
  dropped: string | null;
}

/**
 * A coin whose scan failed or named nothing stays unpickable here, though the
 * SDK card offers it: once picked, the dialog's notice for that coin would
 * name no asset, and a notice that does not say what is on the coin is not a
 * notice (HQ "Never let a user spend an asset to the miners by accident"). It
 * becomes pickable when the notice for such a pick says what is unknown about it.
 */
function contentUnknown(candidate: FundingCandidate): boolean {
  if (candidate.bucket === 'failed') return true;
  return candidate.bucket === 'assets' && !namesAssets(candidate.assets);
}

/**
 * The coin picker, decided purely from the preview (the SDK's candidates,
 * recommendation, per-coin fees and resolved pick) and rendered from the SDK's
 * `coinCardView`. `null` when there is nothing to choose from: no settled
 * preview, or no covering coin.
 */
export function describeFundingPicker(
  state: FundingPreviewState,
  context: FundingPickerContext
): FundingPickerModel | null {
  if (
    state.status === 'not-applicable' ||
    state.status === 'loading' ||
    state.status === 'error' ||
    state.status === 'scanning'
  ) {
    return null;
  }
  const { candidates, recommended, recommendationStatus, candidateFees, droppedSelection } =
    state.picker;
  if (candidates.length === 0) return null;
  const pickedOutpoint = state.fundingUtxo ? outpointOf(state.fundingUtxo) : null;
  const recommendation = { status: recommendationStatus, recommended };
  const rows = candidates.map(candidate => {
    const fee =
      candidateFees.find(row => row.txid === candidate.txid && row.vout === candidate.vout) ?? null;
    const view = coinCardView(candidate, {
      feeRate: context.feeRate,
      recommendation,
      pickedOutpoint,
      fee,
      runeEtchingTxid: name => context.runeEtchingTxids[name] ?? null,
    });
    const card = context.mainnet
      ? view
      : { ...view, contentLines: view.contentLines.map(line => ({ ...line, href: null })) };
    const held = pickerHold(card, candidate);
    const namedAssets = candidate.bucket === 'assets' && namesAssets(candidate.assets);
    return { card, pickable: held == null, held, namedAssets };
  });
  return {
    rows,
    mustChoose: state.status === 'expert-required' && state.cause === 'named-assets',
    dropped: droppedPickLine(droppedSelection),
  };
}

function pickerHold(card: CoinCardView, candidate: FundingCandidate): FundingPickerRow['held'] {
  if (card.disabledReason != null) return 'cannot-fund';
  if (contentUnknown(candidate)) return 'unknown-content';
  return null;
}

/** Rune names whose etching links the picker resolves: the runes on every candidate. */
export function fundingPickerRuneNames(state: FundingPreviewState): string[] {
  if (!('picker' in state)) return [];
  return state.picker.candidates.flatMap(candidate =>
    candidate.bucket === 'assets' ? (candidate.assets?.runeNames ?? []) : []
  );
}

/**
 * The notice to show beside the error of a click, so the dialog carries one
 * problem box per decision (FAMILY_UX "a screen stays calm"). The click's
 * error is the answer to that attempt: a cap error from the policy gate
 * (checked before anything is funded), or the funding error, which says what
 * the "can't fund" notice says. So an `insufficient` notice steps back while
 * the error shows; the error clears on the next Approve. Every other notice
 * stays: `checking` and `unavailable` say why Approve is held, and the asset
 * notices name what a click would spend.
 */
export function noticeBesideError(
  model: FundingNoticeModel,
  hasError: boolean
): FundingNoticeModel {
  if (hasError && model.kind === 'insufficient') return { kind: 'none' };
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
