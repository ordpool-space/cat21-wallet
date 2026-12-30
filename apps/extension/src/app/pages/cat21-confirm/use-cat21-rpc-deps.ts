import { type RefObject, useMemo, useRef } from 'react';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { useQuery } from '@tanstack/react-query';
import { type CatId } from 'ordpool-sdk/core';

import { getCat21OrdApiClient } from '@leather.io/services';

import { askForLimits } from '@shared/cat21-limits-messages';
import {
  type Cat21SpendRequest,
  askCat21Spend,
  askIfInUse,
  askOverCat21SpendPort,
  bookOrRefuse,
} from '@shared/cat21-spend-messages';
import type { AccountLimits } from '@shared/cat21/agent-limits';
import { staysKept } from '@shared/cat21/bid-refusals';
import { bidToNote } from '@shared/cat21/bid-to-note';
import { fetchCatById } from '@shared/cat21/cat21-ord-cats';
import type { OpensAt } from '@shared/cat21/damaged-spend-record';
import { type KeptBid, bidRequestOf, canBeNotedLater } from '@shared/cat21/kept-bids';
import { spendOf } from '@shared/cat21/spent-outpoints';
import { readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import { assertSigningOwnWallet } from '@app/common/assert-signing-own-wallet';
import { useCat21SessionSigner } from '@app/common/cat21-orderbook/use-cat21-session-signer';
import { useSignalWhileShown } from '@app/common/hooks/use-signal-while-shown';
import { useSignedFor } from '@app/common/made-for';
import {
  useNoteTransaction,
  useSendTransaction,
} from '@app/query/bitcoin/transaction/use-send-transaction';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useCurrentAccountId } from '@app/store/accounts/account';
import {
  useAddTapInternalKeysIfMissing,
  useGetAssumedZeroIndexSigningConfig,
  useSignBitcoinTx,
} from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import {
  useCurrentAccountNativeSegwitIndexZeroPayerNullable,
  useNativeSegwitAccountIndexAddressIndexZero,
} from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
import { accountIdToSliceKey } from '@app/store/agent-policy/agent-policy.hooks';
import { connectForLimits, useAgentLimits } from '@app/store/agent-policy/use-agent-limits';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { validateBidPsbtWithSdk } from '@background/cat21/builders/validate-bid-psbt';
import {
  ordContentPorts,
  postBidWithSession,
  publishAskWithSession,
} from '@background/cat21/cat21-deps-io';
import type {
  Cat21PostBidArgs,
  Cat21RpcDeps,
  WalletFundingUtxo,
} from '@background/cat21/cat21-rpc.service';

import {
  broadcastThroughWorker,
  catFundingCoins,
  stripCat21Prefix,
  toNetworkLabel,
} from './cat21-rpc-deps.helper';
import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { finalizeRemainingInputs } from './finalize-remaining-inputs';
import { createLimitsGate } from './limits-gate';
import { resolveCatFundingUtxo } from './resolve-cat-funding-utxo';
import { type ShownFee, assertAskAsShown, assertSignedAsShown } from './signed-as-shown';

interface KeptBidOfDialog extends KeptBid<Cat21PostBidArgs> {
  coins: WalletFundingUtxo[];
}

type BookingOfClick = Pick<
  Extract<Cat21SpendRequest, { kind: 'book-manual' }>,
  'requestId' | 'isTicked'
>;

/**
 * What an agent's request still allows; a window without one is always let through.
 * Both reject when it allows nothing any more or cannot be read.
 */
export interface RequestGate {
  /** Nothing is booked or signed when it rejects. */
  assertOpen(): Promise<void>;
  /**
   * Stores the txid of what is about to leave, or null for an ask, which has none. Nothing
   * leaves when it rejects.
   */
  claim(txid: string | null): Promise<void>;
}

/** A connection from this page to the service worker (`chrome.runtime.connect`). */
function connectToServiceWorker(info: { name: string }) {
  return chrome.runtime.connect(info);
}

/**
 * The current account's spend booked today in the service worker's spend
 * ledger, the figure the caps check counts from. The deps read it when an
 * action is checked; the confirm route's autoconfirm waits for a read made
 * for this dialog (same query, so one read). Never persisted: a stored
 * figure would stand in for today's (`CAT21_PRIVACY_LEAK_KEY_PREFIXES`). A damaged
 * ledger knows no figure and answers when a new one begins (`opensAt`).
 */
