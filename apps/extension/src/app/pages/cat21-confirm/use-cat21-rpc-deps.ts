import { useMemo, useRef } from 'react';
import { useStore } from 'react-redux';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { useQuery } from '@tanstack/react-query';
import { type AgentPolicy, type CatId, type CoreFundingUtxo } from 'ordpool-sdk/core';
import { omit } from 'remeda';

import { getCat21OrdApiClient } from '@leather.io/services';
import { secondsInMs } from '@leather.io/utils';

import {
  SpendRefusedError,
  askCat21Spend,
  askOverCat21SpendPort,
  bookOrRefuse,
} from '@shared/cat21-spend-messages';
import { tellingSpends } from '@shared/cat21/after-broadcast';
import { fetchCatById } from '@shared/cat21/cat21-ord-cats';
import { catCoinAddress } from '@shared/cat21/coin-addresses';

import { useAskCoinCheck } from '@app/common/cat21-orderbook/use-ask-coin-check';
import { useCat21SessionSigner } from '@app/common/cat21-orderbook/use-cat21-session-signer';
import { pageSpendNotes } from '@app/common/tell-coins-spent';
import { useReadOtherAddressFunds } from '@app/features/plain-send-coins/use-other-address-funds';
import { useBitcoinClient } from '@app/query/bitcoin/clients/bitcoin-client';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { type RootState } from '@app/store';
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
import { selectAgentPolicyForAccount } from '@app/store/agent-policy/agent-policy.selectors';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { makeAgentPolicyDeps } from '@background/cat21/agent-policy-deps';
import { validateBidPsbtWithSdk } from '@background/cat21/builders/validate-bid-psbt';
import {
  ordContentPorts,
  postBidWithSession,
  publishAskWithSession,
} from '@background/cat21/cat21-deps-io';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';
import type { LimitBookings } from '@background/cat21/daily-limit-booking';

import {
  type CatFunding,
  broadcastViaBitcoinApi,
  catFunding,
  stripCat21Prefix,
  toNetworkLabel,
} from './cat21-rpc-deps.helper';
import { finalizeRemainingInputs } from './finalize-remaining-inputs';
import { resolveCatFundingUtxo } from './resolve-cat-funding-utxo';

/** The store's state with `policy` as the account's agent policy, or none. */
function withAgentPolicy(
  state: RootState,
  accountKey: string,
  policy: AgentPolicy | undefined
): RootState {
  const others = omit(state.agentPolicy.policies, [accountKey]);
  const policies = policy ? { ...others, [accountKey]: policy } : others;
  return { ...state, agentPolicy: { ...state.agentPolicy, policies } };
}

/** Milliseconds until the ledger's day (UTC) is over, and a second for it to be the next one. */
function untilNextDay(now: Date): number {
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return nextDay - now.getTime() + secondsInMs(1);
}

/** A connection from this page to the service worker (`chrome.runtime.connect`). */
function connectToServiceWorker(info: { name: string }) {
  return chrome.runtime.connect(info);
}

/** How long the service worker may take to answer today's spend. */
const LEDGER_READ_TIMEOUT_MS = secondsInMs(10);
/** How often today's spend is read again after a failed read. */
const LEDGER_READ_AGAIN_MS = secondsInMs(30);

/** Settles like a port that closed without an answer. */
function noAnswerAfter(ms: number): Promise<undefined> {
  return new Promise(resolve => {
    setTimeout(() => resolve(undefined), ms);
  });
}

/**
 * The current account's spend booked today in the service worker's spend
 * ledger, the figure the caps check counts from. The deps read it when an
 * action is checked; the confirm route's autoconfirm waits for a read made
 * for this dialog (same query, so one read). Never persisted: a stored
 * figure would stand in for today's (`CAT21_PRIVACY_LEAK_KEY_PREFIXES`). A
 * failed read, or one the service worker does not answer, is made again,
 * and so is every one once the day is over.
 */
