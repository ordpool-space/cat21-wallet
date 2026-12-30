import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import {
  type AssetConsent,
  type AssetConsentRequest,
  type AssetSpendNotPermittedErrorJson,
  type BidCatBundleRefusalReason,
  type BidCreateSignPort,
  BroadcastNotSentError,
  type BroadcastOutcome,
  BroadcastOutcomeUnknownError,
  type BroadcastPort,
  Cat21BidValidation,
  type Cat21BidValidationResult,
  Cat21GateResources,
  Cat21OperationGateConfig,
  Cat21TransferCatInput,
  type CatId,
  type CatUtxoAsset,
  type CatUtxoContent,
  type CatUtxoContentPort,
  CatUtxoRefusedError,
  CoinDetailsDifferError,
  type ContentScanPort,
  type CoreFundingUtxo,
  type CreateBidArtifact,
  type ExecuteFundingOptions,
  type FundingBlockedErrorJson,
  type FundingPinContent,
  type FundingSelectionChangedErrorJson,
  InscribeInputError,
  type InscriptionId,
  KnownOrdinalWalletType,
  NBSP,
  type NamedCoinContent,
  Network,
  type SentenceCount,
  type SignPort,
  type ToldSentence,
  type UtxoClassification,
  type UtxosPort,
  type WalletAddressTopology,
  acceptConsentContext,
  assertBidAcceptable,
  assertCatUtxoConsented,
  assertPinnedFundingHeld,
  assertSettleMatchesBid,
  assetConsentFactsOf,
  bidCatBundle,
  catUtxoConsentRequest,
  catUtxoStayInfo,
  // The SDK's createBid is the BUYER-side bid builder (cat21_place_bid),
  // distinct from this service's own createAsk (the seller's ask,
  // cat21_create_ask).
  createBid,
  createBidCounterparties,
  errorMessage,
  executeMint,
  executeTransfer,
  isAssetSpendNotPermittedError,
  isFundingBlockedError,
  isFundingNotReadyError,
  isFundingSelectionChangedError,
  isOneAddressWallet,
  parseCatId,
  previewMint,
  readBidCatUtxo,
  readCatUtxoForAccept,
  toPaymentAddress,
  toScureNetwork,
  validateCat21Operation,
} from 'ordpool-sdk/core';

import { type SendRefusal, SendRefusedError } from '@shared/cat21/send-refusals';
import { limitsRefusalSentence, withLimitsSentence } from '@shared/cat21/stored-agent-policy';

import { anotherCoinNeeded } from '@app/features/cat21-confirmation/counted-assets';

import { accountOwnAddresses } from './account-own-addresses';
import { textForAgent } from './answer-for-agent';
import { validateAcceptBid } from './builders/accept-bid-validator';
import { buildAsk } from './builders/ask-builder';
import {
  AgentModeFlag,
  Cat21Transport,
  ModeResolverError,
  resolveSigningMode,
} from './mode-resolver';
import type {
  Cat21AcceptBidIntent,
  Cat21BroadcastNotSent,
  Cat21CreateAskIntent,
  Cat21Intent,
  Cat21MintIntent,
  Cat21PlaceBidIntent,
  Cat21ResolvedActionFacts,
  Cat21RpcDenied,
  Cat21RpcDenyReason,
  Cat21RpcResult,
  Cat21TransferIntent,
  SignPurpose,
} from './types';

/**
 * A pinned funding coin: its outpoint and value plus what the pre-approve
 * notice showed on it (`bucket`, `assets`). The SDK honours the pin only while
 * the coin carries nothing beyond that; a bare asset coin is refused.
 */
type FundingPinCoin = CoreFundingUtxo & FundingPinContent;

/**
 * Alias for the SDK's cat-bearing-UTXO type. Kept under the wallet's
 * old name so callers / specs that referenced `TransferUtxo` continue
 * to type-check without churn. New code should use the SDK type
 * directly.
 */
// HACK -- Cat21: removed `export` (pre-wired for iter 10/11 consumers (popup pages + agent-policy store); restore on wire-up). HARD RULE #5: restore on consumer wire-up.
type TransferUtxo = Cat21TransferCatInput;

/** An action as its dialog declares it: three are paid from a funding coin, two are not. */
type FundedOrFreeAction =
  | { kind: 'mint'; intent: Cat21MintIntent }
  | { kind: 'transfer'; intent: Cat21TransferIntent }
  | { kind: 'place_bid'; intent: Cat21PlaceBidIntent }
  | { kind: 'create_ask' | 'accept_bid' };

/**
 * Active-account context the service needs to build a signable PSBT.
 * The dispatcher (background page) resolves this at call time from the
 * wallet's Redux state and passes it in, which keeps `Cat21RpcService`
 * pure-functional in its dependencies.
 */
export interface Cat21AccountContext {
  /** Sender's own payment address. Change (and buyer change) returns here. */
  paymentAddress: string;
  /**
   * The account's payment public key, hex (33-byte compressed). The SDK
   * core's input adapter derives the funding input's PSBT shape from
   * `paymentPublicKey + paymentAddress`. Optional so gate-only callers /
   * legacy specs stay valid; the core flows fail closed with a typed
   * reason when it's absent.
   */
  paymentPublicKey?: string;
  /**
   * The account's ordinals (taproot) address. On `cat21_place_bid` the cat
   * lands here (bid output 0) per ordinal theory, and it's the
   * buyer identity the orderbook keys the bid on. Optional because mint /
   * bid flows never need it; `buy`/`transfer` fail closed with a typed
   * reason when it's absent.
   */
  ordinalsAddress?: string;
  /**
   * The account's ordinals public key, hex (33-byte compressed; the SDK
   * x-only-normalises it for taproot). Needed for `transfer` (the cat
   * input 0 lives at the ordinals address) and `accept_bid` (the
   * seller signs input 0). Optional for the same reason as above.
   */
  ordinalsPublicKey?: string;
  /** Network the account is operating on. */
  network: 'mainnet' | 'testnet' | 'regtest';
  /**
   * Operation-kind allowlist sourced from the per-account
   * `AgentPolicy.allowedOperations` (with the `cat21_` prefix
   * stripped to match the SDK gate's bare-name convention). When
   * set and non-empty, the SDK structural gate rejects any other
   * operation kind with `operation-kind-not-allowed`. Empty or
   * unset = permissive (default).
   */
  allowedOperations?: readonly ('mint' | 'transfer' | 'create_ask' | 'accept_bid' | 'place_bid')[];
}

/**
 * Signed-tx bundle the broadcaster expects. The signer (popup-confirm
 * or silent) takes a PSBT and produces this; the orchestrator hands it
 * to the broadcast callback.
 */
export interface SignedTx {
  hex: string;
  weight: number;
}

export interface BroadcastResult {
  txid: string;
  channel: 'mempool';
}

/** A funding coin, with the mark of one an earlier transaction of this wallet spent. */
export interface WalletFundingUtxo extends CoreFundingUtxo {
  isFreedAgain?: boolean;
}

/**
 * Constructor-injected dependencies. All wallet-side state lives behind
 * callbacks so the service stays pure and the spec can stub each
 * dependency cleanly. The background-page dispatcher wires the real
 * implementations at startup.
 */