export function useCat21SpentToday() {
  const accountKey = accountIdToSliceKey(useCurrentAccountId());
  return useQuery({
    queryKey: ['cat21-spent-today', accountKey],
    queryFn: async (): Promise<number | { opensAt: OpensAt }> => {
      const reply = await askCat21Spend(
        message => askOverCat21SpendPort(connectToServiceWorker, message),
        {
          source: 'cat21-spend',
          kind: 'spent-today',
          accountId: accountKey,
        }
      );
      if (reply.ok) return reply.sats;
      if (reply.reason === 'record-damaged') return { opensAt: reply.opensAt ?? null };
      throw new Error(`spend-ledger-refused: ${reply.reason}`);
    },
    staleTime: 0,
  });
}

/**
 * Build the popup-side `Cat21RpcDeps` for `Cat21RpcService`. Every
 * dep on the interface has a real wiring chain: the popup runs
 * the full mint / transfer / create-ask / accept-bid pipelines
 * against Leather's keychain + electrs + mempool layers.
 *
 * Wired deps:
 *   - `getAccountContext()`: current account's native-segwit address
 *     (index 0) and the active network's mainnet/testnet flag
 *   - `agentMode.enabled`: reads the per-account limits as the service worker
 *     read them from storage (`useAgentLimits`)
 *   - `evaluateAgentPolicy(intent)`: `createLimitsGate`, the
 *     day's spend from the service worker's spend ledger
 *   - every signer books what it is about to spend in that ledger first
 *     (`bookBeforeSigning`), the one counter of manual and autonomous
 *     actions
 *   - `validateBidPsbt(args)`: pure SDK call; the deps arg shape
 *     mirrors the SDK input one-to-one, only the network string ↔ enum
 *     translation is local
 *   - `broadcast(signedTxHex)`: the network's bitcoin API, through the service
 *     worker (`useSendTransaction`)
 *   - `spendableUtxos(address)`: the native-segwit spendable bucket as a
 *     `CoreFundingUtxo[]`; the SDK core selects + fees over it
 *   - `classifyOutpoint(outpoint)`: four-class funding-safety scan via the
 *     SDK's `classifyOutpoint` (full ord for inscriptions + runes + rare sats,
 *     cat21-ord for cats); rejects on scan failure (core treats it as not-auto)
 *   - `catUtxoContent.inspectCatUtxo(outpoint)`: what sits on a cat UTXO
 *     (cats, ord inscriptions with their satpoints, runes) via the SDK's
 *     `inspectCatUtxoViaOrd`; transfer, buy, accept and ask refuse a
 *     coin with anything on another sat than the cat
 *   - `resolveCatUtxo(catId)`: synchronous lookup against a React-
 *     Query-cached `/cat/<id>` response that the popup pre-fetches via
 *     the `catIdHint` argument. Maps the OrdCat21 to a
 *     `Cat21TransferCatInput` via `resolveCatFundingUtxo`, PRESERVING
 *     the cat's real UTXO `value` (a cat is not always 546, SDK HARD
 *     RULE), with `txid`/`vout` parsed out of `satpoint` and
 *     `scriptPubKey` decoded from the cat's current `address`.
 *   - `confirmAskPublication()`: puts the ask to the stored limits. The popup
 *     IS the user's ask-publish consent: the dialog they clicked
 *     to land here already named the cat, the price, and the seller
 *     payment address. A second prompt would be pure ceremony in
 *     Path 2; in Path 3 the service skips this callback entirely.
 *   - `signWithConfirmation` / `signSilently`: both route to Leather's
 *     `useSignBitcoinTx()` for software wallets, `ledgerNavigate` for
 *     Ledger. `'all' | number[]` input-indexes map to its
 *     `undefined | number[]` convention. Signed tx is finalised then
 *     handed back as `{ hex, weight }`.
 *
 * Hooks are read at render time; the returned deps object is memoised
 * so `service.mint()` etc. see a stable reference. The limits are read
 * from a ref on every dep call, so limits that change *during* a long
 * sign-then-broadcast roundtrip are reflected by the next dep invocation.
 *
 * `catIdHint` is the cat id the popup is about to act on, taken from
 * the intent (`catId` for transfer / createAsk, `expectedCatId` for
 * acceptBid). When set, the hook pre-fetches the cat from cat21-ord
 * so `resolveCatUtxo` can answer synchronously. Mint flows pass undefined.
 *
 * `shownRef` holds the action the window shows, as of its last render. Every
 * signer compares the transaction with it before anything is booked or signed.
 * `shownFeeRef` holds what it said about the network fee when it was confirmed
 * (`ShownFee`), for the same comparison. `knownTriesRef` holds the earlier sends it named
 * and the person confirmed with that, for a mint.
 * `bookingRef` holds what a booking says about the click: the request the window was
 * opened for, and the tick for a damaged spend ledger.
 *
 * `requestGateRef` holds what an agent's request is asked right before a booking
 * and right before something leaves this window (`RequestGate`).
 */