export function useCat21SpentToday() {
  const accountKey = accountIdToSliceKey(useCurrentAccountId());
  return useQuery({
    queryKey: ['cat21-spent-today', accountKey],
    queryFn: async () => {
      const reply = await askCat21Spend(
        message =>
          Promise.race([
            askOverCat21SpendPort(connectToServiceWorker, message),
            noAnswerAfter(LEDGER_READ_TIMEOUT_MS),
          ]),
        {
          source: 'cat21-spend',
          kind: 'spent-today',
          accountId: accountKey,
        }
      );
      if (!reply.ok) throw new Error(`spend-ledger-refused: ${reply.reason}`);
      return reply.sats;
    },
    staleTime: 0,
    refetchInterval: ({ state }) =>
      state.status === 'error' ? LEDGER_READ_AGAIN_MS : untilNextDay(new Date()),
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
 *   - `agentMode.enabled`: reads the per-account policy from the store
 *   - `evaluateAgentPolicy(intent)`: `makeAgentPolicyDeps` factory, the
 *     day's spend from the service worker's spend ledger
 *   - every signer books what it is about to spend in that ledger first
 *     (`bookBeforeSigning`), the one counter of manual and autonomous
 *     actions
 *   - `validateBidPsbt(args)`: pure SDK call; the deps arg shape
 *     mirrors the SDK input one-to-one, only the network string ↔ enum
 *     translation is local
 *   - `broadcast(signedTxHex)`: the network's bitcoin API through
 *     Leather's existing `transactionsApi.broadcastTransaction`
 *   - `spendableUtxos(address)`: the native-segwit spendable bucket as a
 *     `CoreFundingUtxo[]`, at the payment address alone; the SDK core
 *     selects + fees over it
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
 *   - `confirmAskPublication()`: resolves immediately. The popup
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
 * so `service.mint()` etc. see a stable reference. `getState` reads
 * the latest store snapshot on every dep call (not via React subscription)
 * so an account switch / policy edit that happens *during* a long
 * sign-then-broadcast roundtrip is reflected by the next dep invocation.
 *
 * `catIdHint` is the cat id the popup is about to act on, taken from
 * the intent (`catId` for transfer / createAsk, `expectedCatId` for
 * acceptBid). When set, the hook pre-fetches the cat from cat21-ord
 * so `resolveCatUtxo` can answer synchronously. Mint flows have none.
 *
 * `policy` is the account's agent policy as it is now (`useCurrentAgentPolicy`),
 * which another window may have changed since this page's store was read.
 */
export function useCat21RpcDeps(
  catIdHint: CatId | undefined,
  policy: AgentPolicy | undefined
): Cat21RpcDeps {
  const store = useStore<RootState>();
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
  const networkLabel = toNetworkLabel(networkMode);
  const accountKey = accountIdToSliceKey(currentAccount);
  const bitcoinClient = useBitcoinClient();
  const readOtherFunds = useReadOtherAddressFunds();
  const utxoQuery = useCurrentNativeSegwitUtxos();
  // The funding pick reads the set as the network has it at that moment (see
  // `spendableUtxos`). Held in a ref so the deps object stays stable: the
  // read function is a new closure every render.
  const readFreshUtxosRef = useRef(utxoQuery.readFreshUtxos);
  readFreshUtxosRef.current = utxoQuery.readFreshUtxos;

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
  const { signBip322 } = useCat21SessionSigner();
  const confirmAskCoin = useAskCoinCheck();
  const signBip322Ref = useRef(signBip322);
  signBip322Ref.current = signBip322;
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
  const spentTodayRef = useRef(spentTodayQuery.data);
  // A figure whose last read failed is not today's any more.
  spentTodayRef.current = spentTodayQuery.isError ? undefined : spentTodayQuery.data;
  const catQuery = useQuery({
    queryKey: ['cat21-ord-cat', catIdHint],
    queryFn: () =>
      catIdHint
        ? fetchCatById(getCat21OrdApiClient(), catIdHint)
        : Promise.reject(new Error('no cat to read')),
    enabled: catIdHint != null,
    staleTime: 30_000,
  });

  // Held in a ref so the deps object stays stable and still sees a change.
  const policyRef = useRef(policy);
  policyRef.current = policy;

  return useMemo<Cat21RpcDeps>(() => {
    function currentState() {
      return withAgentPolicy(store.getState(), accountKey, policyRef.current);
    }
    const contentPorts = ordContentPorts(networkMode);
    // The last read of the coins, the preview's or the click's.
    let funding: CatFunding | null = null;
    const agentPolicy = makeAgentPolicyDeps({
      getState: currentState,
      accountId: accountKey,
      // The day's spend from the spend ledger, undefined while it is not read:
      // an action is then refused rather than counted from 0. The booking
      // before signing checks the limits again, in one step.
      spentToday: () => spentTodayRef.current,
      getOwnAddresses: () => [paymentAddress ?? '', ordinalsAddress],
      getPaymentAddress: () => paymentAddress ?? '',
    });

    // Books what the signature is about to spend in the service worker's
    // spend ledger, the counter of the agent too, before anything is signed;
    // a refusal (over a limit, a foreign input named) stops the signature.
    const bookings: LimitBookings = { sats: 0, unclear: 0 };
    async function bookBeforeSigning(psbt: Uint8Array, inputIndexes: 'all' | number[]) {
      const booked = await bookOrRefuse(
        message => askOverCat21SpendPort(connectToServiceWorker, message),
        {
          source: 'cat21-spend',
          kind: 'book-manual',
          accountId: accountKey,
          psbtHex: hex.encode(psbt),
          inputIndexes,
          coinAddresses: { ...catCoinAddress(catQuery.data), ...funding?.coinAddresses },
          account: {
            paymentAddress: paymentAddress ?? '',
            ordinalsAddress,
            ordinalsPublicKey,
          },
        }
      ).catch((err: unknown) => {
        if (err instanceof SpendRefusedError && err.isBookingUnclear) bookings.unclear += 1;
        throw err;
      });
      bookings.sats += booked;
    }

    return {
      // ---- Real wires ----
      getAccountContext: () => {
        const policy = selectAgentPolicyForAccount(currentState(), accountKey);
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
      // Wallet-routed broadcast via Leather's existing
      // `transactionsApi.broadcastTransaction` (the network's bitcoin API,
      // `BITCOIN_API_BASE_URL_MAINNET` = api.ordpool.space on mainnet).
      // The agent reads the same coins, so the service worker hears of it.
      broadcast: tellingSpends(
        broadcastViaBitcoinApi(rawHex =>
          bitcoinClient.transactionsApi.broadcastTransaction(rawHex)
        ),
        pageSpendNotes
      ),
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
      spendableUtxos: async (_address: string): Promise<CoreFundingUtxo[]> => {
        const utxos = await readFreshUtxosRef.current();
        // `available` plus the held-back coins (cat-bearing, or not checked by the
        // cat probe), so the scan names what is on them, all at the payment
        // address, whose key signs (`catFunding`).
        funding = catFunding(utxos, paymentAddress ?? '');
        return funding.coins;
      },
      // The dialog's own line reads them the same way.
      otherAddressFunds: () =>
        readOtherFunds(funding?.otherAddressCoins ?? [], paymentAddress ?? ''),
      heldCoins: () => null,
      bookings: () => ({ ...bookings }),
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
      resolveCatUtxo: catId => {
        if (catIdHint == null || catId !== catIdHint) {
          throw new Error(
            `catId mismatch: hook hint ${catIdHint ?? '<none>'}, service asked for ${catId}`
          );
        }
        if (catQuery.error) throw catQuery.error;
        if (!catQuery.data) throw new Error('cat-data-not-loaded');
        return resolveCatFundingUtxo(catQuery.data, networkLabel);
      },
      // The popup dialog the user clicked Confirm on already states
      // the cat, price, and payment address: it IS the consent. No
      // second prompt; resolve immediately so the service moves on
      // to building the ask. Autonomous mode skips the callback
      // upstream in cat21-rpc.service.ts.
      confirmAskPublication: () => Promise.resolve(),
      confirmAskCoin,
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
        await bookBeforeSigning(psbt, inputIndexes);
        const inputsToSign = inputIndexes === 'all' ? undefined : inputIndexes;
        const tx = btc.Transaction.fromPSBT(psbt);
        addMissingTapInternalKeys(tx, getAssumedSigningConfig(psbt, inputsToSign));
        const signedTx = await signBitcoinTx(tx.toPSBT(), inputsToSign);
        finalizeRemainingInputs(signedTx);
        return { hex: signedTx.hex, weight: signedTx.weight };
      },
      signSilently: async (psbt, inputIndexes) => {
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
        await bookBeforeSigning(psbt, inputIndexes);
        const signedTx = await signBitcoinTx(psbt, inputIndexes);
        return signedTx.toPSBT();
      },
      // Session-authenticated bid POST to the Orderbook (`postBidWithSession`),
      // shared with the background's agent calls. The session is signed with
      // the latest signer off the ref when the post actually runs.
      // A person decides over their own coins, so nothing holds their bid back.
      postBid: postBidWithSession({
        signBip322: message => signBip322Ref.current(message),
        confirmPost: () => Promise.resolve(),
      }),
      // An ask an agent asks for in manual mode is published here, after
      // the person confirms it, through the same pipeline as the sell form.
      publishAsk: publishAskWithSession({
        ord: getCat21OrdApiClient(),
        signBip322: message => signBip322Ref.current(message),
        confirmPost: ask => confirmAskCoin(ask.sellerUtxo),
      }),
    };
    // tanstack-query returns a fresh result object on every render even
    // when the data didn't change. Depend on the load-bearing fields
    // (data + isLoading) so a stable query-result identity-change
    // doesn't rebuild the deps and re-create the agent-policy gate.
  }, [
    store,
    paymentAddress,
    paymentPublicKey,
    ordinalsAddress,
    ordinalsPublicKey,
    networkLabel,
    networkMode,
    accountKey,
    bitcoinClient,
    readOtherFunds,
    signBitcoinTx,
    addMissingTapInternalKeys,
    getAssumedSigningConfig,
    confirmAskCoin,
    catIdHint,
    catQuery.data,
    catQuery.error,
  ]);
}