export interface Cat21RpcDeps {
  getAccountContext(): Cat21AccountContext;
  agentMode: AgentModeFlag;
  /**
   * The per-account cap gate. `resolved` carries what the service resolved
   * and the intent does not (`Cat21ResolvedActionFacts`): transfer's real
   * spend (the resolved cat UTXO value), and the counterparties of
   * accept-bid and buy as the SDK names them.
   */
  evaluateAgentPolicy(
    intent: Cat21Intent,
    resolved?: Cat21ResolvedActionFacts
  ): { allowed: true } | { allowed: false; reason: string; detail?: string };
  /**
   * The account's spendable funding UTXOs (the `available` bucket, not
   * cat-bearing). The SDK core does its own content-checked selection +
   * fee over this list, so the wallet never picks by a size heuristic.
   * Backs the core's `UtxosPort`. A coin marked `isFreedAgain` pays only when no
   * other one does.
   */
  spendableUtxos(address: string): Promise<WalletFundingUtxo[]>;
  /**
   * Content-safety verdict for one outpoint (`<txid>:<vout>`): the SDK's
   * four-class scan (inscriptions, runes and rare sats from full ord at
   * ord.ordpool.space, cats from cat21-ord), returning `has-assets` with
   * the named assets, or `clean`. Rejects on a scan failure; the core
   * treats a failed scan as not-auto (expert-mode), never as clean. Backs
   * the core's `ContentScanPort`.
   *
   * `signal` is the caller's own for this scan; without it the scan ends with
   * whoever holds these deps (the dialog, the agent call).
   */
  classifyOutpoint(outpoint: string, signal?: AbortSignal): Promise<UtxoClassification>;
  /**
   * Reads what sits on a cat UTXO (every cat and ord inscription with its
   * satpoint, and the runes), from both indexes: the SDK's
   * `inspectCatUtxoViaOrd`. Transfer, buy and accept refuse a cat UTXO that
   * carries anything on another sat than the cat, runes, or content the
   * indexes cannot place (`assertCatUtxoMovable`). Rejects on a read failure,
   * which the SDK refuses like unknown content. Backs the core's
   * `CatUtxoContentPort`.
   */
  catUtxoContent: CatUtxoContentPort;
  /**
   * Looks up the wallet's UTXO that carries the given cat. Throws if the
   * active account does not own this cat (cat21-ord lookup mismatch).
   */
  resolveCatUtxo(catId: string): TransferUtxo;
  /**
   * Manual-mode signer: opens the cat21-themed popup, awaits user click.
   *
   * `inputIndexes` constrains the wallet to sign ONLY those input
   * positions. This is the security boundary against an inbound PSBT
   * that interleaves buyer-funded UTXOs the seller's key could
   * coincidentally sign.
   *
   * Pass `'all'` for mint and transfer: those PSBTs are wallet-built,
   * every input is one of ours, every input is meant to be signed.
   * (Both flows are CAT-21 mints, `lockTime=21` set by their builder,
   * so SIGHASH_ALL on every input also locks the marker in.)
   *
   * Pass `[0]` for accept-bid: the PSBT comes from a buyer, the
   * seller's key must touch ONLY the cat-bearing input at index 0.
   * Whatever lockTime the buyer set is committed to by the seller's
   * signature too; that's by design; per the policy in HARD RULE #1,
   * we accept inbound as-is.
   */
  signWithConfirmation(
    psbt: Uint8Array,
    intent: Cat21Intent,
    inputIndexes: 'all' | number[]
  ): Promise<SignedTx>;
  /**
   * Manual-mode ask publish: opens a "Publish ask for cat X?"
   * popup, awaits the user click. Resolves on confirm, rejects on cancel.
   * Autonomous mode skips this callback entirely.
   */
  confirmAskPublication(intent: Cat21CreateAskIntent): Promise<void>;
  /**
   * Delegate into the SDK's `validateCat21BidPsbt`. Wired by the
   * dispatcher at startup; tests stub it. Returning a typed validation
   * result keeps the service untyped against ordpool-sdk's exports.
   * Per HARD RULE #1 we accept any inbound lockTime; the validator only
   * checks the price + payment-address + sighash invariants, never
   * locktime.
   */
  validateBidPsbt(args: {
    psbt: Uint8Array;
    expectedSellerUtxo: { txid: string; vout: number };
    floorPriceSats: number;
    expectedSellerPaymentAddress: string;
    network: 'mainnet' | 'testnet' | 'regtest';
  }): Cat21BidValidation;
  /**
   * Autonomous-mode signer: signs without prompting.
   *
   * Same `inputIndexes` semantics as `signWithConfirmation`: `'all'`
   * for wallet-built CAT-21 mint txs (mint, transfer); `[0]` for
   * accept-bid where the PSBT was buyer-built. `purpose` says what the
   * signature may do with a cat, derived by this service from the intent and
   * what it resolved (`SignPurpose`): mint moves none, transfer moves the
   * resolved cat coin to the intent's recipient, accept sells the seller's
   * expected cat coin at the expected price.
   */
  signSilently(
    psbt: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): Promise<SignedTx>;
  /**
   * Bid signer. Signs ONLY the buyer's funding inputs
   * (`inputIndexes` = 1..N) with SIGHASH_ALL and returns the
   * HALF-signed PSBT bytes. Does NOT finalize: input 0 (the seller's
   * cat) stays unsigned for the seller to sign at accept time. Never
   * broadcasts; the artifact is a bid, not a chain tx.
   *
   * Distinct from `signWithConfirmation` / `signSilently`, which
   * finalize + return a broadcastable `{ hex, weight }`. A bid
   * PSBT can't be finalized (input 0 is unsigned), so buy needs its
   * own no-finalize signer. Both Path 2 (popup consent) and Path 3
   * (autonomous) use this same dep; the mode gate already ran in the
   * pipeline.
   */
  signBidInputs(psbt: Uint8Array, inputIndexes: number[]): Promise<Uint8Array>;
  /**
   * Broadcast dispatcher, one-to-one with the core's `BroadcastPort`
   * (finalized-tx hex in, `{txid, channel}` out). The wiring sends it to
   * the network's bitcoin API.
   */
  broadcast(signedTxHex: string): Promise<BroadcastResult>;
  /**
   * Posts a buyer-signed bid PSBT to the CAT-21 Orderbook as a bid.
   * The buyer's SIGHASH_ALL signatures on inputs 1..N authenticate the
   * bid's spend; the POST itself is session-guarded by a BIP-322 token
   * proving control of the buyer's ordinals address (the bid upsert key),
   * so a rival cannot overwrite it. Wired to the orderbook client; tests stub
   * it. Throws on rejection (mapped Orderbook error).
   */
  postBid(args: Cat21PostBidArgs): Promise<void>;
  /**
   * The signed bid of an earlier try of this very request whose post failed, or null
   * (`createKeptBids`). It is posted again as it is, and no other coin is signed for.
   */
  keptBid(): Cat21PostBidArgs | null;
  /**
   * Publishes an ask to the CAT-21 Orderbook under a session token that
   * proves control of the seller's ordinals address. The service calls it for
   * `cat21_create_ask` over MCP, after the ownership and cat-unit checks;
   * the sell form publishes through the same pipeline (`askPublisher`)
   * with its own progress screen. Throws when the orderbook does not take it.
   */
  publishAsk(args: Cat21PublishAskArgs): Promise<void>;
}

/** Arguments the service hands `publishAsk`. */
interface Cat21PublishAskArgs {
  network: 'mainnet' | 'testnet' | 'regtest';
  catId: string;
  sellerUtxo: { txid: string; vout: number };
  priceSats: number;
  paymentAddress: string;
  ordinalsAddress: string;
}

/**
 * Arguments the service hands `postBid`. Field-for-field the orderbook
 * bid DTO minus the network-string ↔ enum translation the client does.
 * A bid whose post failed is kept in this form (`Cat21RpcDeps.keptBid`).
 */
export interface Cat21PostBidArgs {
  network: 'mainnet' | 'testnet' | 'regtest';
  catTxid: string;
  catVout: number;
  /** Cat numbers on the UTXO (buyer-observed, from cat21-ord's index, not a size heuristic). */
  cats: number[];
  headlineCatNumber: number;
  bidSats: number;
  /** Where the cat lands (bid output 0): the buyer's ordinals address. */
  buyerOrdinalsAddress: string;
  /** Where buyer change lands (output 2): the buyer's payment address. */
  buyerPaymentAddress: string;
  /** Where the sale proceeds land (output 1), from the ask/permalink. */
  sellerPaymentAddress: string;
  /** The buyer-signed bid PSBT, base64. */
  psbtBase64: string;
}

/**
 * The internal handler that serves Cat21's typed RPC surface for
 * Path 2 (wallet popup UI) and Path 3 (MCP NMH bridge).
 *
 * Per CLAUDE.md HARD RULE #6 this service is NEVER reachable from
 * the browser provider. It is only constructed in the extension
 * background page and dispatched to via `chrome.runtime` (Path 2) or
 * the NMH message bridge (Path 3). The architecture fitness spec at
 * `apps/extension/src/__architecture__/architecture.spec.ts` enforces
 * this invariant at the source-tree level.
 *
 * Every method follows the same pipeline (CLAUDE.md "Cat21 RPC
 * architecture"):
 *
 *   1. runGate: SDK validateCat21Operation; returns discriminated resources
 *   2. resolveModeOrFail: autonomous vs manual, gated by policy + transport
 *   3. Build PSBT via the SDK builder (wallet owns the bytes)
 *   4. Post-build assertions (already inside the builder)
 *   5. signAndBroadcast: sign (silent or popup-confirmed) then dispatch
 *
 * Every method takes a `transport` argument because the mode resolver
 * needs it. The dispatcher computes transport from the chrome.runtime
 * port object; the service does NOT trust the caller to declare it.
 */
/**
 * What an accepted bid pays the seller, as `acceptBid` validates it: the
 * price, and the value of the seller's input, the coin the cat sits on, which
 * output 1 pays back with the price (`buildProceedsLedger` takes both).
 */
export type AcceptBidProceeds = Pick<
  Cat21BidValidationResult,
  'pricePaidSats' | 'sellerInputValueSats'
>;

/** What a seller confirms before accepting a bid, and what they are told stays theirs. */
export interface AcceptBidConsent {
  request: AssetConsentRequest | null;
  stays: ToldSentence[];
}

export class Cat21RpcService {
  constructor(private readonly deps: Cat21RpcDeps) {}

  /* ── SDK-core port adapters ─────────────────────────────────────────
   * Each maps one `Cat21RpcDeps` callback onto the framework-agnostic
   * core's injected port. The core owns the shared select → fee → build
   * → sign → broadcast sequencing; these adapters own the wiring. */

  /** Spendable-funding source for the core's content-checked selection. */
  private utxosPort(): UtxosPort {
    return { spendableUtxos: address => this.deps.spendableUtxos(address) };
  }

  /** Four-class content scan (inscriptions, runes, rare sats, cats). */
  private contentScanPort(): ContentScanPort {
    return { classify: outpoint => this.deps.classifyOutpoint(outpoint) };
  }

  /**
   * Mode-aware signer. Built from the mode the pipeline already
   * resolved (never re-resolved): manual → popup-confirm signer,
   * autonomous → silent signer. Both finalize and return `{hex, weight}`.
   * A signer failure is wrapped as `SignError` so `mapCoreError` maps it
   * to `broadcast-failed` (not `funding-pick-failed`). What `beforeSigning`
   * throws refuses the action as it is, and nothing is signed.
   */
  private signPort(
    mode: 'autonomous' | 'manual',
    intent: Cat21Intent,
    purpose: SignPurpose,
    beforeSigning?: () => Promise<void>
  ): SignPort {
    return {
      sign: async (psbt, inputIndexes) => {
        await beforeSigning?.();
        try {
          return mode === 'manual'
            ? await this.deps.signWithConfirmation(psbt, intent, inputIndexes)
            : await this.deps.signSilently(psbt, inputIndexes, purpose);
        } catch (err) {
          throw new SignError(errorDetail(err), sendRefusalOf(err));
        }
      },
    };
  }

  /**
   * Broadcast adapter, one-to-one with the core's `BroadcastPort`
   * (hex in, `{txid, channel}` out). A broadcast the node may have taken
   * passes as the SDK's `BroadcastOutcomeUnknownError` (`result-unknown`);
   * any other failure is wrapped as `BroadcastError`.
   */
  private broadcastPort(): BroadcastPort {
    return {
      broadcast: async signedTxHex => {
        try {
          return await this.deps.broadcast(signedTxHex);
        } catch (err) {
          if (err instanceof BroadcastOutcomeUnknownError) throw err;
          throw new BroadcastError(errorDetail(err), notSentFacts(err), sendRefusalOf(err));
        }
      },
    };
  }

  /**
   * Bid signer: signs ONLY the buyer's funding inputs (1..N)
   * without finalizing: input 0 (the seller's cat) stays unsigned for
   * the seller. Used by the core's `createBid` (the `cat21_place_bid` path).
   */
  private bidCreateSignPort(): BidCreateSignPort {
    return {
      signBuyerInputs: async (psbt, buyerInputIndexes) => {
        try {
          return await this.deps.signBidInputs(psbt, buyerInputIndexes);
        } catch (err) {
          throw new SignError(errorDetail(err));
        }
      },
    };
  }