export function useCat21RpcDeps(
  catIdHint: CatId | undefined,
  shownRef: RefObject<DeclaredCat21Intent | null>,
  shownFeeRef: RefObject<ShownFee>,
  bookingRef: RefObject<BookingOfClick>,
  requestGateRef: RefObject<RequestGate>,
  knownTriesRef: RefObject<string[]>
): Cat21RpcDeps {
  const currentAccount = useCurrentAccountId();
  const paymentAddress = useNativeSegwitAccountIndexAddressIndexZero(currentAccount);
  // Ordinals (taproot) address: where a bought cat lands (buy flow).
  // Resolved render-safe (no throw): a missing taproot payer leaves it
  // empty. Buy and transfer then deny with a typed reason, and the funding
  // topology (resolveWalletFundingTopology) fails closed to one-address.
  const createTaprootPayer = useCurrentAccountTaprootPayer();
  const taprootPayer = createTaprootPayer?.({ addressIndex: 0, changeIndex: 0 });
  const ordinalsAddress = taprootPayer?.payment.address ?? '';
  // 33-byte compressed pubkeys (hex) the SDK core's input adapter needs.
  // The core x-only-normalises the ordinals key for taproot inputs.
  const ordinalsPublicKey = taprootPayer ? hex.encode(taprootPayer.publicKey) : '';
  const nativeSegwitPayer = useCurrentAccountNativeSegwitIndexZeroPayerNullable();
  const paymentPublicKey = nativeSegwitPayer ? hex.encode(nativeSegwitPayer.publicKey) : '';
  const network = useCurrentNetwork();
  // regtest is threaded through so the E2E chain-truth harness can drive the
  // real cat-flow pipeline against a local regtest chain (bcrt addresses).
  // Inert in production: the wallet is mainnet in normal use, and any other
  // non-mainnet mode still collapses to testnet.
  const networkMode = network.chain.bitcoin.mode;
  const { bitcoinUrl } = network.chain.bitcoin;
  const networkLabel = toNetworkLabel(networkMode);
  const accountKey = accountIdToSliceKey(currentAccount);
  const signedFor = useSignedFor();
  const sendTransaction = useSendTransaction();
  const noteTransaction = useNoteTransaction();
  // Coin checks of a dialog that is closed, or of another account, do not start.
  const checksSignal = useSignalWhileShown(accountKey);
  const utxoQuery = useCurrentNativeSegwitUtxos();
  // The funding pick reads the set as the network has it at that moment (see
  // `spendableUtxos`). Held in a ref so the deps object stays stable: the
  // read function is a new closure every render.
  const readFreshUtxosRef = useRef(utxoQuery.readFreshUtxos);
  readFreshUtxosRef.current = utxoQuery.readFreshUtxos;

  // The signed bids of this dialog that are not posted yet, or not surely, with the coins
  // they pay with: the next click posts the same one. They go with the dialog, which a
  // lock closes, and with its account and network.
  const bidsOwner = `${accountKey} ${network.id}`;
  const keptBids = useMemo(
    () => ({ owner: bidsOwner, bids: new Map<string, KeptBidOfDialog>() }),
    [bidsOwner]
  );
  // The coins of the last read, which names the ones a bid pays with.
  const readCoinsRef = useRef<WalletFundingUtxo[]>([]);

  // Pre-fetch the cat the popup is about to act on. The service-side
  // `resolveCatUtxo` is synchronous by contract (the rpc-service spec
  // stubs are sync); we close over the React-Query cache so the closure
  // can answer without awaiting. `enabled: !!catIdHint` keeps mint
  // popups from issuing the query at all.
  const signBitcoinTx = useSignBitcoinTx();
  // BIP-322 session signer for the orderbook, the same hook the ask
  // publish/unlist flows use. The bid POST is session-guarded (it files a bid
  // under the buyer's ordinals address, the upsert key), so it needs a token
  // proving control of that address. Held in a ref, not a memo dep: the signer
  // is a fresh closure every render (it closes over the unmemoized
  // useSignBitcoinTx), and the deps object below is deliberately kept stable so
  // the agent-policy gate is not rebuilt each render. postBid reads the latest
  // signer off the ref when it actually runs (a user action, long after render).
  const { signBip322, assertMayPost } = useCat21SessionSigner();
  const signBip322Ref = useRef(signBip322);
  signBip322Ref.current = signBip322;
  const assertMayPostRef = useRef(assertMayPost);
  assertMayPostRef.current = assertMayPost;
  // A bid PSBT arrives with the seller's cat input (input 0) carrying
  // only its witnessUtxo; the buyer who built it cannot know the seller's
  // taproot internal key, so a taproot cat input has no `tapInternalKey`. The
  // software signer can't key-path-sign (and finalize) without it. Inject the
  // wallet's own internal key for any bare taproot input before signing, the
  // same way the generic `usePsbtSigner` does. No-op for inputs that already
  // carry it (mint/transfer, built with the wallet's own key) or aren't taproot.
  const addMissingTapInternalKeys = useAddTapInternalKeysIfMissing();
  const getAssumedSigningConfig = useGetAssumedZeroIndexSigningConfig();
  // The account's spend booked today in the spend ledger, for the caps check
  // (`spentToday` below). Held in a ref so the deps object stays stable.
  const spentTodayQuery = useCat21SpentToday();
  const spentTodayRef = useRef(spentTodayQuery);
  spentTodayRef.current = spentTodayQuery;
  // The account's limits, held in a ref for the same reason. Until they are
  // read nothing is allowed.
  const { shown: shownLimits } = useAgentLimits(accountKey);
  const limitsRef = useRef<AccountLimits>('unreadable');
  limitsRef.current = shownLimits.state === 'read' ? shownLimits.limits : 'unreadable';
  const catQuery = useQuery({
    queryKey: ['cat21-ord-cat', network.chain.bitcoin.bitcoinNetwork, catIdHint],
    queryFn: () =>
      catIdHint
        ? fetchCatById(getCat21OrdApiClient(), catIdHint, { skipCache: true })
        : Promise.reject(new Error('no cat to read')),
    enabled: catIdHint != null,
    staleTime: 30_000,
  });

  return useMemo<Cat21RpcDeps>(() => {
    const contentPorts = ordContentPorts({ mode: networkMode, bitcoinUrl }, checksSignal);
    /** The bid on the screen as a request, or null while there is none or its cat is not known. */
    function bidRequest(): string | null {
      const shown = shownRef.current;
      if (shown?.kind !== 'place_bid' || !catQuery.data) return null;
      const { txid, vout } = resolveCatUtxo(shown.intent.catId);
      return bidRequestOf(
        {
          unlockId: null,
          accountId: accountKey,
          networkId: network.id,
          catCoin: `${txid}:${vout}`,
        },
        shown.intent
      );
    }
    /** The coins of the last read that a bid pays with. */
    function coinsOf({ outpoints }: ReturnType<typeof bidToNote>) {
      return readCoinsRef.current.filter(({ txid, vout }) => outpoints.includes(`${txid}:${vout}`));
    }
    function findKeptBid(): KeptBidOfDialog | null {
      const request = bidRequest();
      return (request !== null && keptBids.bids.get(request)) || null;
    }
    const agentPolicy = createLimitsGate({
      accountId: accountKey,
      shown: () => limitsRef.current,
      ask: () => askForLimits(connectForLimits),
      // The day's spend from the spend ledger, read when the dialog opened; a
      // dialog whose read has not answered refuses rather than count from 0.
      // The booking before signing checks the limits again, in one step.
      spentToday: () => {
        // A kept bid is booked already, and posting it again spends nothing more.
        if (findKeptBid()) return 0;
        // `failureReason` is there from the first failed try on, `error` after the last one.
        const { data: sats, failureReason } = spentTodayRef.current;
        if (sats === undefined) {
          throw new Error(
            failureReason
              ? `spend-ledger-not-read: ${failureReason.message}`
              : 'spend-ledger-not-read'
          );
        }
        // A damaged ledger leaves the other limits to be checked. The booking decides
        // whether the spend goes on without the daily one.
        return typeof sats === 'number' ? sats : 0;
      },
      getOwnAddresses: () => [paymentAddress ?? '', ordinalsAddress],
    });

    function resolveCatUtxo(catId: string) {
      if (catIdHint == null || catId !== catIdHint) {
        throw new Error(
          `catId mismatch: hook hint ${catIdHint ?? '<none>'}, service asked for ${catId}`
        );
      }
      if (catQuery.error) throw catQuery.error;
      if (!catQuery.data) throw new Error('cat-data-not-loaded');
      return resolveCatFundingUtxo(catQuery.data, networkLabel);
    }

    function assertAsShown(psbt: Uint8Array) {
      assertSignedAsShown(psbt, shownRef.current, {
        networkLabel,
        paymentAddress: paymentAddress ?? '',
        ordinalsAddress,
        resolveCatUtxo,
        fee: shownFeeRef.current,
      });
    }

    // Books what the signature is about to spend in the service worker's
    // spend ledger, the counter of the agent too, before anything is signed;
    // a refusal (over a limit, a foreign input named) stops the signature.
    // Asks for the stored wallet, its account and its network first, so nothing is
    // booked for a signature that is not made. The stored limits come before the
    // booking: they also hold what is not spent, a price or an address.
    async function bookBeforeSigning(psbt: Uint8Array, inputIndexes: 'all' | number[]) {
      await assertSigningOwnWallet(signedFor);
      await agentPolicy.assertStillAllowed();
      await requestGateRef.current.assertOpen();
      await bookOrRefuse(message => askOverCat21SpendPort(connectToServiceWorker, message), {
        source: 'cat21-spend',
        kind: 'book-manual',
        accountId: accountKey,
        networkId: network.id,
        psbtHex: hex.encode(psbt),
        inputIndexes,
        account: {
          paymentAddress: paymentAddress ?? '',
          ordinalsAddress,
          ordinalsPublicKey,
        },
        ...bookingRef.current,
      });
    }

    // An ask spends nothing and books nothing, so it asks for itself.
    async function assertMayPublish() {
      await agentPolicy.assertStillAllowed();
      await askIfInUse(message => askOverCat21SpendPort(connectToServiceWorker, message), {
        source: 'cat21-spend',
        kind: 'in-use',
        accountId: accountKey,
        networkId: network.id,
      });
    }

    return {
      // ---- Real wires ----
      getAccountContext: () => {
        const policy = readStoredAgentPolicy(limitsRef.current);
        return {
          paymentAddress: paymentAddress ?? '',
          paymentPublicKey,
          ordinalsAddress,
          ordinalsPublicKey,
          network: networkLabel,
          allowedOperations: stripCat21Prefix(policy?.allowedOperations),
        };
      },
      agentMode: agentPolicy.agentMode,
      evaluateAgentPolicy: agentPolicy.evaluateAgentPolicy,
      // The SDK validator behind the wallet's network and payment-address
      // translation, one function the seam specs call too.
      validateBidPsbt: validateBidPsbtWithSdk,
      // The service worker notes the coins and sends, to the network's bitcoin
      // API (`BITCOIN_API_BASE_URL_MAINNET` = api.ordpool.space on mainnet).
      broadcast: broadcastThroughWorker(async rawTx => {
        await requestGateRef.current.claim(spendOf(rawTx).txid);
        return await sendTransaction(rawTx, { knownTries: knownTriesRef.current });
      }),
      // The account's spendable (non-cat) native-segwit bucket as a plain
      // list. The SDK core does its own content-checked selection + fee
      // over this; the wallet picks no coin of its own. Native
      // segwit needs no `transactionHex` (witnessUtxo suffices).
      // Read fresh at every pick, the preview's and the click's: a coin spent
      // since the dialog opened (another dialog's broadcast) is then gone from
      // the set, so a pinned coin that vanished is refused
      // (`funding-selection-changed`) instead of being spent a second time,
      // which with RBF would replace our own pending transaction. A failed read
      // rejects, and the action fails with it.
      spendableUtxos: async (_address: string): Promise<WalletFundingUtxo[]> => {
        // A kept bid pays with the coins it is signed for, which are in use by it.
        const kept = findKeptBid();
        if (kept) return kept.coins;
        const utxos = await readFreshUtxosRef.current();
        // `available` plus the held-back coins (cat-bearing, or not checked by the
        // cat probe), so the scan names what is on them (`catFundingCoins`).
        readCoinsRef.current = catFundingCoins(utxos);
        return readCoinsRef.current;
      },
      // The four-class funding-safety scan and the cat UTXO content read,
      // shared with the background's agent calls (`ordContentPorts`).
      classifyOutpoint: contentPorts.classifyOutpoint,
      catUtxoContent: contentPorts.catUtxoContent,
      // Synchronous answer from the React-Query cache populated by the
      // hook above. The hook-state guards run here; the OrdCat21 →
      // Cat21TransferCatInput mapping (address, value PRESERVE, satpoint
      // parse, scriptPubKey encode) is the pure `resolveCatFundingUtxo`
      // helper, unit-tested against non-546 sizes. Throws (caught one
      // frame up as `intent-invariant-violated: cat-utxo-resolve-failed:
      // …`) if:
      //   - the popup wasn't constructed with this catId in its hint
      //     (defensive: caller-asserted catId mismatch),
      //   - the query hasn't resolved yet (popup opened, user clicked
      //     before the cat fetch returned),
      //   - the query errored,
      //   - the helper rejects the cat (no address / no value / bad
      //     satpoint); see resolve-cat-funding-utxo.ts.
      resolveCatUtxo,
      // The popup dialog the user clicked Confirm on already states
      // the cat, price, and payment address: it IS the consent. No
      // second prompt, so the service moves on
      // to building the ask. Autonomous mode skips the callback
      // upstream in cat21-rpc.service.ts.
      // The limits as they are stored then decide once more.
      confirmAskPublication: assertMayPublish,
      // Signer wiring: both `signWithConfirmation` and `signSilently`
      // route to Leather's existing `useSignBitcoinTx()` here, which
      // dispatches to the keychain (software wallet) or the
      // multi-step Ledger flow per `whenWallet({ software, ledger })`.
      //
      // In popup context, the user already approved at the parent
      // dialog level, so the two paths converge: `signWithConfirmation`
      // doesn't show an extra prompt and `signSilently` doesn't need
      // to skip one. The mode-resolver still gates which one the
      // service picks: the popup transport forces `'manual'`, so
      // `signSilently` here serves only a stashed autonomous request the
      // popup auto-confirms; the agent's autonomous calls over the NMH port
      // run in the background (`runAutonomousCat21Call`) with its own signer.
      // Every signer here books first (`bookBeforeSigning`).
      //
      // `inputIndexes === 'all'` is signalled to `useSignBitcoinTx` as
      // `undefined` (its convention for "sign every input"); a numeric
      // array passes through verbatim. After signing, `finalize()`
      // assembles witness data into the tx; `hex` + `weight` go to
      // the service for submission.
      signWithConfirmation: async (psbt, _intent, inputIndexes) => {
        assertAsShown(psbt);
        await bookBeforeSigning(psbt, inputIndexes);
        const inputsToSign = inputIndexes === 'all' ? undefined : inputIndexes;
        const tx = btc.Transaction.fromPSBT(psbt);
        addMissingTapInternalKeys(tx, getAssumedSigningConfig(psbt, inputsToSign));
        const signedTx = await signBitcoinTx(tx.toPSBT(), inputsToSign);
        finalizeRemainingInputs(signedTx);
        return { hex: signedTx.hex, weight: signedTx.weight };
      },
      signSilently: async (psbt, inputIndexes) => {
        assertAsShown(psbt);
        await bookBeforeSigning(psbt, inputIndexes);
        const inputsToSign = inputIndexes === 'all' ? undefined : inputIndexes;
        const tx = btc.Transaction.fromPSBT(psbt);
        addMissingTapInternalKeys(tx, getAssumedSigningConfig(psbt, inputsToSign));
        const signedTx = await signBitcoinTx(tx.toPSBT(), inputsToSign);
        finalizeRemainingInputs(signedTx);
        return { hex: signedTx.hex, weight: signedTx.weight };
      },
      // Bid signer: signs ONLY the buyer's funding inputs
      // (`inputIndexes` = 1..N) and returns the half-signed PSBT bytes
      // WITHOUT finalizing: input 0 (the seller's cat) stays unsigned
      // for the seller to sign at accept time. `toPSBT()` serialises the
      // buyer's partial signatures; the seller loads it, signs input 0,
      // finalises, broadcasts.
      signBidInputs: async (psbt, inputIndexes) => {
        assertAsShown(psbt);
        await bookBeforeSigning(psbt, inputIndexes);
        const signedTx = await signBitcoinTx(psbt, inputIndexes);
        return signedTx.toPSBT();
      },
      // Session-authenticated bid POST to the Orderbook (`postBidWithSession`),
      // shared with the background's agent calls. The session is signed with
      // the latest signer off the ref when the post actually runs.
      // The seller finishes and sends the bid, so its coins are noted before it leaves.
      keptBid: () => findKeptBid()?.bid ?? null,
      postBid: async bid => {
        const request = bidRequest();
        const note = bidToNote(bid.psbtBase64);
        // It is signed and booked, so whatever fails from here on, the next click posts it.
        const before = findKeptBid();
        const kept =
          before?.bid === bid ? before : { bid, tries: { open: 0 }, coins: coinsOf(note) };
        if (request !== null) keptBids.bids.set(request, kept);
        function forget() {
          if (request !== null) keptBids.bids.delete(request);
        }
        const post = postBidWithSession({
          tries: kept.tries,
          signBip322: (message, openOutcome) =>
            signBip322Ref.current(message, { isSignedAlready: true, openOutcome }),
          assertMayPostAgain: null,
          async beforePosting() {
            try {
              // Claimed first: the coins of a request that is over stay free.
              await requestGateRef.current.claim(spendOf(note.rawTx).txid);
              await noteTransaction(note, { mayShareUnclear: false });
            } catch (err) {
              // Else it is of no use any more, and the next click signs a new one.
              if (!canBeNotedLater(err)) forget();
              throw err;
            }
          },
        });
        try {
          await post(bid);
        } catch (err) {
          if (!staysKept(err)) forget();
          throw err;
        }
        forget();
      },
      // An ask an agent asks for in manual mode is published here, after
      // the person confirms it, through the same pipeline as the sell form.
      publishAsk: async ask => {
        assertAskAsShown(ask, shownRef.current);
        await assertMayPublish();
        await requestGateRef.current.claim(null);
        await publishAskWithSession({
          ord: getCat21OrdApiClient(),
          signBip322: (message, action) => signBip322Ref.current(message, action),
          assertMayPost: openOutcome => assertMayPostRef.current(openOutcome),
        })(ask);
      },
    };
    // tanstack-query returns a fresh result object on every render even
    // when the data didn't change. Depend on the load-bearing fields
    // (data + isLoading) so a stable query-result identity-change
    // doesn't rebuild the deps and re-create the agent-policy gate.
  }, [
    paymentAddress,
    paymentPublicKey,
    ordinalsAddress,
    ordinalsPublicKey,
    networkLabel,
    networkMode,
    bitcoinUrl,
    network.id,
    keptBids,
    accountKey,
    signedFor,
    checksSignal,
    sendTransaction,
    noteTransaction,
    signBitcoinTx,
    shownRef,
    shownFeeRef,
    bookingRef,
    requestGateRef,
    knownTriesRef,
    addMissingTapInternalKeys,
    getAssumedSigningConfig,
    catIdHint,
    catQuery.data,
    catQuery.error,
  ]);
}
