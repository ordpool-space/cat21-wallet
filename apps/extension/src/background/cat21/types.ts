/**
 * Shared types for the internal Cat21 RPC surface.
 *
 * The four mutating cat21 operations have protocol-level intent
 * shapes (`Cat21MintIntent`, `Cat21TransferIntent`,
 * `Cat21CreateAskIntent`, `Cat21AcceptBidIntent`) defined in
 * `ordpool-sdk/core`. The wallet imports them verbatim and adds an
 * optional `mode` tag (manual vs autonomous) that's the wallet's
 * transport-routing concern, not part of the protocol.
 *
 * Validation: `validateCat21Operation` from the SDK is the single
 * bulletproof gate. Every rejection reason maps to a closed-set
 * named variant; the downstream rpc-service maps SDK reasons onto
 * its own `Cat21RpcDenyReason` union. The discriminated-union
 * return type from the gate is the runtime witness that validation
 * ran; no branded type or out-of-band marker needed.
 *
 * Per CLAUDE.md HARD RULE #6, the typed `cat21_*` actions live on the
 * internal `Cat21RpcService` only, reachable from two transports:
 * the wallet popup UI (Path 2) and the MCP NMH bridge (Path 3). The
 * browser surface (`window.Cat21Provider`) never sees these types.
 */
import type {
  AssetConsentFacts,
  AssetConsentRequest,
  AssetSpendNotPermittedErrorJson,
  CatUtxoAsset,
  CatUtxoContent,
  CatUtxoRefusalReason,
  CatUtxoUnknownCause,
  FundingBlockedErrorJson,
  FundingSelectionChangedErrorJson,
  Cat21AcceptBidIntent as SdkCat21AcceptBidIntent,
  Cat21CreateAskIntent as SdkCat21CreateAskIntent,
  Cat21MintIntent as SdkCat21MintIntent,
  Cat21PlaceBidIntent as SdkCat21PlaceBidIntent,
  Cat21TransferIntent as SdkCat21TransferIntent,
  SentenceCount,
} from 'ordpool-sdk/core';

import type { SendRefusal } from '@shared/cat21/send-refusals';

/* ------------------------------- Intents ------------------------------- */

/** Optional transport-routing hint the wallet's mode-resolver reads. */
interface WalletModeTag {
  /** Defaults to `'manual'` when omitted. */
  mode?: 'autonomous' | 'manual';
}

export type Cat21MintIntent = SdkCat21MintIntent & WalletModeTag;
export type Cat21TransferIntent = SdkCat21TransferIntent & WalletModeTag;
export type Cat21CreateAskIntent = SdkCat21CreateAskIntent & WalletModeTag;
export type Cat21AcceptBidIntent = SdkCat21AcceptBidIntent & WalletModeTag;

/**
 * Wallet buy intent = the SDK's `Cat21PlaceBidIntent` (catId, bidSats,
 * sellerPaymentAddress, feeRate, expectedInscriptionIds: the fields the SDK
 * gate validates)
 * plus two wallet-only fields:
 *   - `mode`: transport-routing hint (manual vs autonomous).
 *   - `catNumber`: the headline cat number, known from the ask-link /
 *     by-number lookup on the buy page. The SDK intent carries only the
 *     cat id (`catId`, the mint txid); the orderbook bid DTO needs the cat number
 *     for display and as the bid's `headlineCatNumber`; the bid's `cats`
 *     bundle is every cat on the seller's coin (`bidCatBundle`). The SDK
 *     gate ignores this extra field.
 */
export type Cat21PlaceBidIntent = SdkCat21PlaceBidIntent & WalletModeTag & { catNumber: number };

export type Cat21Intent =
  | Cat21MintIntent
  | Cat21TransferIntent
  | Cat21CreateAskIntent
  | Cat21AcceptBidIntent
  | Cat21PlaceBidIntent;

/**
 * What the policy gate needs about an action that the intent alone does not
 * carry, resolved by the service before the gate runs:
 *   - `spendSats`: transfer's real outflow, the whole resolved cat UTXO value.
 *   - `counterpartyAddresses`: who the action trades with, as the SDK names
 *     them. Accept-bid: `buyerAddresses` of the validated bid PSBT. Buy:
 *     `createBidCounterparties` (the seller's payment address and the
 *     address the cat sits at). Absent, the translation lists the intent's
 *     own addresses, which for accept-bid is none, so an allowlist denies.
 */