  /**
   * `cat21_mint` delegates the full select → fee → build → sign →
   * broadcast sequence to the SDK core's `executeMint`. The core runs
   * content-checked funding selection over whatever the wallet's
   * `ContentScanPort` reports; the wallet wires the four-class scan
   * (`classifyOutpoint`: inscriptions, runes and rare sats from full ord,
   * cats from cat21-ord), so the core sees every named asset on a funding
   * coin. The daily cap is booked by the signer, before it signs.
   */
  async mint(
    intent: Cat21MintIntent,
    transport: Cat21Transport,
    /**
     * The coin the manual pre-approve preview showed (see `fundingSelection`):
     * the asset coin the notice named, the SDK's own choice, or the coin the
     * human picked, each with what the preview saw on it. Pinned into
     * `executeMint` so execution spends exactly that coin; if it is gone, no
     * longer covers, or now carries anything the preview did not show
     * (`contents-changed`), the SDK throws `FundingSelectionChangedError`
     * BEFORE signing rather than substituting another coin the user never saw.
     * Omitted or `null` means the `'refuse'` policy: an asset coin is refused.
     * Only the manual confirm route supplies it; autonomous has no preview, so
     * it pins nothing.
     */
    selectedFundingUtxo?: FundingPinCoin | null,
    /**
     * The person's confirmations of what the new cat lands on (the funding
     * coin's first sat already carries an inscription that leaves the
     * wallet): `AssetConsentRequest` tokens from the manual confirm dialog's
     * click. In autonomous mode they are denied before anything is built.
     */
    assetConsents: readonly AssetConsent[] = []
  ): Promise<Cat21RpcResult> {
    const opened = this.openPipeline({ kind: 'mint', intent }, transport);
    if ('result' in opened) return opened.result;
    const { mode, accountCtx } = opened;
    const consentDenial = consentsNotAllowed(assetConsents, mode);
    if (consentDenial) return consentDenial;

    const paymentPublicKey = accountCtx.paymentPublicKey;
    if (!paymentPublicKey) {
      return denied('intent-invariant-violated', 'no-payment-public-key');
    }

    const funding = fundingSelection(mode, accountCtx, selectedFundingUtxo);
    const params = {
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: walletNetworkToSdkNetwork(accountCtx.network),
      paymentPublicKey: hex.decode(paymentPublicKey),
      paymentAddress: accountCtx.paymentAddress,
      recipientAddress: intent.recipient,
      feeRatePerVbyte: intent.feeRate,
      tip:
        intent.tip && intent.tip.value > 0
          ? { address: intent.tip.address, valueSats: intent.tip.value }
          : undefined,
      // The account's own addresses, from its context, never from the intent:
      // what lands there is told as information and needs no confirmation.
      ownAddresses: accountOwnAddresses(accountCtx),
      ...funding.params,
    };
    // One answer per coin for the mint and for the check of its confirmations.
    const reads = {
      utxos: { spendableUtxos: readOnce(this.utxosPort().spendableUtxos) },
      scan: { classify: readOnce(this.contentScanPort().classify) },
      // What already sits on the funding coin's first sat, where the new cat lands.
      catUtxoContent: {
        inspectCatUtxo: readOnce(outpoint => this.deps.catUtxoContent.inspectCatUtxo(outpoint)),
      },
    };
    let out: BroadcastOutcome & { feeSats: number };
    try {
      out = await executeMint(
        { ...params, assetConsents },
        {
          ...reads,
          // A mint moves no cat. The SDK signs with a token of any request, also of one
          // the dialog has no box for.
          sign: this.signPort(mode, intent, { kind: 'no-cat' }, async () => {
            if (assetConsents.length > 0) await assertBoxForEachRequest(params, reads);
          }),
          broadcast: this.broadcastPort(),
        },
        funding.options
      );
    } catch (err) {
      return mapCoreError(err);
    }

    return { ok: true, value: { kind: 'broadcast', txid: out.txid, channel: out.channel } };
  }

  /**
   * `cat21_transfer` delegates the full select → fee → build → sign →
   * broadcast sequence to the SDK core's `executeTransfer`. The cat UTXO
   * rides input 0 (at the ordinals address) and is preserved whole; the
   * fee comes from a content-checked funding coin at inputs 1..N. The
   * core signs `'all'` (every input is wallet-owned).
   */
  async transfer(
    intent: Cat21TransferIntent,
    transport: Cat21Transport,
    /**
     * The fee coin the manual pre-approve preview showed; same contract as
     * `mint`'s pin. Only the manual confirm route
     * supplies it; autonomous has no preview, so it pins nothing.
     */
    selectedFundingUtxo?: FundingPinCoin | null,
    /**
     * The person's confirmations of what leaves with the cat coin beyond the
     * cat's sat (`AssetConsentRequest` tokens). Only the manual confirm
     * dialog's click gives them; in autonomous mode they are denied before
     * anything is built.
     */
    assetConsents: readonly AssetConsent[] = []
  ): Promise<Cat21RpcResult> {
    const opened = this.openTransfer(intent, transport);
    if ('result' in opened) return opened.result;
    const { mode, accountCtx, catUtxo } = opened;
    const consentDenial = consentsNotAllowed(assetConsents, mode);
    if (consentDenial) return consentDenial;

    const paymentPublicKey = accountCtx.paymentPublicKey;
    const ordinalsPublicKey = accountCtx.ordinalsPublicKey;
    const ordinalsAddress = accountCtx.ordinalsAddress;
    if (!paymentPublicKey) {
      return denied('intent-invariant-violated', 'no-payment-public-key');
    }
    if (!ordinalsPublicKey || !ordinalsAddress) {
      return denied('intent-invariant-violated', 'no-ordinals-key');
    }

    // The SDK core derives the cat's input-0 script from ordinalsAddress
    // + ordinalsPublicKey (its API doesn't take the cat's real
    // scriptPubKey). So transfer only works when the cat actually lives
    // at THIS account's ordinals address. A cat received at a different
    // address would otherwise build an input that doesn't match the UTXO
    // and fail at broadcast; deny early with a clear reason instead.
    const scureNet = toScureNetwork(walletNetworkToSdkNetwork(accountCtx.network));
    const ordinalsScript = btc.OutScript.encode(btc.Address(scureNet).decode(ordinalsAddress));
    if (hex.encode(catUtxo.scriptPubKey) !== hex.encode(ordinalsScript)) {
      return denied(
        'intent-invariant-violated',
        'cat-not-at-ordinals-address: the SDK transfer path requires the cat to live at this account’s ordinals address'
      );
    }

    const funding = fundingSelection(mode, accountCtx, selectedFundingUtxo);
    let out: Awaited<ReturnType<typeof executeTransfer>>;
    try {
      out = await executeTransfer(
        {
          walletType: KnownOrdinalWalletType.cat21wallet,
          network: walletNetworkToSdkNetwork(accountCtx.network),
          ordinalsPublicKey: hex.decode(ordinalsPublicKey),
          ordinalsAddress,
          paymentPublicKey: hex.decode(paymentPublicKey),
          paymentAddress: accountCtx.paymentAddress,
          catUtxo: { txid: catUtxo.txid, vout: catUtxo.vout, value: catUtxo.value },
          expectedCatId: intent.catId,
          recipientAddress: intent.recipient,
          feeRatePerVbyte: intent.feeRate,
          assetConsents,
          ...funding.params,
        },
        {
          utxos: this.utxosPort(),
          scan: this.contentScanPort(),
          catUtxoContent: this.deps.catUtxoContent,
          // The cat that leaves is the coin resolved above and built as input
          // 0; it goes to the intent's recipient.
          sign: this.signPort(mode, intent, {
            kind: 'cat-transfer',
            catOutpoint: { txid: catUtxo.txid, vout: catUtxo.vout },
            recipientAddress: intent.recipient,
          }),
          broadcast: this.broadcastPort(),
        },
        funding.options
      );
    } catch (err) {
      return mapCoreError(err);
    }

    return {
      ok: true,
      value: {
        kind: 'broadcast',
        txid: out.txid,
        channel: out.channel,
        ...movedWithTheCat(out.catUtxoContent),
      },
    };
  }

  /**
   * `cat21_create_ask` lists an owned cat for sale. Does NOT broadcast a
   * Bitcoin transaction. Pipeline:
   *
   *   1. validateCat21Operation({ kind: 'create_ask', intent })
   *   2. resolveSigningMode(...)
   *   3. resolveCatUtxo(catId): proves wallet owns the cat
   *   4. readBidCatUtxo(cat UTXO, expectedInscriptionIds): ord's accept
   *      rule with the names the ask gives, so a coin an accept would
   *      refuse is never listed (`cat-utxo-refused`)
   *   5. confirmAskPublication(intent): manual mode only
   *   6. buildAsk({ intent, sellerUtxo })
   *   7. over MCP: publishAsk(ask) to the orderbook, under a session for
   *      the account's ordinals address (the sell form publishes after this
   *      returns, showing each step)
   *   8. Return `{ ok: true, value: { kind: 'ask', ask: { ... } } }`.
   *
   * No PSBT, no broadcast. Buyers later construct a bid PSBT the
   * seller signs and broadcasts via cat21_accept_bid.
   */
  async createAsk(
    intent: Cat21CreateAskIntent,
    transport: Cat21Transport
  ): Promise<Cat21RpcResult> {
    const opened = this.openPipeline({ kind: 'create_ask', intent }, transport);
    if ('result' in opened) return opened.result;
    const { mode, accountCtx, resources } = opened;

    let catUtxo: TransferUtxo;
    try {
      catUtxo = this.deps.resolveCatUtxo(resources.catId);
    } catch (err) {
      return denied('intent-invariant-violated', `cat-utxo-resolve-failed: ${errorDetail(err)}`);
    }

    // An ask offers the coin an accept will hand over, so it passes the
    // rule the accept applies (`readBidCatUtxo` with the names, ord's
    // `offer accept`): every cat and ord inscription on the coin is named, no
    // runes, nothing away from the coin's first sat. A coin the accept would
    // refuse is refused now, before the ask is published.
    try {
      await readBidCatUtxo(
        {
          expectedSellerUtxo: { txid: catUtxo.txid, vout: catUtxo.vout },
          expectedCatIds: resources.expectedCatIds,
          expectedInscriptionIds: resources.expectedInscriptionIds,
        },
        this.deps.catUtxoContent,
        'ask'
      );
    } catch (err) {
      return mapCoreError(err);
    }

    // Over MCP the wallet publishes under the account's ordinals address, so
    // an account without one is refused before the person is asked.
    const ordinalsAddress = accountCtx.ordinalsAddress;
    if (transport === 'mcp-nmh' && !ordinalsAddress) {
      return denied(
        'intent-invariant-violated',
        'no-ordinals-address: active account has no taproot address to list under'
      );
    }
    // An ask pays the account's own payment address: one published with
    // another payout would draw bids this wallet never accepts (acceptBid
    // pays only its own address), so it could never be settled from here.
    if (intent.paymentAddress !== accountCtx.paymentAddress) {
      return denied(
        'intent-invariant-violated',
        "ask-payment-address-not-own: an ask pays the account's own payment address"
      );
    }

    if (mode === 'manual') {
      try {
        await this.deps.confirmAskPublication(intent);
      } catch (err) {
        return denied('broadcast-failed', `ask-cancelled: ${errorDetail(err)}`);
      }
    }

    const ask = buildAsk({
      intent,
      sellerUtxo: { txid: catUtxo.txid, vout: catUtxo.vout },
    });

    // Over MCP the wallet publishes the ask itself, signing the orderbook
    // session over its own fixed message; the agent supplies no text to sign.
    // The sell form publishes after this returns, showing each step.
    if (transport === 'mcp-nmh' && ordinalsAddress) {
      try {
        await this.deps.publishAsk({
          network: accountCtx.network,
          catId: ask.catId,
          sellerUtxo: ask.sellerUtxo,
          priceSats: ask.priceSats,
          paymentAddress: ask.paymentAddress,
          ordinalsAddress,
        });
      } catch (err) {
        return denied('broadcast-failed', `ask-publish-failed: ${errorDetail(err)}`);
      }
    }

    return { ok: true, value: { kind: 'ask', ask } };
  }

