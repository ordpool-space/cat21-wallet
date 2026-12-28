import { hex } from '@scure/base';
import {
  type AnnotatedFundingUtxo,
  type AssetConsentRequest,
  type CandidateFeeRow,
  CatUtxoRefusedError,
  type CoreFundingUtxo,
  type DroppedSelection,
  type FundingPinContent,
  type FundingRecommendation,
  type InscribeInputError,
  KnownOrdinalWalletType,
  type MintCoreParams,
  type MintSimulationResult,
  type MintStatus,
  type NamedCoinContent,
  type ToldSentence,
  assetConsentFactsOf,
  expertRequiredCause,
  previewMint,
  readBidAcceptContent,
  simulateCreateBid,
  simulateTransfer,
} from 'ordpool-sdk/core';

import { namesOnCoin } from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import type {
  FundingCosts,
  FundingPreviewState,
  MintLanding,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import {
  countsEverything,
  unreadCoinSentence,
} from '@app/features/cat21-confirmation/counted-assets';
import { accountOwnAddresses } from '@background/cat21/account-own-addresses';
import {
  type Cat21RpcDeps,
  type WalletFundingUtxo,
  resolveWalletFundingTopology,
  walletNetworkToSdkNetwork,
} from '@background/cat21/cat21-rpc.service';
import type {
  Cat21Intent,
  Cat21MintIntent,
  Cat21PlaceBidIntent,
  Cat21TransferIntent,
} from '@background/cat21/types';

import { transferConsentKey } from './consent-outlook';

/**
 * The manual pre-approve funding preview for the three actions that spend a
 * funding coin: mint, transfer and buy. Each runs the SDK's preview
 * (`previewMint`, `simulateTransfer`, `simulateCreateBid`) with the same
 * inputs its execute repeats (`executeMint` / `executeTransfer` /
 * `createAsk`), so the notice and the CTA gate describe exactly what Approve
 * funds. The resolved coin is returned for the confirm route to pin into that
 * execute. create-ask (an ask) and accept-bid (the buyer funded it) spend
 * no funding coin, so they have no preview.
 *
 * The confirm route hands over only an intent already bound to its declared
 * action (`declaredCat21Intent`), so telling the kinds apart by shape here
 * (`bidSats` → buy, `priceSats` / `bidPsbt` → no funding coin, `catId` →
 * transfer, else mint) agrees with that declaration.
 */

type FundingPreviewIntent =
  | { kind: 'mint'; intent: Cat21MintIntent }
  | { kind: 'transfer'; intent: Cat21TransferIntent }
  | { kind: 'place_bid'; intent: Cat21PlaceBidIntent };

function classifyFundingIntent(intent: Cat21Intent): FundingPreviewIntent | null {
  if ('bidSats' in intent) return { kind: 'place_bid', intent };
  if ('priceSats' in intent || 'bidPsbt' in intent) return null;
  if ('catId' in intent) return { kind: 'transfer', intent };
  return { kind: 'mint', intent };
}

/**
 * Whether the manual preview runs for this intent. The preview drives the human
 * dialog only; an autonomous intent auto-confirms without it, so previewing it
 * is a wasted simulate + scan.
 */
export function fundingPreviewApplies(intent: Cat21Intent | undefined): intent is Cat21Intent {
  return intent != null && intent.mode !== 'autonomous' && classifyFundingIntent(intent) != null;
}

/**
 * Notice data. On `asset-notice` it comes from the coin that will ACTUALLY be
 * spent (the simulate's resolved pick), not from the recommendation; the two
 * differ once an explicit pick exists. On `expert-required` nothing is spent,
 * so it comes from the recommended coin the block is about, together with the
 * SDK's cause for the block.
 */
function toPreviewState(sim: {
  assetConsentRequest?: AssetConsentRequest | null;
  /** A transfer's: the inputs its request was computed for (`transferConsentKey`). */
  consentKey?: string;
  /** A transfer's: what on the cat's coin stays the wallet's own. */
  catCoinStays?: ToldSentence[];
  /** A mint's: what the new cat lands on. */
  mintLanding?: MintLanding;
  /**
   * The SDK's `recommendedUsable` (a mint's preview runs the landing check);
   * true for a preview without one.
   */
  recommendedUsable: boolean;
  status: MintStatus;
  pick: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  recommendation: FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>;
  candidateFees: CandidateFeeRow[];
  droppedSelection: DroppedSelection | null;
  costs: FundingCosts;
}): FundingPreviewState {
  const { status, pick, recommendation, costs } = sim;
  const picker = {
    candidates: recommendation.candidates,
    recommended: recommendation.recommended,
    recommendationStatus: recommendation.status,
    candidateFees: sim.candidateFees,
    droppedSelection: sim.droppedSelection,
    recommendedUsable: sim.recommendedUsable,
  };
  if (status === 'expert-required') {
    return {
      status,
      assets: recommendation.recommended?.assets ?? null,
      fundingUtxo: pick,
      cause: expertRequiredCause(recommendation),
      picker,
      costs,
      assetConsentRequest: sim.assetConsentRequest ?? null,
      consentKey: sim.consentKey,
      catCoinStays: sim.catCoinStays,
      mintLanding: sim.mintLanding,
    };
  }
  return {
    status,
    assets: status === 'asset-notice' ? (pick?.assets ?? null) : null,
    fundingUtxo: pick,
    cause: null,
    picker,
    costs,
    assetConsentRequest: sim.assetConsentRequest ?? null,
    consentKey: sim.consentKey,
    catCoinStays: sim.catCoinStays,
    mintLanding: sim.mintLanding,
  };
}

/**
 * The transfer/buy cat, or `null` when it cannot be resolved (not owned, data
 * failed to load). There is no fee to show then, so the preview is a failed
 * one: it holds Approve and is read again.
 */
function resolveCatOrNull(deps: Cat21RpcDeps, catId: string) {
  try {
    return deps.resolveCatUtxo(catId);
  } catch {
    return null;
  }
}

/**
 * The account and network a preview is for, as a key: its fee belongs to the
 * transaction of this account alone.
 */
export function previewedAccountKey(deps: Cat21RpcDeps) {
  const { network, paymentAddress, ordinalsAddress } = deps.getAccountContext();
  return `${network}:${paymentAddress}:${ordinalsAddress}`;
}

/**
 * The coin of the cat a transfer or buy is previewed with, as a key, or null
 * while it is not known and for a mint. A preview made without the cat, or with
 * the cat on another coin, is not the answer for this one.
 */
export function previewedCatKey(intent: Cat21Intent | undefined, deps: Cat21RpcDeps) {
  if (!fundingPreviewApplies(intent) || !('catId' in intent)) return null;
  const cat = resolveCatOrNull(deps, intent.catId);
  return cat && `${cat.txid}:${cat.vout}:${cat.value}`;
}

/**
 * The names a bid's preview applies ord's accept rule with: everything on the
 * seller's coin. What the rule still refuses then (runes, unknown content, an
 * item away from the coin's first sat) holds Approve before the click. The
 * names the bid carries are checked at execute, after the SDK gate has
 * checked their shape; the preview never reads them, so an agent's malformed
 * names reach the gate and its typed reason. The read is the SDK's
 * (`readBidAcceptContent`), so a failed read is refused as unknown
 * content (`CatUtxoRefusedError`) like any refused coin.
 */
async function coinNames(
  deps: Cat21RpcDeps,
  cat: { txid: string; vout: number }
): Promise<NamedCoinContent> {
  const content = await readBidAcceptContent(
    deps.catUtxoContent,
    `${cat.txid}:${cat.vout}`,
    'create-bid'
  );
  return namesOnCoin(content.assets);
}

/**
 * Run the preview for one intent. `selection` is the coin the person picked in
 * the coin picker, or null; the SDK resolves it (`describeFundingPick`) and
 * reports in `droppedSelection` when it had to replace it.
 */
export async function simulateFundingPreview(
  intent: Cat21Intent,
  deps: Cat21RpcDeps,
  selection: (CoreFundingUtxo & FundingPinContent) | null
): Promise<FundingPreviewState> {
  try {
    // Coins that came free again pay only when the others do not, or when picked.
    let leavesOut = false;
    const others = await simulateFundingPreviewOrThrow(
      intent,
      {
        ...deps,
        async spendableUtxos(address) {
          const coins = await deps.spendableUtxos(address);
          const kept = coins.filter(coin => !coin.isFreedAgain || isCoin(coin, selection));
          leavesOut = kept.length < coins.length;
          return kept;
        },
      },
      selection
    );
    if (!leavesOut || paysWithoutHelp(others)) return others;
    return await simulateFundingPreviewOrThrow(intent, deps, selection);
  } catch (err) {
    // A cat UTXO the SDK refuses to move funds nothing, and the preview's read
    // may refuse while the cat line's read did not (a failed `/inscription`
    // read is unknown content): hold Approve like any failed preview. When the
    // cat line shows the refusal, the dialog shows that line alone.
    if (err instanceof CatUtxoRefusedError) {
      return err.reason === 'content-unknown'
        ? { status: 'error' }
        : { status: 'error', certain: true };
    }
    throw err;
  }
}

/** Whether the action could be paid if `heldCoins` were free as well. */
export async function wouldPayWith(
  heldCoins: readonly WalletFundingUtxo[],
  intent: Cat21Intent,
  deps: Cat21RpcDeps
): Promise<boolean> {
  const state = await simulateFundingPreviewOrThrow(
    intent,
    {
      ...deps,
      spendableUtxos: async address => [...(await deps.spendableUtxos(address)), ...heldCoins],
    },
    null
  );
  if (state.status !== 'ready' && state.status !== 'asset-notice') return false;
  return !state.mintLanding?.refusal;
}

function isCoin(coin: CoreFundingUtxo, other: CoreFundingUtxo | null): boolean {
  return coin.txid === other?.txid && coin.vout === other.vout;
}

/** Whether a coin pays that nobody has to decide about: 'ready' is a coin that carries nothing. */
function paysWithoutHelp(state: FundingPreviewState): boolean {
  return state.status === 'not-applicable' || state.status === 'ready';
}

async function simulateFundingPreviewOrThrow(
  intent: Cat21Intent,
  deps: Cat21RpcDeps,
  selection: (CoreFundingUtxo & FundingPinContent) | null
): Promise<FundingPreviewState> {
  const classified = intent.mode === 'autonomous' ? null : classifyFundingIntent(intent);
  if (classified == null) return { status: 'not-applicable' };
  const ctx = deps.getAccountContext();
  // Without an address, its key or the cat there is no fee to show.
  if (!ctx.paymentPublicKey) return { status: 'error' };
  const ports = {
    utxos: { spendableUtxos: deps.spendableUtxos },
    scan: { classify: deps.classifyOutpoint },
    catUtxoContent: deps.catUtxoContent,
  };
  const common = {
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: walletNetworkToSdkNetwork(ctx.network),
    paymentPublicKey: hex.decode(ctx.paymentPublicKey),
    paymentAddress: ctx.paymentAddress,
    fundingTopology: resolveWalletFundingTopology(ctx.paymentAddress, ctx.ordinalsAddress),
    selectedFundingUtxo: selection,
  };

  if (classified.kind === 'place_bid') {
    const buy = classified.intent;
    // The cat lands at the buyer's ordinals address; execute denies without one.
    if (!ctx.ordinalsAddress) return { status: 'error' };
    const cat = resolveCatOrNull(deps, buy.catId);
    if (cat == null) return { status: 'error' };
    const names = await coinNames(deps, cat);
    const sim = await simulateCreateBid(
      {
        ...common,
        buyerReceiveAddress: ctx.ordinalsAddress,
        sellerPaymentAddress: buy.sellerPaymentAddress,
        targetCat: {
          txid: cat.txid,
          vout: cat.vout,
          value: cat.value,
          scriptPubKey: cat.scriptPubKey,
        },
        expectedCatIds: names.catIds,
        expectedInscriptionIds: names.inscriptionIds,
        priceSats: buy.bidSats,
        feeRatePerVbyte: buy.feeRate,
      },
      ports
    );
    return toPreviewState({
      recommendedUsable: true,
      status: sim.status,
      pick: sim.buyerFundingUtxo,
      recommendation: sim.recommendation,
      candidateFees: sim.candidateFees,
      droppedSelection: sim.droppedSelection,
      costs: {
        vsize: sim.vsize,
        feeSats: sim.feeSats,
        changeSats: sim.changeSats,
        absorbedSubDustSats: sim.absorbedSubDustSats,
        catSats: cat.value,
      },
    });
  }

  if (classified.kind === 'transfer') {
    const transfer = classified.intent;
    // The cat rides input 0 at the ordinals address; execute denies without it.
    if (!ctx.ordinalsPublicKey || !ctx.ordinalsAddress) return { status: 'error' };
    const cat = resolveCatOrNull(deps, transfer.catId);
    if (cat == null) return { status: 'error' };
    const params = {
      ...common,
      ordinalsPublicKey: hex.decode(ctx.ordinalsPublicKey),
      ordinalsAddress: ctx.ordinalsAddress,
      catUtxo: { txid: cat.txid, vout: cat.vout, value: cat.value },
      expectedCatId: transfer.catId,
      recipientAddress: transfer.recipient,
      feeRatePerVbyte: transfer.feeRate,
    };
    // A cat coin that carries more than the cat's sat is refused with the
    // request a person may confirm. The preview reads that request and runs
    // again under it, only to price the transaction: nothing is signed here,
    // and execute gets the person's own confirmation or none.
    const sim = await simulateTransfer(params, ports).catch((err: unknown) => {
      if (err instanceof CatUtxoRefusedError && err.consentRequest) {
        return simulateTransfer(
          { ...params, assetConsents: [{ token: err.consentRequest.token }] },
          ports
        );
      }
      throw err;
    });
    return toPreviewState({
      assetConsentRequest: sim.assetConsentRequest,
      consentKey: transferConsentKey(
        transfer.recipient,
        `${cat.txid}:${cat.vout}`,
        transfer.feeRate
      ),
      catCoinStays: sim.landingInfoDetails,
      recommendedUsable: true,
      status: sim.status,
      pick: sim.fundingUtxo,
      recommendation: sim.recommendation,
      candidateFees: sim.candidateFees,
      droppedSelection: sim.droppedSelection,
      costs: {
        vsize: sim.vsize,
        feeSats: sim.feeSats,
        changeSats: sim.changeSats,
        absorbedSubDustSats: sim.absorbedSubDustSats,
        catSats: null,
      },
    });
  }

  const mint = classified.intent;
  const mintParams: MintCoreParams = {
    ...common,
    recipientAddress: mint.recipient,
    feeRatePerVbyte: mint.feeRate,
    // A tip changes the coverage target and coin pick; mirror execute.
    tip:
      mint.tip && mint.tip.value > 0
        ? { address: mint.tip.address, valueSats: mint.tip.value }
        : undefined,
    // The account's own addresses, from its context (never the intent), as
    // the execute passes them.
    ownAddresses: accountOwnAddresses(ctx),
  };
  // The new cat lands on the funding coin's first sat. The SDK's preview
  // returns a refusal of that sat beside the priced coins (previewMint). A
  // refusal a person may confirm carries the requests: the preview runs again
  // under them, only to price the transaction. A refusal no confirmation
  // lifts keeps the coins, so the dialog offers another one.
  // Each attempt reads the landing as it is (a run without confirmations),
  // then prices it under the requests that run gave. When the request has
  // changed between the two runs, the priced run refuses (the SDK's
  // `asset-consent-stale`, a confirmation the wallet gave itself, not the
  // person): the landing is read again, so the sentence and the box shown are
  // the SDK's for the request as it is now. A request still changing after
  // that gives no request to show: a failed preview.
  for (let attempt = 0; attempt < MINT_PREVIEW_ATTEMPTS; attempt += 1) {
    const unconfirmed = await previewMint(mintParams, ports);
    if (!unconfirmed.refusal) {
      return mintPreviewState(unconfirmed.simulation, landingOf(unconfirmed.simulation, null));
    }
    const facts = assetConsentFactsOf(unconfirmed.refusal);
    if (!facts) return hardLanding(unconfirmed.simulation, unconfirmed.refusal);
    const priced = await previewMint(
      { ...mintParams, assetConsents: facts.requests.map(request => ({ token: request.token })) },
      ports
    );
    if (!priced.refusal) {
      return mintPreviewState(priced.simulation, landingOf(priced.simulation, facts.userMessage));
    }
    if (!assetConsentFactsOf(priced.refusal)) {
      return hardLanding(priced.simulation, priced.refusal);
    }
  }
  return { status: 'error' };
}

/**
 * How often the mint preview reads the landing and prices it, so a request
 * that changed once (another answer between two reads) is shown as it is now;
 * a request that keeps changing is not settled by more reads.
 */
const MINT_PREVIEW_ATTEMPTS = 2;

/** A refusal no confirmation lifts: its sentence, no box, the coins kept for another pick. */
function hardLanding(sim: MintSimulationResult, refusal: InscribeInputError): FundingPreviewState {
  return mintPreviewState(sim, {
    info: sim.landingInfoDetails,
    requests: [],
    message: null,
    refusal: refusal.userMessage,
    ...(refusal.code === 'funding-inscription-not-found' ? { isRefusalOpen: true } : {}),
  });
}

/**
 * The landing of a priced run: its information lines, its requests and the
 * sentence asking for them. A request that counts assets it cannot list all of
 * is none: nobody could say what leaves, so the coin reads as one that was not
 * read and another one has to pay.
 */
function landingOf(sim: MintSimulationResult, message: string | null): MintLanding {
  const uncounted = sim.assetConsentRequests.find(
    request => !countsEverything(request.statementDetails)
  );
  if (uncounted) {
    return {
      info: sim.landingInfoDetails,
      requests: [],
      message: null,
      refusal: unreadCoinSentence(uncounted.outpoint),
    };
  }
  return {
    info: sim.landingInfoDetails,
    requests: sim.assetConsentRequests,
    message: sim.assetConsentRequests.length > 0 ? message : null,
    refusal: null,
  };
}

/** The preview state of a mint's run, with what its new cat lands on. */
function mintPreviewState(
  sim: MintSimulationResult,
  mintLanding: MintLanding
): FundingPreviewState {
  return toPreviewState({
    mintLanding,
    recommendedUsable: sim.recommendedUsable,
    status: sim.status,
    pick: sim.fundingUtxo,
    recommendation: sim.recommendation,
    candidateFees: sim.candidateFees,
    droppedSelection: sim.droppedSelection,
    costs: {
      vsize: sim.vsize,
      feeSats: sim.feeSats,
      changeSats: sim.changeSats,
      absorbedSubDustSats: sim.absorbedSubDustSats,
      catSats: null,
    },
  });
}