export interface Cat21ResolvedActionFacts {
  spendSats?: number;
  counterpartyAddresses?: string[];
}

/**
 * What a signature may do with a cat. Every own input on the ordinals address
 * is a cat leaving the wallet, whatever its sat value, so it is signed only
 * for the purpose the service declares, derived from the intent (`Cat21RpcService`):
 *   - `no-cat` (mint, buy): no own ordinals input at all;
 *   - `cat-sale` (accept_bid): the cat on input 0 at `catOutpoint`, a price at
 *     or above the policy's floor, and the seller's balance grows by at least
 *     that price: what the PSBT pays the payment address minus every own
 *     input, the cat coin included, as ord's `wallet offer accept` checks
 *     (`balance_change == amount`), so output 1 pays price plus the cat coin;
 *   - `cat-transfer`: the cat on input 0 at `catOutpoint`, its whole coin as
 *     output 0 to `recipientAddress`, which a non-empty counterparty
 *     allowlist must name (the account's ordinals address always passes).
 * Either way output 0 carries at least one sat, so the cat's first sat lands
 * there, and never goes to the payment address, where the cat would be spent
 * as a fee later. What the background signer cannot see: further cats or inscriptions on
 * the same coin (the pipeline's cat UTXO content check refuses those) and a
 * cat on the payment address (the protected bucket of the BTC send flow).
 */
export type SignPurpose =
  | { kind: 'no-cat' }
  | { kind: 'cat-sale'; catOutpoint: { txid: string; vout: number }; priceSats: number }
  | {
      kind: 'cat-transfer';
      catOutpoint: { txid: string; vout: number };
      recipientAddress: string;
    };

/* ----------------------------- Result types ---------------------------- */

/**
 * Discriminated success union. Mint, transfer, and accept-bid return a
 * `broadcast` outcome (txid + channel). `cat21_create_ask` returns a
 * `ask` outcome: it does NOT broadcast, it emits a structured ask
 * the agent can publish to an orderbook. Buyers later send back a
 * bid PSBT, which the seller signs+broadcasts via cat21_accept_bid.
 * `cat21_place_bid` returns a `bid` outcome: the wallet built + buyer-signed a
 * bid PSBT and POSTed it to the orderbook as a bid. No chain broadcast;
 * the seller accepts + broadcasts.
 */
// HACK -- Cat21: removed `export` (pre-wired for iter 10/11 consumers (popup pages + agent-policy store); restore on wire-up). HARD RULE #5: restore on consumer wire-up.
type Cat21RpcSuccess = Cat21RpcBroadcastSuccess | Cat21RpcAskSuccess | Cat21RpcBidSuccess;

// HACK -- Cat21: removed `export` (pre-wired for iter 10/11 consumers (popup pages + agent-policy store); restore on wire-up). HARD RULE #5: restore on consumer wire-up.
interface Cat21RpcBroadcastSuccess {
  kind: 'broadcast';
  txid: string;
  channel: 'mempool';
  /**
   * What moved with the cat: every cat and ord inscription on the cat's sat,
   * as the SDK read it before signing (`CatUtxoContent.assets`). Set on a
   * transfer and an accept; a mint moves no cat UTXO and has none. A person
   * sees the same list in the dialog before approving.
   */
  catUtxoAssets?: CatUtxoAsset[];
  /**
   * Set only when the coin could not be read completely: there may have been more on it
   * than `catUtxoAssets` lists. A bid has no such field, because a bid on a coin that
   * could not be read completely is refused.
   */
  catUtxoReadInPart?: true;
}

/**
 * `cat21_place_bid` outcome. The wallet built a bid PSBT (input 0 = the
 * seller's cat, unsigned; inputs 1..N = buyer-funded, SIGHASH_ALL-signed),
 * signed the buyer's inputs, and POSTed it to the orderbook as a bid. The
 * seller later accepts + broadcasts it. Not a chain tx: there is no txid
 * yet; the `psbtBase64` is the artifact the seller signs, and doubles as a
 * shareable accept-link (bids are public, SDK/HQ HARD RULE).
 */
export interface Cat21RpcBidSuccess {
  kind: 'bid';
  /** Headline cat number the bid targets. */
  catNumber: number;
  /** Net sats bid to the seller. */
  bidSats: number;
  /** Cat UTXO the bid pins (PSBT input 0). */
  catTxid: string;
  catVout: number;
  /** The buyer-signed bid PSBT, base64. */
  psbtBase64: string;
  /** What the bid buys with the cat: every cat and ord inscription on its sat (`CatUtxoContent.assets`). */
  catUtxoAssets: CatUtxoAsset[];
}