  /**
   * `cat21_accept_bid`: the wallet receives a bid PSBT from a buyer,
   * validates it against the seller's expected deal (`expectedCatId`,
   * `expectedPriceSats`, `expectedSellerUtxo`), signs input 0 (the
   * seller's cat input) with SIGHASH_ALL, and broadcasts.
   *
   * DELIBERATELY NOT migrated to the SDK core's `acceptBid` (unlike
   * mint / transfer / buy). The core's `acceptBid` signs via the SDK's
   * cat21wallet signer, which calls `window.Cat21Provider`, the
   * dapp-injected provider, absent in the extension background where this
   * service runs. accept-bid also has NO coin selection (the buyer
   * already funded the bid), so it gains nothing from the core's
   * content-checked selection. It keeps keychain signing here on purpose;
   * see CLAUDE.md HARD RULE #10.
   */
  async acceptBid(
    intent: Cat21AcceptBidIntent,
    transport: Cat21Transport,
    /**
     * The seller's confirmations of what leaves with the coin beyond the
     * names (runes, items not named, content that could not be checked).
     * Only the manual confirm dialog's click gives them.
     */
    assetConsents: readonly AssetConsent[] = []
  ): Promise<Cat21RpcResult> {
    // An autonomous accept never carries a confirmation: refused before the
    // coin is read. The resolved mode is checked again before signing.
    const autonomousConsent =
      intent.mode === 'autonomous' ? consentsNotAllowed(assetConsents, 'autonomous') : null;
    if (autonomousConsent) return autonomousConsent;
    // Gate, then validate the bid, then the policy: the allowlist checks the
    // buyers, and only the validated PSBT names them (`buyerAddresses`).
    const gated = this.gatePipeline({ kind: 'accept_bid', intent });
    if ('result' in gated) return gated.result;
    const { accountCtx } = gated;
    const psbtBytes = gated.resources.bidPsbtBytes;

    // Re-confirm wallet ownership of the cat. Catches three attacks
    // the SDK validator (input 0 == expectedSellerUtxo) cannot:
    //   1. Stale asks: seller transferred the cat between publishing
    //      the ask and signing acceptance; UTXO is now somewhere else.
    //   2. Wrong-cat asks: seller named cat #42 in the intent but
    //      the UTXO at expectedSellerUtxo actually holds cat #7.
    //   3. cat21-ord disagreeing with the seller's expectation.
    // The SDK validator pins INBOUND ↔ INTENT; this check pins
    // INTENT ↔ CHAIN-NOW.
    let catUtxo;
    try {
      catUtxo = this.deps.resolveCatUtxo(gated.resources.catId);
    } catch (err) {
      return denied('intent-invariant-violated', `cat-utxo-resolve-failed: ${errorDetail(err)}`);
    }
    if (
      catUtxo.txid !== intent.expectedSellerUtxo.txid ||
      catUtxo.vout !== intent.expectedSellerUtxo.vout
    ) {
      return denied(
        'inbound-bid-mismatch',
        `expectedSellerUtxo ${intent.expectedSellerUtxo.txid}:${intent.expectedSellerUtxo.vout} disagrees with on-chain cat location ${catUtxo.txid}:${catUtxo.vout}`
      );
    }

    const validation = validateAcceptBid(
      {
        intent,
        psbtBytes,
        expectedSellerPaymentAddress: accountCtx.paymentAddress,
        network: accountCtx.network,
      },
      this.deps.validateBidPsbt
    );
    if (!validation.ok) {
      return bidMismatch(validation);
    }
    if (!namesCoinOfChain(psbtBytes, catUtxo)) return otherCoinNamed();

    // What the seller hands over: every cat and ord inscription on the coin,
    // each named in the intent (ord's `offer accept` rule). A name given
    // twice, nothing on the coin, a named item missing or an item away from
    // the coin's first sat refuses; runes, an unnamed item or unknown content
    // refuse unless the seller confirmed exactly what leaves to whom
    // (`assertCatUtxoConsented` against the bid's own outputs). Before any
    // signature.
    let catUtxoContent: CatUtxoContent;
    try {
      catUtxoContent = await this.readConsentedSellerCoin(
        intent,
        psbtBytes,
        gated.resources,
        assetConsents
      );
    } catch (err) {
      return mapCoreError(err);
    }

    const opened = this.resolvePipelineMode(gated, intent, transport, {
      counterpartyAddresses: validation.buyerAddresses,
    });
    if ('result' in opened) return opened.result;
    const { mode } = opened;
    const consentDenial = consentsNotAllowed(assetConsents, mode);
    if (consentDenial) return consentDenial;

    // Accepting a bid is a RECEIVE: the seller gives up the cat and the
    // buyer's inputs pay the fee, so the seller's BTC outflow is zero, and the
    // signer's booking (own inputs minus what returns to the payment address)
    // books nothing for it. A day of selling cannot burn the spend budget.
    const result = await this.signAndBroadcast({
      mode,
      psbt: psbtBytes,
      intent,
      inputIndexes: [0],
      // The cat sold is the coin cat21-ord sees the cat on now, checked above
      // to be the seller's expected coin, at the price the seller expects.
      purpose: {
        kind: 'cat-sale',
        catOutpoint: { txid: catUtxo.txid, vout: catUtxo.vout },
        priceSats: intent.expectedPriceSats,
      },
    });
    if (!result.ok || result.value.kind !== 'broadcast') return result;
    return { ok: true, value: { ...result.value, ...movedWithTheCat(catUtxoContent) } };
  }

  /**
   * `cat21_place_bid`: the BUYER side of the orderbook. The wallet builds a
   * bid PSBT for a listed cat, funds it from the buyer's own
   * UTXOs, signs ONLY the buyer inputs (1..N; input 0 is the seller's
   * cat, left unsigned), and POSTs the half-signed PSBT to the orderbook
   * as a bid. It does NOT broadcast; the seller accepts + broadcasts.
   *
   *   1. validateCat21Operation({ kind: 'place_bid', intent })
   *   2. resolveCatUtxo(catId): the seller's cat UTXO on-chain (value
   *      PRESERVED from cat21-ord + scriptPubKey)
   *   3. resolveSigningMode(...), the policy gate checking the seller's
   *      payment address and the cat's address (createBidCounterparties)
   *   4. createBid(...) via the SDK core: content-checked buyer
   *      funding selection, two-pass fee, bid PSBT, and buyer-input
   *      signing (SIGHASH_ALL on inputs 1..N; input 0 stays for the
   *      seller). No broadcast; the artifact is a bid.
   *   5. postBid(...): SIGHASH_ALL sigs auth the spend; the POST is
   *      session-guarded (BIP-322 token = the buyer's ordinals address)
   *   6. Return `{ kind: 'bid', ... }`.
   */
  async placeBid(
    intent: Cat21PlaceBidIntent,
    transport: Cat21Transport,
    /**
     * The buyer coin the manual pre-approve preview showed; same contract as
     * `mint`'s pin. Only the manual confirm
     * route supplies it; autonomous has no preview, so it pins nothing.
     */
    selectedFundingUtxo?: FundingPinCoin | null
  ): Promise<Cat21RpcResult> {
    const opened = this.openPlaceBid(intent, transport);
    if ('result' in opened) return opened.result;
    const { mode, accountCtx, resources, sellerCatUtxo } = opened;

    const paymentPublicKey = accountCtx.paymentPublicKey;
    // The cat lands at the buyer's ordinals (taproot) address. Fail
    // closed if the account has none, and never route a cat to a payment
    // address (would contaminate ordinal-safety accounting).
    const buyerReceiveAddress = accountCtx.ordinalsAddress;
    if (!paymentPublicKey) {
      return denied('intent-invariant-violated', 'no-payment-public-key');
    }
    if (!buyerReceiveAddress) {
      return denied(
        'intent-invariant-violated',
        'no-ordinals-address: active account has no taproot receive address for the cat'
      );
    }

    // Everything the bid can be refused for on the seller's coin is checked
    // before the buyer signs, because signing books the spend: ord's offer
    // rule with the bid's names first (as the core applies it), then the
    // bundle the orderbook needs (every cat on the coin in `cats`, the headline
    // among them). A refusal here books nothing.
    let sellerCoin: CatUtxoContent;
    try {
      sellerCoin = await assertBidAcceptable(
        this.deps.catUtxoContent,
        `${sellerCatUtxo.txid}:${sellerCatUtxo.vout}`,
        {
          catIds: resources.expectedCatIds,
          inscriptionIds: resources.expectedInscriptionIds,
        },
        'create-bid'
      );
    } catch (err) {
      return mapCoreError(err);
    }
    const plannedBundle = bidBundleOf(sellerCoin, intent);
    if (!plannedBundle.ok) return plannedBundle.result;

    const kept = this.deps.keptBid();
    if (kept && isForCoin(kept, sellerCatUtxo, plannedBundle.cats)) {
      return this.postSignedBid(kept, intent, sellerCoin);
    }

    // The SDK core builds + buyer-signs the bid: content-checked buyer
    // funding selection, two-pass fee, bid PSBT, and buyer-input
    // signing (SIGHASH_ALL on inputs 1..N; input 0 stays for the seller).
    // No broadcast: the artifact is a bid.
    const funding = fundingSelection(mode, accountCtx, selectedFundingUtxo);
    let artifact: CreateBidArtifact;
    try {
      artifact = await createBid(
        {
          walletType: KnownOrdinalWalletType.cat21wallet,
          network: walletNetworkToSdkNetwork(accountCtx.network),
          paymentPublicKey: hex.decode(paymentPublicKey),
          paymentAddress: accountCtx.paymentAddress,
          buyerReceiveAddress,
          sellerPaymentAddress: intent.sellerPaymentAddress,
          targetCat: {
            txid: sellerCatUtxo.txid,
            vout: sellerCatUtxo.vout,
            value: sellerCatUtxo.value,
            scriptPubKey: sellerCatUtxo.scriptPubKey,
          },
          // The bid names everything it buys (ord's `offer accept` rule, the
          // one the seller's accept applies); the core refuses a mismatch.
          expectedCatIds: resources.expectedCatIds,
          expectedInscriptionIds: resources.expectedInscriptionIds,
          priceSats: intent.bidSats,
          feeRatePerVbyte: intent.feeRate,
          ...funding.params,
        },
        {
          utxos: this.utxosPort(),
          scan: this.contentScanPort(),
          catUtxoContent: this.deps.catUtxoContent,
          signBid: this.bidCreateSignPort(),
        },
        funding.options
      );
    } catch (err) {
      return mapCoreError(err);
    }

    const psbtBase64 = Buffer.from(artifact.bidPsbt).toString('base64');

    // The bundle again, from the coin the core read while it built the bid:
    // what is posted names the coin as it was signed for.
    const bundle = bidBundleOf(artifact.catUtxoContent, intent);
    if (!bundle.ok) return bundle.result;

    return this.postSignedBid(
      {
        network: accountCtx.network,
        catTxid: sellerCatUtxo.txid,
        catVout: sellerCatUtxo.vout,
        cats: bundle.cats,
        headlineCatNumber: bundle.headlineCatNumber,
        bidSats: intent.bidSats,
        buyerOrdinalsAddress: buyerReceiveAddress,
        buyerPaymentAddress: accountCtx.paymentAddress,
        sellerPaymentAddress: intent.sellerPaymentAddress,
        psbtBase64,
      },
      intent,
      artifact.catUtxoContent
    );
  }

