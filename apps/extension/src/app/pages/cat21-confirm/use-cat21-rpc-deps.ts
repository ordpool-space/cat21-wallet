import { useMemo, useRef } from 'react';
import { useStore } from 'react-redux';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { useQuery } from '@tanstack/react-query';
import {
  type CoreFundingUtxo,
  type UtxoClassification,
  broadcastCat21,
  inspectCatUtxoViaOrd,
  classifyOutpoint as sdkClassifyOutpoint,
} from 'ordpool-sdk/core';

import {
  getCat21OrdApiClient,
  getCat21OrdBasePath,
  getOrdpoolOrdBasePath,
} from '@leather.io/services';

import { postBidToCat21Bazaar } from '@app/common/cat21-bazaar/cat21-bazaar-client';
import { clearCat21Session, getOrCreateCat21Session } from '@app/common/cat21-bazaar/cat21-session';
import { useCat21SessionSigner } from '@app/common/cat21-bazaar/use-cat21-session-signer';
import { useBitcoinClient } from '@app/query/bitcoin/clients/bitcoin-client';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { type RootState, useAppDispatch } from '@app/store';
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
import { incrementSpentToday } from '@app/store/agent-policy/agent-policy.slice';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { makeAgentPolicyDeps } from '@background/cat21/agent-policy-deps';
import { validateBuyOfferPsbtWithSdk } from '@background/cat21/builders/validate-buy-offer-psbt';
import type { Cat21RpcDeps } from '@background/cat21/cat21-rpc.service';

import {
  classifyOutpointVerdict,
  stripCat21Prefix,
  toBidNetwork,
  toNetworkLabel,
} from './cat21-rpc-deps.helper';
import { finalizeRemainingInputs } from './finalize-remaining-inputs';
import { resolveCatFundingUtxo } from './resolve-cat-funding-utxo';

/**
 * Build the popup-side `Cat21RpcDeps` for `Cat21RpcService`. Every
 * dep on the interface has a real wiring chain: the popup runs
 * the full mint / transfer / create-offer / accept-offer pipelines
 * against Leather's keychain + electrs + mempool layers.
 *
 * Wired deps:
 *   - `getAccountContext()`: current account's native-segwit address
 *     (index 0) and the active network's mainnet/testnet flag
 *   - `agentMode.enabled`: reads the per-account policy from the store
 *   - `evaluateAgentPolicy(intent)`: `makeAgentPolicyDeps` factory from
 *     iter 10
 *   - `recordSpend(sats)`: dispatches `incrementSpentToday` so the
 *     daily cap survives across messages
 *   - `validateBuyOfferPsbt(args)`: pure SDK call; the deps arg shape
 *     mirrors the SDK input one-to-one, only the network string ↔ enum
 *     translation is local
 *   - `broadcast(signedTxHex)`: re-derives the weight from the hex, then
 *     SDK's `broadcastCat21` decides mempool-vs-slipstream by weight;
 *     mempool path goes through Leather's existing
 *     `transactionsApi.broadcastTransaction`
 *   - `spendableUtxos(address)`: the native-segwit spendable bucket as a
 *     `CoreFundingUtxo[]`; the SDK core selects + fees over it
 *   - `classifyOutpoint(outpoint)`: four-class funding-safety scan via the
 *     SDK's `classifyOutpoint` (full ord for inscriptions + runes + rare sats,
 *     cat21-ord for cats); rejects on scan failure (core treats it as not-auto)
 *   - `catUtxoContent.inspectCatUtxo(outpoint)`: what sits on a cat UTXO
 *     (cats, ord inscriptions with their satpoints, runes) via the SDK's
 *     `inspectCatUtxoViaOrd`; transfer, buy, accept and listing refuse a
 *     coin with anything on another sat than the cat
 *   - `resolveCatUtxo(catId)`: synchronous lookup against a React-
 *     Query-cached `/cat/<id>` response that the popup pre-fetches via
 *     the `catIdHint` argument. Maps the OrdCat21 to a
 *     `Cat21TransferCatInput` via `resolveCatFundingUtxo`, PRESERVING
 *     the cat's real UTXO `value` (a cat is not always 546, SDK HARD
 *     RULE), with `txid`/`vout` parsed out of `satpoint` and
 *     `scriptPubKey` decoded from the cat's current `address`.
 *   - `confirmListingPublication()`: resolves immediately. The popup
 *     IS the user's listing-publish consent: the dialog they clicked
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
 * the intent (`catId` for transfer / createOffer, `expectedCatId` for
 * acceptOffer). When set, the hook pre-fetches the cat from cat21-ord
 * so `resolveCatUtxo` can answer synchronously. Mint flows omit it.
 */