export interface Cat21RpcAskSuccess {
  kind: 'ask';
  /**
   * The buyer reconstructs the seller-input bytes (`value`, `scriptPubKey`)
   * from cat21-ord's `/output/<txid>:<vout>` before constructing a bid
   * PSBT. That's deliberate: the buyer must not trust seller-asserted UTXO
   * bytes; verifying against chain is the right cryptographic posture, and
   * keeps the ask shape minimal. Publishing this ask publishes the
   * ownership outpoint pre-trade (a buyer can resolve `catId → outpoint`
   * via cat21-ord regardless, so no incremental leak vs. publishing the
   * catId itself; future work may add commit-reveal asks for sellers
   * who want stealth).
   */
  ask: {
    catId: string;
    sellerUtxo: { txid: string; vout: number };
    priceSats: number;
    paymentAddress: string;
  };
}

/**
 * Typed deny reasons. The union mirrors the categories the mode resolver,
 * invariants, and broadcaster can each surface. Surface-specific
 * sub-reasons (`spend-above-action-cap`, `wrong-postage`, etc.) live on
 * the SDK side and are nested in `detail`.
 */
export type Cat21RpcDenyReason =
  | 'intent-shape-invalid'
  | 'intent-invariant-violated'
  | 'agent-disabled'
  | 'policy-denied'
  | 'transport-not-trusted-for-autonomous'
  | 'inbound-bid-mismatch'
  | 'funding-selection-changed'
  | 'asset-spend-not-permitted'
  | 'cat-utxo-refused'
  /** A coin is not what its previous transaction says; nothing was signed. */
  | 'coin-details-differ'
  /**
   * Whether the transaction went out is unknown: the request is out but its
   * answer did not come in time (the background relay's bound, or the MCP
   * host's), so the popup can still sign and broadcast it; or the bitcoin API
   * answered a broadcast in a way the node may have taken (the SDK's
   * `BroadcastOutcomeUnknownError`). Check the wallet's transactions before
   * trying again.
   */
  | 'result-unknown'
  | 'broadcast-failed';

/**
 * Why a cat UTXO did not move, with what was read on it: the SDK's
 * `CatUtxoRefusedError` as data. `message` is the SDK's sentence naming the
 * assets (`userMessage`, which names a cat by its number where ord's own
 * wording names an id); a person sees it in the dialog as the denial's
 * `detail`, an agent gets the same fields with the text for an agent
 * (`answerForAgent`).
 */
interface Cat21CatUtxoRefusal {
  outpoint: string;
  reason: CatUtxoRefusalReason;
  message: string;
  /**
   * Every asset read on the coin. With `content-unknown` that is what was read before
   * the read failed, so there may be more on it, and one whose own record could not be
   * read has neither a number nor a place (`number` and `satpoint` are null).
   */
  assets: CatUtxoAsset[];
  runeNames: string[];
  /** How much of each rune sits on the coin; null when ord reported no runes map. */
  runeBalances: CatUtxoContent['runeBalances'];
  /** Every rare sat read on the coin, with its place on it, also when the rest could not be read. */
  rareSats: CatUtxoContent['rareSats'];
  /** The coin carries more rare sats than `rareSats` lists. */
  moreRareSats: boolean;
  /**
   * The cats the reason is about, by cat id (mint txid): the one named twice,
   * the ones on the coin but not named, the named ones not on it, the ones
   * away from the coin's first sat. Empty on every other reason.
   */
  catIds: string[];
  /** The ord inscriptions the reason is about, by inscription id, as `catIds`. */
  inscriptionIds: string[];
  /**
   * Why the content is unknown, set exactly for `content-unknown`: the read got
   * no answer, an index answered with an error status, an index has not
   * indexed the coin, or an asset has no place on it. Null for every other
   * reason. Only `not-indexed` means waiting for the indexes helps.
   */
  unknownCause: CatUtxoUnknownCause | null;
}

type Cat21AnotherCoinNeeded = Pick<
  AssetConsentRequest,
  'outpoint' | 'items' | 'moreRareSats' | 'unchecked'
> & {
  message: string;
};