  private async postSignedBid(
    bid: Cat21PostBidArgs,
    intent: Cat21PlaceBidIntent,
    catUtxoContent: CatUtxoContent
  ): Promise<Cat21RpcResult> {
    try {
      await this.deps.postBid(bid);
    } catch (err) {
      return denied('broadcast-failed', `bid-post-failed: ${errorDetail(err)}`);
    }

    return {
      ok: true,
      value: {
        kind: 'bid',
        catNumber: intent.catNumber,
        bidSats: intent.bidSats,
        catTxid: bid.catTxid,
        catVout: bid.catVout,
        psbtBase64: bid.psbtBase64,
        catUtxoAssets: catUtxoContent.assets,
      },
    };
  }

  /**
   * Pipeline preamble: the SDK gate, then the signing mode (which also
   * enforces the per-account caps, both modes). Returns either the
   * early-return result (rejection) or the resolved `{ mode, accountCtx,
   * resources }`, `resources` narrowed to the kind passed in. `resolved`
   * goes to the cap gate (`Cat21ResolvedActionFacts`).
   */
  private openPipeline<K extends Cat21OperationKind>(
    operation: Cat21OperationOfKind<K>,
    transport: Cat21Transport,
    resolved?: Cat21ResolvedActionFacts
  ):
    | { result: Cat21RpcResult }
    | {
        mode: 'autonomous' | 'manual';
        accountCtx: Cat21AccountContext;
        resources: Cat21GateResourcesOfKind<K>;
      } {
    const gated = this.gatePipeline(operation);
    if ('result' in gated) return gated;
    return this.resolvePipelineMode(gated, operation.intent, transport, resolved);
  }

  /** A transfer's preamble: the gate, the cat's coin, then the caps on its whole value. */
  private openTransfer(intent: Cat21TransferIntent, transport: Cat21Transport) {
    // Resolve the cat UTXO up front (synchronous, cached): its value is the
    // transfer's real outflow (the whole UTXO moves to the recipient), and
    // the cap gate inside openPipeline must see it. The intent alone doesn't
    // carry it, so we feed it as the spend override; without it the amount
    // caps would undercount a large-value cat.
    // The gate first: the cat is read only under a cat id the gate accepted
    // (a malformed id or cat21-ord's key is refused with the gate's reason).
    const gated = this.gatePipeline({ kind: 'transfer', intent });
    if ('result' in gated) return gated;
    const cat = this.readCatUtxo(gated.resources.catId);
    if ('result' in cat) return cat;
    const opened = this.openPipeline({ kind: 'transfer', intent }, transport, {
      spendSats: cat.catUtxo.value,
    });
    return 'result' in opened ? opened : { ...opened, catUtxo: cat.catUtxo };
  }

  /** A bid's preamble: the gate, the seller's coin, then the caps with whom the bid pays. */
  private openPlaceBid(intent: Cat21PlaceBidIntent, transport: Cat21Transport) {
    const gated = this.gatePipeline({ kind: 'place_bid', intent });
    if ('result' in gated) return gated;
    // The seller's cat UTXO, resolved on-chain by cat21-ord (current
    // location + the seller's scriptPubKey; this is NOT our own cat).
    // That resolver is authoritative for where the cat lives right now,
    // so there's no separate "expected outpoint" to cross-check against
    // (unlike acceptBid, where the seller declares expectedSellerUtxo).
    // Resolved before the policy gate, which checks the address the cat
    // sits at as a counterparty, under the cat id the gate normalised. A
    // moved cat's current UTXO differs from its mint txid.
    const cat = this.readCatUtxo(gated.resources.catId);
    if ('result' in cat) return cat;
    const opened = this.resolvePipelineMode(gated, intent, transport, {
      counterpartyAddresses: createBidCounterparties({
        sellerPaymentAddress: intent.sellerPaymentAddress,
        targetCatScriptPubKey: cat.catUtxo.scriptPubKey,
        network: walletNetworkToSdkNetwork(gated.accountCtx.network),
      }),
    });
    return 'result' in opened ? opened : { ...opened, sellerCatUtxo: cat.catUtxo };
  }

  private readCatUtxo(catId: CatId): { result: Cat21RpcResult } | { catUtxo: TransferUtxo } {
    try {
      return { catUtxo: this.deps.resolveCatUtxo(catId) };
    } catch (err) {
      return {
        result: denied('intent-invariant-violated', `cat-utxo-resolve-failed: ${errorDetail(err)}`),
      };
    }
  }

  /**
   * The account's limit that would refuse this action whatever pays for it, or
   * null: the same preamble its execute runs, up to the caps, an action the
   * limits do not allow included. Null for an ask
   * and an accept, which spend no coin of their own. Reads only.
   */
  limitRefusal(action: FundedOrFreeAction, transport: Cat21Transport) {
    const opened = this.openFunded(action, transport);
    if (opened == null || !('result' in opened) || opened.result.ok) return null;
    const denial = opened.result.value;
    const isLimit =
      denial.reason === 'policy-denied' || limitsRefusalSentence(denial.detail ?? '') !== null;
    return isLimit ? denial : null;
  }

  private openFunded(action: FundedOrFreeAction, transport: Cat21Transport) {
    if (action.kind === 'mint') return this.openPipeline(action, transport);
    if (action.kind === 'transfer') return this.openTransfer(action.intent, transport);
    if (action.kind === 'place_bid') return this.openPlaceBid(action.intent, transport);
    return null;
  }

  /**
   * What an inbound bid pays this account, as `acceptBid` validates it
   * (the same gate and the same SDK validation), or null when acceptBid
   * would refuse the bid: the price it pays, which may be more than the
   * intent's floor, and the value of the seller's input, the coin the cat sits
   * on, which output 1 pays back with the price (`buildProceedsLedger` takes
   * both). Reads only: no policy, no signing.
   */
  acceptBidProceeds(intent: Cat21AcceptBidIntent): AcceptBidProceeds | null {
    const read = this.readBid(intent);
    return 'refused' in read ? null : read;
  }

  /** What `acceptBid` refuses the bid for by itself, or null when it pays as asked. Reads only. */
  acceptBidRefusal(intent: Cat21AcceptBidIntent): Cat21RpcDenied | null {
    const read = this.readBid(intent);
    return 'refused' in read && !read.refused.ok ? read.refused.value : null;
  }

  private readBid(intent: Cat21AcceptBidIntent): AcceptBidProceeds | { refused: Cat21RpcResult } {
    // The dialog reads the bid before the cat is loaded too; the coin is compared once it is.
    const gated = this.gatePipeline({ kind: 'accept_bid', intent });
    if ('result' in gated) return { refused: gated.result };
    const validation = validateAcceptBid(
      {
        intent,
        psbtBytes: gated.resources.bidPsbtBytes,
        expectedSellerPaymentAddress: gated.accountCtx.paymentAddress,
        network: gated.accountCtx.network,
      },
      this.deps.validateBidPsbt
    );
    if (!validation.ok) return { refused: bidMismatch(validation) };
    const cat = this.readCatUtxo(gated.resources.catId);
    if (
      'catUtxo' in cat &&
      cat.catUtxo.txid === intent.expectedSellerUtxo.txid &&
      cat.catUtxo.vout === intent.expectedSellerUtxo.vout &&
      !namesCoinOfChain(gated.resources.bidPsbtBytes, cat.catUtxo)
    ) {
      return { refused: otherCoinNamed() };
    }
    return {
      pricePaidSats: validation.pricePaidSats,
      sellerInputValueSats: validation.sellerInputValueSats,
    };
  }

  /**
   * The seller's coin read under ord's accept rule with the bid's names, and
   * what leaves with it confirmed by `assetConsents` (the bid PSBT's outputs
   * decide where each item goes; the account's ordinals and payment addresses are home).
   * Throws `CatUtxoRefusedError` on a refusal, with its `consentRequest` when
   * a confirmation lifts it.
   */
  private async readConsentedSellerCoin(
    intent: Cat21AcceptBidIntent,
    bidPsbt: Uint8Array,
    names: { expectedCatIds: CatId[]; expectedInscriptionIds: InscriptionId[] },
    assetConsents: readonly AssetConsent[]
  ): Promise<CatUtxoContent> {
    const { txid, vout } = intent.expectedSellerUtxo;
    const outpoint = `${txid}:${vout}`;
    const read = await readCatUtxoForAccept(this.deps.catUtxoContent, outpoint, {
      catIds: names.expectedCatIds,
      inscriptionIds: names.expectedInscriptionIds,
    });
    if (read.leaving == null) return read.content;
    const accountCtx = this.deps.getAccountContext();
    if (!accountCtx.ordinalsAddress) throw new CatUtxoRefusedError(outpoint, read.leaving.refusal);
    assertCatUtxoConsented(
      read,
      acceptConsentContext({
        network: walletNetworkToSdkNetwork(accountCtx.network),
        ordinalsAddress: accountCtx.ordinalsAddress,
        expectedSellerPaymentAddress: toPaymentAddress(accountCtx.paymentAddress),
        bidPsbt,
        expectedSellerUtxo: intent.expectedSellerUtxo,
      }),
      assetConsents
    );
    return read.content;
  }