export function useCat21RpcDeps(catIdHint?: string): Cat21RpcDeps {
  const store = useStore<RootState>();
  const dispatch = useAppDispatch();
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
  const networkLabel = toNetworkLabel(network.chain.bitcoin.mode);
  const accountKey = accountIdToSliceKey(currentAccount);
  const bitcoinClient = useBitcoinClient();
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
  // BIP-322 session signer for the Bazaar, the same hook the listing
  // publish/unlist flows use. The bid POST is session-guarded (it files a bid
  // under the buyer's ordinals address, the upsert key), so it needs a token
  // proving control of that address. Held in a ref, not a memo dep: the signer
  // is a fresh closure every render (it closes over the unmemoized
  // useSignBitcoinTx), and the deps object below is deliberately kept stable so
  // the agent-policy gate is not rebuilt each render. postBid reads the latest
  // signer off the ref when it actually runs (a user action, long after render).
  const { signBip322 } = useCat21SessionSigner();
  const signBip322Ref = useRef(signBip322);
  signBip322Ref.current = signBip322;
  // A buy-offer PSBT arrives with the seller's cat input (input 0) carrying
  // only its witnessUtxo; the buyer who built it cannot know the seller's
  // taproot internal key, so a taproot cat input has no `tapInternalKey`. The
  // software signer can't key-path-sign (and finalize) without it. Inject the
  // wallet's own internal key for any bare taproot input before signing, the
  // same way the generic `usePsbtSigner` does. No-op for inputs that already
  // carry it (mint/transfer, built with the wallet's own key) or aren't taproot.
  const addMissingTapInternalKeys = useAddTapInternalKeysIfMissing();
  const getAssumedSigningConfig = useGetAssumedZeroIndexSigningConfig();
  const cat21OrdClient = getCat21OrdApiClient();
  const catQuery = useQuery({
    queryKey: ['cat21-ord-cat', catIdHint],
    queryFn: () => cat21OrdClient.fetchCat21(catIdHint as string),
    enabled: catIdHint != null,
    staleTime: 30_000,
  });

  return useMemo<Cat21RpcDeps>(() => {
    const agentPolicy = makeAgentPolicyDeps({
      getState: () => store.getState(),
      dispatch: action => {
        // The deps factory's dispatch type is narrow on
        // incrementSpentToday; runtime is plain redux dispatch.
        dispatch(action);
      },
      accountId: accountKey,
      dayKeyFn: () => new Date().toISOString().slice(0, 10),
      getOwnAddresses: () => [paymentAddress ?? '', ordinalsAddress],
    });

    return {
      // ---- Real wires ----
      getAccountContext: () => {
        const policy = selectAgentPolicyForAccount(store.getState(), accountKey);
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
      recordSpend: sats => {
        dispatch(
          incrementSpentToday({
            accountId: accountKey,
            sats,
            dayKey: new Date().toISOString().slice(0, 10),
          })
        );
      },
      // The SDK validator behind the wallet's network and payment-address
      // translation, one function the seam specs call too.
      validateBuyOfferPsbt: validateBuyOfferPsbtWithSdk,
      // Wallet-routed broadcast via Leather's existing
      // `transactionsApi.broadcastTransaction` (the network's bitcoin API,
      // `BITCOIN_API_BASE_URL_MAINNET` = leather.mempool.space on
      // mainnet). Channel-decision delegated to the
      // SDK's `broadcastCat21` so oversize CAT-21 txs route to
      // Slipstream automatically.
      broadcast: async signedTxHex => {
        // The core's BroadcastPort hands us hex only; re-derive the weight
        // for broadcastCat21's mempool-vs-Slipstream channel choice.
        const weight = btc.Transaction.fromRaw(hex.decode(signedTxHex)).weight;
        const result = await broadcastCat21(
          { hex: signedTxHex, weight },
          async (rawHex: string) => {
            const resp = await bitcoinClient.transactionsApi.broadcastTransaction(rawHex);
            if (!resp.ok) {
              throw new Error(`broadcast HTTP ${resp.status}: ${await resp.text()}`);
            }
            return await resp.text();
          }
        );
        return { txid: result.txid, channel: result.channel };
      },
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
        return utxos.available.map(u => ({ txid: u.txid, vout: u.vout, value: u.value }));
      },
      // Four-class funding-safety scan, the last line of defence in autonomous
      // mode (no confirmation dialog). The SDK's `classifyOutpoint` merges the
      // full ord (inscriptions + runes + rare sats) and cat21-ord (cats); a
      // non-2xx from either REJECTS (the core then never auto-picks the coin).
      // The clean/has-assets/reject-on-unindexed decision is `classifyOutpoint-
      // Verdict` (unit-tested at the boundary). Do NOT catch-and-return-clean.
      classifyOutpoint: async (outpoint: string): Promise<UtxoClassification> =>
        classifyOutpointVerdict(
          outpoint,
          await sdkClassifyOutpoint(outpoint, {
            ordApiUrl: getOrdpoolOrdBasePath(),
            cat21OrdApiUrl: getCat21OrdBasePath(),
          })
        ),
      // What sits on a cat UTXO, from the same two indexes: every cat and ord
      // inscription with its satpoint, and the runes. The SDK refuses to move
      // a coin with anything on another sat than the cat; a failed read
      // rejects and is refused as unknown content, never read as "only the cat".
      catUtxoContent: {
        inspectCatUtxo: (outpoint: string) =>
          inspectCatUtxoViaOrd(outpoint, {
            ordApiUrl: getOrdpoolOrdBasePath(),
            cat21OrdApiUrl: getCat21OrdBasePath(),
          }),
      },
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
      // to building the listing. Autonomous mode skips the callback
      // upstream in cat21-rpc.service.ts.
      confirmListingPublication: () => Promise.resolve(),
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
      // `signSilently` is effectively unreachable from Path 2 today.
      // Path 3 (NMH-driven autonomous) is the genuine `signSilently`
      // caller and lands later via the background NMH listener.
      //
      // `inputIndexes === 'all'` is signalled to `useSignBitcoinTx` as
      // `undefined` (its convention for "sign every input"); a numeric
      // array passes through verbatim. After signing, `finalize()`
      // assembles witness data into the tx; `hex` + `weight` go to
      // the service for broadcast-channel decision and submission.
      signWithConfirmation: async (psbt, _intent, inputIndexes) => {
        const inputsToSign = inputIndexes === 'all' ? undefined : inputIndexes;
        const tx = btc.Transaction.fromPSBT(psbt);
        addMissingTapInternalKeys(tx, getAssumedSigningConfig(psbt, inputsToSign));
        const signedTx = await signBitcoinTx(tx.toPSBT(), inputsToSign);
        finalizeRemainingInputs(signedTx);
        return { hex: signedTx.hex, weight: signedTx.weight };
      },
      signSilently: async (psbt, inputIndexes) => {
        const inputsToSign = inputIndexes === 'all' ? undefined : inputIndexes;
        const tx = btc.Transaction.fromPSBT(psbt);
        addMissingTapInternalKeys(tx, getAssumedSigningConfig(psbt, inputsToSign));
        const signedTx = await signBitcoinTx(tx.toPSBT(), inputsToSign);
        finalizeRemainingInputs(signedTx);
        return { hex: signedTx.hex, weight: signedTx.weight };
      },
      // Buy-offer signer: signs ONLY the buyer's funding inputs
      // (`inputIndexes` = 1..N) and returns the half-signed PSBT bytes
      // WITHOUT finalizing: input 0 (the seller's cat) stays unsigned
      // for the seller to sign at accept time. `toPSBT()` serialises the
      // buyer's partial signatures; the seller loads it, signs input 0,
      // finalises, broadcasts.
      signBuyOfferInputs: async (psbt, inputIndexes) => {
        const signedTx = await signBitcoinTx(psbt, inputIndexes);
        return signedTx.toPSBT();
      },
      // Session-authenticated bid POST to the Bazaar. The SIGHASH_ALL sigs
      // commit the funds (the backend verifies them cryptographically), and a
      // session token proves control of the buyer's ordinals address so the
      // bid can only be filed under an address this wallet owns. Translates the
      // wallet's coarse network label to the bid DTO's enum via `toBidNetwork`
      // (mainnet⇒mainnet, regtest⇒regtest, any other⇒testnet3), so a regtest
      // bid matches a BACKEND_NETWORK=regtest backend. Throws on rejection so
      // the service's try/catch maps it to a typed 'broadcast-failed' denial.
      postBid: async postArgs => {
        const request = {
          network: toBidNetwork(postArgs.network),
          catTxid: postArgs.catTxid,
          catVout: postArgs.catVout,
          cats: postArgs.cats,
          headlineCatNumber: postArgs.headlineCatNumber,
          bidSats: postArgs.bidSats,
          buyerOrdinalsAddress: postArgs.buyerOrdinalsAddress,
          buyerPaymentAddress: postArgs.buyerPaymentAddress,
          sellerPaymentAddress: postArgs.sellerPaymentAddress,
          psbtBase64: postArgs.psbtBase64,
        };
        const address = postArgs.buyerOrdinalsAddress;
        let headers = await getOrCreateCat21Session({ address, signBip322: signBip322Ref.current });
        let result = await postBidToCat21Bazaar({ request, headers });
        // A cached token the backend rejects (expired, rotated): clear it, sign
        // a fresh one once, retry. Same recovery the listing flow uses.
        if (!result.ok && result.error.code === 'session-rejected') {
          clearCat21Session(address);
          headers = await getOrCreateCat21Session({ address, signBip322: signBip322Ref.current });
          result = await postBidToCat21Bazaar({ request, headers });
        }
        if (!result.ok) {
          throw new Error(
            result.error.detail ? `${result.error.code}: ${result.error.detail}` : result.error.code
          );
        }
      },
    };
    // tanstack-query returns a fresh result object on every render even
    // when the data didn't change. Depend on the load-bearing fields
    // (data + isLoading) so a stable query-result identity-change
    // doesn't rebuild the deps and re-create the agent-policy gate.
  }, [
    store,
    dispatch,
    paymentAddress,
    paymentPublicKey,
    ordinalsAddress,
    ordinalsPublicKey,
    networkLabel,
    accountKey,
    bitcoinClient,
    signBitcoinTx,
    addMissingTapInternalKeys,
    getAssumedSigningConfig,
    catIdHint,
    catQuery.data,
    catQuery.error,
  ]);
}