/**
 * The busy API took nothing: the node never received the transaction, so
 * sending it again after `retryAfterSeconds` is safe (the SDK's
 * `BroadcastNotSentError`; null seconds when the API named none).
 */
export interface Cat21BroadcastNotSent {
  retryAfterSeconds: number | null;
}

// HACK -- Cat21: removed `export` (pre-wired for iter 10/11 consumers (popup pages + agent-policy store); restore on wire-up). HARD RULE #5: restore on consumer wire-up.
export interface Cat21RpcDenied {
  reason: Cat21RpcDenyReason;
  detail?: string;
  /**
   * Every asset behind a count in `detail` ("12 inscriptions"), in the order the
   * person's window lists them; absent when `detail` counts nothing.
   */
  detailCounts?: SentenceCount[];
  /**
   * Structured funding-decision facts, present only when a funding
   * expert-block stopped the flow. A person sees a coin picker; an agent on
   * the NMH bridge gets the same `cause`, recommended coin and every
   * candidate as plain JSON, so it decides from data instead of parsing the
   * prose in `detail`. Mirrors the SDK's `FundingBlockedError.toJSON()`.
   */
  funding?: FundingBlockedErrorJson;
  /**
   * Structured facts for a `funding-selection-changed` denial: the pinned
   * funding coin the preview showed is gone or no longer covers, so the flow
   * stopped before signing rather than silently spending a coin the user never
   * confirmed. Carries which pick was dropped (and why) plus the fresh
   * recommendation, so the human re-confirms and an agent re-decides from data.
   * Mirrors the SDK's `FundingSelectionChangedError.toJSON()`.
   */
  fundingSelectionChanged?: FundingSelectionChangedErrorJson;
  /**
   * Structured facts for an `asset-spend-not-permitted` denial: the funding
   * coin that would have been spent carries assets and the path's policy is
   * `'refuse'` (autonomous, or a manual click whose notice named no coin).
   * Carries that coin with its named assets and the recommendation with every
   * candidate, so an agent sees exactly what a person's notice shows. Mirrors
   * the SDK's `AssetSpendNotPermittedError.toJSON()`.
   */
  assetSpendNotPermitted?: AssetSpendNotPermittedErrorJson;
  /**
   * Structured facts for a `cat-utxo-refused` denial: the cat UTXO carries
   * something on another sat than the cat, runes, no cat, or content the
   * indexes cannot place, so nothing was signed.
   */
  catUtxoRefused?: Cat21CatUtxoRefusal;
  /**
   * Set on every refusal that carries a confirmation request (a cat coin's
   * transfer or accept, a mint's landing): the request a person sees in the
   * dialog, word for word, with the refusal's code and sentence
   * (`assetConsentFactsOf`). An agent never confirms; it reports. A request that nobody
   * can confirm is no such request: its refusal carries `anotherCoinNeeded` instead.
   */
  consentFacts?: AssetConsentFacts;
  /**
   * Set when a mint that a person approves reaches a paying coin whose assets nobody can
   * list in full: no confirmation lifts that, another coin has to pay. `message` is the
   * sentence of the dialog. `items` are the named assets that leave, `moreRareSats` lists
   * the rare sats the scan named, of which some may leave, and `unchecked` is set for a
   * coin that could not be read. An autonomous mint stops at the choice of the coin
   * (`funding`, `assetSpendNotPermitted`) and never carries this.
   */
  anotherCoinNeeded?: Cat21AnotherCoinNeeded;
  /**
   * The SDK's text for an agent, where it is not the sentence in `detail`.
   * `answerForAgent` puts it in place of that sentence; it never leaves the wallet as
   * a field of its own.
   */
  textForAgent?: string;
  /**
   * Set on a `broadcast-failed` denial when the API was busy and the node never
   * received the transaction: an agent may send it again after the seconds, as
   * the person's sentence in `detail` says.
   */
  broadcastNotSent?: Cat21BroadcastNotSent;
  /**
   * Set on a `broadcast-failed` denial when the wallet itself did not send: its own code,
   * which no text of a server can carry.
   */
  sendRefusal?: SendRefusal;
  /**
   * Set when a mint of an agent is refused for earlier transactions to its recipient that may
   * have been sent: their txids.
   */
  earlierTxids?: string[];
}

export type Cat21RpcResult =
  | { ok: true; value: Cat21RpcSuccess }
  | { ok: false; value: Cat21RpcDenied };