  /**
   * What the seller is told before accepting this bid, against the bid's own
   * outputs: the request for what leaves with the coin beyond the bid's names
   * (null when all of it comes back to the wallet), and the SDK's lines for what
   * stays. Null when the coin asks for no confirmation, when the bid would be
   * refused anyway, or when no confirmation can cover it. Reads only.
   */
  async acceptBidConsent(intent: Cat21AcceptBidIntent): Promise<AcceptBidConsent | null> {
    const gated = this.gatePipeline({ kind: 'accept_bid', intent });
    if ('result' in gated) return null;
    const { accountCtx } = gated;
    if (!accountCtx.ordinalsAddress) return null;
    const { txid, vout } = intent.expectedSellerUtxo;
    const outpoint = `${txid}:${vout}`;
    try {
      const read = await readCatUtxoForAccept(this.deps.catUtxoContent, outpoint, {
        catIds: gated.resources.expectedCatIds,
        inscriptionIds: gated.resources.expectedInscriptionIds,
      });
      if (read.leaving == null) return null;
      const consentContext = acceptConsentContext({
        network: walletNetworkToSdkNetwork(accountCtx.network),
        ordinalsAddress: accountCtx.ordinalsAddress,
        expectedSellerPaymentAddress: toPaymentAddress(accountCtx.paymentAddress),
        bidPsbt: gated.resources.bidPsbtBytes,
        expectedSellerUtxo: intent.expectedSellerUtxo,
      });
      const request = catUtxoConsentRequest(read.leaving, read.content, consentContext);
      if (request === 'underivable') return null;
      return { request, stays: catUtxoStayInfo(read.content, consentContext) };
    } catch (err) {
      if (err instanceof CatUtxoRefusedError) return null;
      throw err;
    }
  }

  /**
   * The names a bid carries, as the SDK gate checks and normalises them
   * (ord's spelling and order), for the dialog's check of the coin before
   * Approve; or the gate's denial, whose `detail` names the reason. Reads
   * only: no policy, no signing.
   */
  tradeNames(
    operation: Cat21OperationOfKind<'create_ask' | 'accept_bid' | 'place_bid'>
  ): { ok: true; names: NamedCoinContent } | { ok: false; result: Cat21RpcResult } {
    const gated = this.gatePipeline(operation);
    if ('result' in gated) return { ok: false, result: gated.result };
    return {
      ok: true,
      names: {
        catIds: gated.resources.expectedCatIds,
        inscriptionIds: gated.resources.expectedInscriptionIds,
      },
    };
  }

  /** The SDK gate alone, for a kind that resolves facts before the policy. */
  private gatePipeline<K extends Cat21OperationKind>(
    operation: Cat21OperationOfKind<K>
  ):
    | { result: Cat21RpcResult }
    | { accountCtx: Cat21AccountContext; resources: Cat21GateResourcesOfKind<K> } {
    const stray = strayIntentFields(operation.kind, operation.intent);
    if (stray.length > 0) {
      return {
        result: denied(
          'intent-shape-invalid',
          `${operation.kind} takes only ${INTENT_FIELDS[operation.kind].join(', ')}; not ${stray.join(', ')}`
        ),
      };
    }
    const accountCtx = this.deps.getAccountContext();
    const gateResult = runGate(operation, gateConfig(accountCtx));
    if ('result' in gateResult) return gateResult;
    return { accountCtx, resources: gateResult.resources };
  }

  /** The signing mode after the gate, with the caps evaluated on `resolved`. */
  private resolvePipelineMode<R>(
    gated: { accountCtx: Cat21AccountContext; resources: R },
    intent: Cat21Intent,
    transport: Cat21Transport,
    resolved?: Cat21ResolvedActionFacts
  ):
    | { result: Cat21RpcResult }
    | { mode: 'autonomous' | 'manual'; accountCtx: Cat21AccountContext; resources: R } {
    let mode: 'autonomous' | 'manual';
    try {
      mode = resolveSigningMode({
        intent,
        transport,
        resolved,
        agentMode: this.deps.agentMode,
        evaluateAgentPolicy: this.deps.evaluateAgentPolicy,
      });
    } catch (err) {
      if (err instanceof ModeResolverError) {
        const detail = err.detail && withLimitsSentence(err.detail);
        return { result: denied(modeResolverReasonToRpcReason(err.rejection), detail) };
      }
      return { result: denied('intent-invariant-violated', errorDetail(err)) };
    }
    return { mode, accountCtx: gated.accountCtx, resources: gated.resources };
  }

  /**
   * The accept pipeline's tail: sign the bid (silent or popup-confirmed),
   * check the signed settle against the bid, then dispatch to the
   * broadcaster. The daily cap is booked by the signer, before it signs.
   */
  private async signAndBroadcast(args: {
    mode: 'autonomous' | 'manual';
    psbt: Uint8Array;
    intent: Cat21Intent;
    inputIndexes: 'all' | number[];
    purpose: SignPurpose;
  }): Promise<Cat21RpcResult> {
    let signed: SignedTx;
    try {
      signed =
        args.mode === 'manual'
          ? await this.deps.signWithConfirmation(args.psbt, args.intent, args.inputIndexes)
          : await this.deps.signSilently(args.psbt, args.inputIndexes, args.purpose);
    } catch (err) {
      return deniedBroadcast(`sign-failed: ${errorDetail(err)}`, null, sendRefusalOf(err));
    }

    // The checks ord's accept runs after signing: the settle spends the
    // bid's inputs in order, the seller input is signed, and no buyer
    // signature changed (the SDK's `assertSettleMatchesBid`, the same check
    // its `acceptBid` core runs). A settle that fails it is never sent.
    try {
      assertSettleMatchesBid(args.psbt, signed.hex);
    } catch (err) {
      return denied('broadcast-failed', `settle-refused: ${errorDetail(err)}`);
    }

    let result: BroadcastResult;
    try {
      result = await this.deps.broadcast(signed.hex);
    } catch (err) {
      if (err instanceof BroadcastOutcomeUnknownError) {
        // The transaction may have gone out; the signer booked it before signing.
        return denied('result-unknown', errorDetail(err));
      }
      return deniedBroadcast(errorDetail(err), notSentFacts(err), sendRefusalOf(err));
    }

    return { ok: true, value: { kind: 'broadcast', txid: result.txid, channel: result.channel } };
  }
}

/**
 * Map the wallet's coarse network label to the SDK's `Network` enum.
 * Wallet currently exposes only `'mainnet' | 'testnet'`; testnet maps
 * to Testnet3 (the chain ordpool defaults to in tests).
 */
export function walletNetworkToSdkNetwork(net: 'mainnet' | 'testnet' | 'regtest'): Network {
  if (net === 'mainnet') return Network.Mainnet;
  if (net === 'regtest') return Network.Regtest;
  return Network.Testnet3;
}

/**
 * The wallet's address layout for the SDK core's notice-vs-block decision.
 * `separate-payment-address` lets a funding whose only covering coin carries
 * NAMED assets proceed as `asset-notice`; `one-address-for-everything` keeps
 * that coin behind the `expert-required` block. A covering coin whose assets
 * are unnamed, or whose scan failed, is `expert-required` on either layout
 * (`expertRequiredCause`). Derived via `isOneAddressWallet`. Without an
 * ordinals address (missing or empty) the two cannot be compared, so the
 * answer is the blocking one-address layout: fail closed, as HQ's funding rule
 * gives the blocking answer to a caller that omits the topology. Every
 * software account has one; only an account without a Taproot payer (a Ledger
 * account without Taproot keys, its onboarding hidden) would lack it. Every funding execute and the
 * preview pass it (HQ: topology is passed by every caller), so a person and an
 * agent get the same answer; whether an asset coin may then be SPENT is the
 * separate `assetSpend` policy (`fundingSelection`).
 */
export function resolveWalletFundingTopology(
  paymentAddress: string,
  ordinalsAddress: string | undefined
): WalletAddressTopology {
  if (!ordinalsAddress) return 'one-address-for-everything';
  return isOneAddressWallet({ paymentAddress, ordinalsAddress })
    ? 'one-address-for-everything'
    : 'separate-payment-address';
}

/**
 * The funding fields every funding execute (mint, transfer, buy) passes the
 * SDK: the params it spreads and the execute options, decided in one place so
 * the three cannot drift.
 *
 * Every path passes the wallet's topology, so a person and an agent get the
 * same funding answer (an asset coin on a separate-payment-address wallet is
 * `asset-notice` for both). Whether that coin may be SPENT is the SDK's
 * `assetSpend` policy:
 *   - `'after-notice'` only on the manual path, together with the coin the
 *     pre-approve preview showed, pinned: the asset coin the notice named WITH
 *     its assets, or a clean coin (the SDK's choice or the human's pick). Its
 *     bucket and assets ride along, so the SDK refuses it with
 *     `contents-changed` if it now carries anything the preview did not show;
 *     a clean pin is therefore never spent once it carries assets.
 *   - `'refuse'` everywhere else: autonomous (no owner opt-in for spending
 *     asset coins exists, HQ), and a manual click whose preview resolved no
 *     coin (insufficient, blocked). An asset coin then throws
 *     `AssetSpendNotPermittedError` before anything is signed; a clean coin is
 *     still auto-selected.
 */
function fundingSelection(
  mode: 'autonomous' | 'manual',
  accountCtx: Cat21AccountContext,
  previewCoin: FundingPinCoin | null | undefined
): {
  params: {
    fundingTopology: WalletAddressTopology;
    selectedFundingUtxo: FundingPinCoin | null;
  };
  options: ExecuteFundingOptions;
} {
  const fundingTopology = resolveWalletFundingTopology(
    accountCtx.paymentAddress,
    accountCtx.ordinalsAddress
  );
  if (mode === 'manual' && previewCoin != null) {
    return {
      params: { fundingTopology, selectedFundingUtxo: previewCoin },
      options: { assetSpend: 'after-notice' },
    };
  }
  return {
    params: { fundingTopology, selectedFundingUtxo: null },
    options: { assetSpend: 'refuse' },
  };
}

function denied(
  reason: Cat21RpcDenyReason,
  detail?: string,
  funding?: FundingBlockedErrorJson
): Cat21RpcResult {
  return { ok: false, value: { reason, detail, ...(funding ? { funding } : {}) } };
}

/**
 * Whether the bid names the script and value the cat's coin has on the chain,
 * everywhere it names them: in the witness UTXO, which the price counts from, and
 * in the previous transaction, when it carries one. The signature commits to them.
 */
function namesCoinOfChain(psbtBytes: Uint8Array, coin: TransferUtxo): boolean {
  const { witnessUtxo, nonWitnessUtxo } = btc.Transaction.fromPSBT(psbtBytes).getInput(0);
  const named = [witnessUtxo, ...(nonWitnessUtxo ? [nonWitnessUtxo.outputs.at(coin.vout)] : [])];
  return named.every(
    output =>
      output?.amount === BigInt(coin.value) &&
      hex.encode(output.script) === hex.encode(coin.scriptPubKey)
  );
}

function otherCoinNamed(): Cat21RpcResult {
  return denied(
    'inbound-bid-mismatch',
    'seller-coin-mismatch: the bid names another script or value for the cat coin than the chain has'
  );
}

/** Denial for a bid whose PSBT is not what the intent expects. */
function bidMismatch({ reason, detail }: Extract<Cat21BidValidation, { ok: false }>) {
  return denied('inbound-bid-mismatch', `${reason}: ${detail ?? ''}`);
}

/** `read`, asked once per key: every later call gets the same answer. */
function readOnce<T>(read: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const answers = new Map<string, Promise<T>>();
  return key => {
    const answer = answers.get(key) ?? read(key);
    answers.set(key, answer);
    return answer;
  };
}

/**
 * Throws the SDK's refusal of a mint when one of its requests has no box to confirm it.
 * An answer that came only after the mint gave the coin up can drop the pinned coin here:
 * nothing is known then about the coin the mint spends, so it is refused as changed.
 */
async function assertBoxForEachRequest(...[params, reads]: Parameters<typeof previewMint>) {
  const { simulation, refusal } = await previewMint({ ...params, assetConsents: [] }, reads);
  assertPinnedFundingHeld(params.selectedFundingUtxo, simulation);
  if (refusal && anotherCoinNeeded(assetConsentFactsOf(refusal)?.requests ?? [])) throw refusal;
}

/** The lists behind the counts of a refusal's sentence (`Cat21RpcDenied.detailCounts`), if it counts. */
function detailCountsOf(err: { userMessageCounts: SentenceCount[] }) {
  return err.userMessageCounts.length > 0 ? { detailCounts: err.userMessageCounts } : {};
}

/**
 * The text for an agent (`Cat21RpcDenied.textForAgent`), where it is not the window's sentence.
 * `code` goes in front where `detail` begins with it.
 */
function agentTextOf(err: CatUtxoRefusedError | InscribeInputError, code?: string) {
  const text = textForAgent(err);
  if (text === err.userMessage) return {};
  return { textForAgent: code === undefined ? text : `${code}: ${text}` };
}

/**
 * Denial for an inscribe refusal the SDK raised before signing (a mint's
 * landing on the funding coin): its code and sentence in `detail`, and when a
 * confirmation lifts it the dialog's requests as `consentFacts`, so an agent
 * reports exactly what a person is asked, in the text for an agent
 * (`answerForAgent`). A coin the dialog has no box for (`anotherCoinNeeded`)
 * is refused with the sentence the dialog shows, and nothing to confirm.
 */
function deniedInscribeInput(err: InscribeInputError): Cat21RpcResult {
  const consentFacts = assetConsentFactsOf(err);
  const another = consentFacts && anotherCoinNeeded(consentFacts.requests);
  if (another) {
    const { request, sentence } = another;
    const detail = `${err.code}: ${sentence.text}`;
    return {
      ok: false,
      value: {
        reason: 'intent-invariant-violated',
        detail,
        ...(sentence.counts.length > 0 ? { detailCounts: sentence.counts } : {}),
        anotherCoinNeeded: {
          outpoint: request.outpoint,
          message: sentence.text,
          items: request.items,
          moreRareSats: request.moreRareSats,
          unchecked: request.unchecked,
        },
        textForAgent: detail.replaceAll(NBSP, ' '),
      },
    };
  }
  return {
    ok: false,
    value: {
      reason: 'intent-invariant-violated',
      detail: `${err.code}: ${err.userMessage}`,
      ...detailCountsOf(err),
      ...(consentFacts ? { consentFacts } : {}),
      // With `consentFacts`, `answerForAgent` puts the code in front.
      ...agentTextOf(err, consentFacts ? undefined : err.code),
    },
  };
}

/**
 * Denial for a dropped pinned funding coin. Carries the SDK's structured
 * `FundingSelectionChangedError.toJSON()` (dropped pick + reason + the fresh
 * recommendation with every candidate), so the human re-confirms the new
 * situation and an agent re-decides from data instead of parsing prose.
 */
function deniedSelectionChanged(json: FundingSelectionChangedErrorJson): Cat21RpcResult {
  return {
    ok: false,
    value: {
      reason: 'funding-selection-changed',
      detail: json.message,
      fundingSelectionChanged: json,
    },
  };
}

/**
 * The `cats` bundle and headline a bid on the coin carries (the SDK's
 * `bidCatBundle`: every cat number on the coin, ascending, each once), or the
 * denial: the headline is not the intent's cat with the intent's number
 * (`bid-headline-mismatch`), or the bundle cannot be named (`bid-bundle-unknown`:
 * a cat without a number, no cat, or an unindexed coin).
 */
function bidBundleOf(
  content: CatUtxoContent,
  intent: Cat21PlaceBidIntent
): { ok: true; cats: number[]; headlineCatNumber: number } | { ok: false; result: Cat21RpcResult } {
  const bundle = bidCatBundle(content, parseCatId(intent.catId));
  if (bundle.ok && bundle.headlineCatNumber === intent.catNumber) return bundle;
  if (bundle.ok || bundle.reason === 'headline-cat-not-on-coin') {
    const onCoin = bundle.ok ? bundle.headlineCatNumber : 'none';
    return {
      ok: false,
      result: denied(
        'intent-invariant-violated',
        `bid-headline-mismatch: catNumber ${intent.catNumber} is not the number of cat ${intent.catId} on the coin (cat21-ord: ${onCoin})`
      ),
    };
  }
  return {
    ok: false,
    result: denied('broadcast-failed', `bid-bundle-unknown: ${bundleUnknownDetail(bundle)}`),
  };
}

/** Whether a bid names the coin as it is now, with every cat on it. */
function isForCoin(
  bid: Cat21PostBidArgs,
  { txid, vout }: { txid: string; vout: number },
  cats: number[]
): boolean {
  return (
    bid.catTxid === txid &&
    bid.catVout === vout &&
    bid.cats.length === cats.length &&
    bid.cats.every(cat => cats.includes(cat))
  );
}

/** Why the bundle cannot be named; a refusal reason the SDK adds is a compile error here. */
function bundleUnknownDetail(bundle: {
  reason: BidCatBundleRefusalReason;
  catIds: string[];
}): string {
  switch (bundle.reason) {
    case 'cat-number-unknown':
      return `cat21-ord gave no number for cat ${bundle.catIds.join(', ')}`;
    case 'content-unknown':
    case 'no-cats':
    case 'headline-cat-not-on-coin':
      return bundle.reason;
    default: {
      const unhandled: never = bundle.reason;
      return unhandled;
    }
  }
}

/**
 * What a success answer says of the cat's coin. The SDK reports a coin that it could
 * not read to the end as not indexed, also after a person confirmed it.
 */
function movedWithTheCat({ assets, indexed }: CatUtxoContent): {
  catUtxoAssets: CatUtxoAsset[];
  catUtxoReadInPart?: true;
} {
  if (indexed) return { catUtxoAssets: assets };
  return { catUtxoAssets: assets, catUtxoReadInPart: true };
}

/**
 * Confirmations of what leaves with a coin come from a person's click in the
 * manual confirm dialog (the confirm route passes them), whichever transport
 * delivered the request; an autonomous call never confirms, and no intent
 * carries them (`INTENT_FIELDS`). Null when `assetConsents` may be used.
 */
function consentsNotAllowed(
  assetConsents: readonly AssetConsent[],
  mode: 'manual' | 'autonomous'
): Cat21RpcResult | null {
  if (assetConsents.length === 0) return null;
  if (mode === 'manual') return null;
  return denied(
    'intent-invariant-violated',
    'asset-consent-not-allowed: only a person in the wallet confirms what leaves with a coin'
  );
}

/**
 * Denial for a cat UTXO the SDK refuses to move (`CatUtxoRefusedError`): the
 * SDK's sentence, the outpoint, every asset read on it, its runes with their
 * amounts, its rare sats, the ids the reason is about, and for unknown content the
 * `unknownCause`, so an agent sees the same facts and the same reason a person
 * reads in the dialog.
 */
function deniedCatUtxoRefused(err: CatUtxoRefusedError): Cat21RpcResult {
  const consentFacts = assetConsentFactsOf(err);
  return {
    ok: false,
    value: {
      reason: 'cat-utxo-refused',
      detail: err.userMessage,
      ...detailCountsOf(err),
      ...(consentFacts ? { consentFacts } : {}),
      ...agentTextOf(err),
      catUtxoRefused: {
        outpoint: err.outpoint,
        reason: err.reason,
        message: err.userMessage,
        assets: err.content?.assets ?? [],
        runeNames: err.content?.runeNames ?? [],
        runeBalances: err.content?.runeBalances ?? null,
        rareSats: err.content?.rareSats ?? [],
        moreRareSats: err.content?.moreRareSats ?? false,
        catIds: err.catIds,
        inscriptionIds: err.inscriptionIds,
        unknownCause: err.unknownCause,
      },
    },
  };
}

/**
 * Denial for a funding coin that carries assets under the `'refuse'` policy
 * (audit step 1.5): no owner opt-in for spending asset coins exists, so an
 * agent, and a manual click whose notice named no coin, are refused before
 * signing. Carries the SDK's `AssetSpendNotPermittedError.toJSON()`: the coin
 * that would have been spent with its named assets, and the recommendation with
 * every candidate, the same facts a person's notice shows.
 */
function deniedAssetSpend(json: AssetSpendNotPermittedErrorJson): Cat21RpcResult {
  return {
    ok: false,
    value: {
      reason: 'asset-spend-not-permitted',
      detail: json.message,
      assetSpendNotPermitted: json,
    },
  };
}

function modeResolverReasonToRpcReason(
  rejection: 'transport-not-trusted-for-autonomous' | 'agent-disabled' | 'policy-denied'
): Cat21RpcDenyReason {
  return rejection;
}

/**
 * A thrown value as text, through the SDK's `errorMessage`: an `Error`'s
 * message, or the `message` of a plain object (a wallet RPC error arrives as
 * `{ code, message }`), never `[object Object]`.
 */
function errorDetail(err: unknown): string {
  return errorMessage(err);
}

/**
 * Signer-port failure (user cancelled, keychain locked, …). Distinct
 * class so `mapCoreError` routes it to `broadcast-failed`, never to a
 * funding/selection reason.
 */
class SignError extends Error {
  constructor(
    message: string,
    readonly refusal: SendRefusal | null = null
  ) {
    super(message);
  }
}
/**
 * Broadcast-port failure (the bitcoin API rejected the tx). `notSent` is
 * set when the API was busy and the node never received it (the SDK's
 * `BroadcastNotSentError`).
 */
class BroadcastError extends Error {
  constructor(
    message: string,
    readonly notSent: Cat21BroadcastNotSent | null,
    readonly refusal: SendRefusal | null
  ) {
    super(message);
  }
}

/** The not-sent facts of a broadcast failure, or null when the node may have seen the tx. */
function notSentFacts(err: unknown): Cat21BroadcastNotSent | null {
  return err instanceof BroadcastNotSentError ? { retryAfterSeconds: err.retryAfterSeconds } : null;
}

/** The wallet's own code when it refused to send, or null for any other failure. */
function sendRefusalOf(err: unknown): SendRefusal | null {
  return err instanceof SendRefusedError ? err.reason : null;
}

/**
 * `broadcast-failed`, with the not-sent facts when the busy API took nothing and
 * the wallet's code when it did not send.
 */
function deniedBroadcast(
  detail: string,
  notSent: Cat21BroadcastNotSent | null,
  sendRefusal: SendRefusal | null
): Cat21RpcResult {
  return {
    ok: false,
    value: {
      reason: 'broadcast-failed',
      detail,
      ...(notSent ? { broadcastNotSent: notSent } : {}),
      ...(sendRefusal ? { sendRefusal } : {}),
    },
  };
}

/**
 * Map a thrown SDK-core error to a typed `Cat21RpcResult` denial.
 *
 *   - `SignError`      → `broadcast-failed: sign-failed`
 *   - `BroadcastOutcomeUnknownError` (the node may have taken the
 *     transaction) → `result-unknown`
 *   - `CoinDetailsDifferError` → the error's own code with the SDK's sentence
 *   - `BroadcastError` → `broadcast-failed` (with `broadcastNotSent` when the
 *     busy API took nothing)
 *   - `FundingBlockedError` (expert-required: a coin carries assets, or its
 *     scan failed) → `intent-invariant-violated: funding-pick-failed: <msg>`
 *     PLUS the structured `funding` field (cause, recommended coin, every
 *     candidate), so an agent gets the same facts a person's picker shows.
 *   - `FundingNotReadyError` → `intent-invariant-violated` without `funding`
 *     (there is no coin to decide about): `funding-scanning: <the SDK message>`
 *     while the coins are being checked, `funding-pick-failed: <the SDK message>`
 *     when nothing covers, as for a plain `Error` whose message says so
 *   - anything else → `intent-invariant-violated: build-failed`
 */
function mapCoreError(err: unknown): Cat21RpcResult {
  // A cat UTXO ord would not move (something on another sat, runes, no cat,
  // unknown content): stopped before signing, with what was read on it.
  if (err instanceof CatUtxoRefusedError) return deniedCatUtxoRefused(err);
  // A coin is not what its previous transaction says: stopped before signing, with the
  // SDK's sentence (the message).
  if (err instanceof CoinDetailsDifferError) return denied(err.code, err.message);
  // A mint's landing (a code `isFundingLandingCode` names) or another inscribe refusal:
  // stopped before signing, with the SDK's sentence, and for a refusal a
  // confirmation lifts the request the dialog shows.
  if (err instanceof InscribeInputError) return deniedInscribeInput(err);
  if (err instanceof SignError)
    return deniedBroadcast(`sign-failed: ${err.message}`, null, err.refusal);
  // A broadcast the node may have taken is not a failure an agent may repeat.
  if (err instanceof BroadcastOutcomeUnknownError)
    return denied('result-unknown', errorDetail(err));
  if (err instanceof BroadcastError) return deniedBroadcast(err.message, err.notSent, err.refusal);
  // A pinned preview coin the plan dropped (gone, or no longer covers at this
  // rate): the execute path stopped BEFORE signing rather than substitute a coin
  // the user never confirmed. Its own reason with the structured facts (dropped
  // pick + why + fresh recommendation) so the human re-confirms and an agent
  // re-decides from data. `isFundingSelectionChangedError` checks `code`, robust
  // across the SDK's realm / serialisation boundary.
  if (isFundingSelectionChangedError(err)) {
    return deniedSelectionChanged(err.toJSON());
  }
  // An asset coin under the `'refuse'` policy: stopped before signing, with the
  // coin and its named assets as data. Checked by `code`, like the others.
  if (isAssetSpendNotPermittedError(err)) {
    return deniedAssetSpend(err.toJSON());
  }
  // A funding expert-block carries a coin picker's worth of facts (cause,
  // recommended coin, every candidate with its assets). Surface them
  // structured in `funding` so an agent on the NMH bridge decides from data,
  // not by parsing the prose in `detail`. `isFundingBlockedError` checks the
  // error's `code`, so it holds across the realm / serialisation boundary the
  // SDK bytes cross, where `instanceof` would not. Checked before the regex
  // branch because this error's own message starts `Select a funding UTXO`.
  if (isFundingBlockedError(err)) {
    return denied('intent-invariant-violated', `funding-pick-failed: ${err.message}`, err.toJSON());
  }
  const msg = errorDetail(err);
  // No coin pays yet, and there is none to decide about: nothing covers, or the coins are
  // still being checked, which another try in a moment answers.
  if (isFundingNotReadyError(err)) {
    const code = err.code === 'funding-scanning' ? err.code : 'funding-pick-failed';
    return denied('intent-invariant-violated', `${code}: ${msg}`);
  }
  if (/Select a funding UTXO|Insufficient funds|only asset coins cover|nothing covers/.test(msg)) {
    return denied('intent-invariant-violated', `funding-pick-failed: ${msg}`);
  }
  return denied('intent-invariant-violated', `build-failed: ${msg}`);
}

/**
 * Wallet-side operation union. Same discriminants as the SDK's
 * `Cat21Operation`, but each `intent` is the WALLET type (SDK intent +
 * the `mode` tag, and (for buy) the wallet-only `catNumber`). The
 * pipeline is typed on this so `operation.intent` narrows to the wallet
 * intent (which `resolveSigningMode` consumes). Every wallet intent is
 * a structural superset of its SDK counterpart, so a wallet operation
 * is assignable to the SDK `Cat21Operation` that `validateCat21Operation`
 * expects.
 */
type WalletCat21Operation =
  | { kind: 'mint'; intent: Cat21MintIntent }
  | { kind: 'transfer'; intent: Cat21TransferIntent }
  | { kind: 'create_ask'; intent: Cat21CreateAskIntent }
  | { kind: 'accept_bid'; intent: Cat21AcceptBidIntent }
  | { kind: 'place_bid'; intent: Cat21PlaceBidIntent };

type Cat21OperationKind = WalletCat21Operation['kind'];

/**
 * The fields each action's intent may carry. The agent policy tells the
 * actions apart by the intent's shape (`agent-policy-deps.ts`), so a field of
 * another action could make it evaluate the wrong action: an accept carrying
 * `bidSats` would be read as a bid and skip the accept's floor. An intent with
 * any other field is refused before the gate, the policy and the signer.
 */
const INTENT_FIELDS: Record<Cat21OperationKind, readonly string[]> = {
  mint: ['recipient', 'feeRate', 'tip', 'mode'],
  transfer: ['catId', 'recipient', 'feeRate', 'mode'],
  create_ask: [
    'catId',
    'priceSats',
    'paymentAddress',
    'expectedCatIds',
    'expectedInscriptionIds',
    'mode',
  ],
  accept_bid: [
    'bidPsbt',
    'expectedCatId',
    'expectedPriceSats',
    'expectedSellerUtxo',
    'expectedCatIds',
    'expectedInscriptionIds',
    'mode',
  ],
  place_bid: [
    'catId',
    'catNumber',
    'bidSats',
    'sellerPaymentAddress',
    'feeRate',
    'expectedCatIds',
    'expectedInscriptionIds',
    'mode',
  ],
};

/** The fields of `intent` that `kind` does not take. */
function strayIntentFields(kind: Cat21OperationKind, intent: object): string[] {
  return Object.keys(intent).filter(field => !INTENT_FIELDS[kind].includes(field));
}
type Cat21OperationOfKind<K extends Cat21OperationKind> = Extract<
  WalletCat21Operation,
  { kind: K }
>;
type Cat21GateResourcesOfKind<K extends Cat21OperationKind> = Extract<
  Cat21GateResources,
  { kind: K }
>;

/**
 * SDK gate runner. Generic over the operation kind so the returned
 * `resources` field is narrowed to the matching `Cat21GateResources`
 * variant (no consumer-side cast). The SDK reason string is surfaced
 * verbatim as the denial's `detail`; the wallet's wider
 * `Cat21RpcDenyReason` stays at `intent-invariant-violated` for any
 * gate rejection.
 */
function runGate<K extends Cat21OperationKind>(
  operation: Cat21OperationOfKind<K>,
  config: Cat21OperationGateConfig
): { ok: true; resources: Cat21GateResourcesOfKind<K> } | { result: Cat21RpcResult } {
  const gate = validateCat21Operation({ config, operation });
  if (!gate.ok) {
    const detail = gate.detail ? `${gate.reason}: ${gate.detail}` : gate.reason;
    return { result: denied('intent-invariant-violated', withLimitsSentence(detail)) };
  }
  // SDK's `Cat21GateResources` is discriminated on `kind` and the gate
  // always returns the variant matching the input kind; TS can't prove
  // that correlation across the SDK boundary, so one localised cast.
  return { ok: true, resources: gate.resources as Cat21GateResourcesOfKind<K> };
}

/**
 * Wallet-policy caps + own-address for the SDK gate. Builds the
 * config from the active account context. Centralising it here keeps
 * the four rpc methods one line of gate-config each.
 */
const WALLET_GATE_CAPS = {
  /** Real congestion has peaked ~700 sat/vB. 1000 is "you typed it wrong". */
  maxFeeRatePerVbyte: 1000,
  /** 21 BTC × 10, a fat-finger backstop. */
  maxPriceSats: 21_000_000_000,
} as const;

function gateConfig(accountCtx: Cat21AccountContext): Cat21OperationGateConfig {
  return {
    network: walletNetworkToSdkNetwork(accountCtx.network),
    ownPaymentAddress: accountCtx.paymentAddress,
    ...(accountCtx.allowedOperations && accountCtx.allowedOperations.length > 0
      ? { allowedOperations: accountCtx.allowedOperations }
      : {}),
    ...WALLET_GATE_CAPS,
  };
}
