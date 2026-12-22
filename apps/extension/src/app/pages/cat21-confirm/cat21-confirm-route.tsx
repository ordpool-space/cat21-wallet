import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';
import {
  type AgentPolicy,
  type AssetConsent,
  NBSP,
  consentGiven,
  formatSatAmount,
} from 'ordpool-sdk/core';

import { getBitcoinExplorerLink } from '@leather.io/features';
import { getCat21OrdApiClient, getOrdpoolOrdBasePath } from '@leather.io/services';
import { Button } from '@leather.io/ui';

import { catThumbnailSrc, fetchCatById } from '@shared/cat21/cat21-ord-cats';

import { Content } from '@app/components/layout';
import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';
import { Cat21CatUnitNotice } from '@app/features/cat21-confirmation/cat21-cat-unit-notice';
import {
  catContentUnknown,
  catUnitHoldsApprove,
  consentBoxShown,
  consentHoldsApprove,
  consentRequestOf,
  describeCatUnit,
  refusedAcceptLabel,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import { makeCat21ConfirmationCopy } from '@app/features/cat21-confirmation/cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from '@app/features/cat21-confirmation/cat21-confirmation-dialog';
import { Cat21CostLine } from '@app/features/cat21-confirmation/cat21-cost-line';
import {
  approveLabelWithAmount,
  describeCostLine,
  describeProceedsLine,
  fiatAtPrice,
  tipHoldsApprove,
} from '@app/features/cat21-confirmation/cat21-cost-line.model';
import {
  type ConsentRefusal,
  DAILY_LIMIT_NOT_CHECKED,
  clickRefusalView,
  humanizeCat21Error,
  mayBePosted,
  outcomeHoldsApprove,
  refusalHoldsApprove,
  refusedAllowlistAddress,
  shownConsentRefusal,
} from '@app/features/cat21-confirmation/cat21-error-copy';
import {
  Cat21FundingNotice,
  useRuneEtchingTxids,
} from '@app/features/cat21-confirmation/cat21-funding-notice';
import {
  type FundingCandidate,
  type FundingViewContext,
  coinListOpener,
  describeFundingNotice,
  describeFundingPicker,
  fundingPickerRuneNames,
  fundingPreviewCoin,
  heldBackLines,
  isApproveBlocked,
  noticeBesideLimit,
  oneCoinHasToCover,
  outpointOf,
  walletCoinLink,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { Cat21FundingPicker } from '@app/features/cat21-confirmation/cat21-funding-picker';
import {
  Cat21MintLanding,
  mintLandingConsents,
  mintLandingHoldsApprove,
  mintLandingOf,
} from '@app/features/cat21-confirmation/cat21-mint-landing';
import { Cat21OtherAddressFunds } from '@app/features/cat21-confirmation/cat21-other-address-funds';
import { Cat21ProceedsLine } from '@app/features/cat21-confirmation/cat21-proceeds-line';
import { contentReadEndedByLimit } from '@app/features/plain-send-coins/content-read-signal';
import { useOtherAddressFunds } from '@app/features/plain-send-coins/use-other-address-funds';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';
import { postCat21Result } from '@background/cat21/cat21-result-bus';
import { Cat21RpcService, resolveWalletFundingTopology } from '@background/cat21/cat21-rpc.service';
import { namingWhatStaysBooked } from '@background/cat21/daily-limit-booking';
import type { Cat21Transport } from '@background/cat21/mode-resolver';
import { cat21ActionForRoute, clearCat21Request } from '@background/cat21/popup-bridge';
import type { Cat21Intent, Cat21RpcBidSuccess, Cat21RpcResult } from '@background/cat21/types';

import { usePublishToOrderbook } from '../cat21-create-ask/use-publish-to-orderbook';
import { mayAutoConfirm } from './auto-confirm-gate';
import { Cat21OrderbookPublishStatus } from './cat21-orderbook-publish-status';
import { consentConfirmable } from './consent-confirmable';
import { consentOutlookOf, currentTransferConsentKey } from './consent-outlook';
import { type DeclaredCat21Intent, declaredCat21Intent } from './declared-cat21-intent';
import { extractCatIdHint } from './extract-cat-id-hint';
import { tradeNamesFor } from './trade-names';
import { useCat21CatUnit } from './use-cat21-cat-unit';
import { COINS_READ_AGAIN_MS, useCat21FundingPreview } from './use-cat21-funding-preview';
import { useCat21RequestFromUrl } from './use-cat21-request-from-url';
import { useCat21RpcDeps, useCat21SpentToday } from './use-cat21-rpc-deps';
import { useCurrentAgentPolicy } from './use-current-agent-policy';
import { useFreshFundingUtxos } from './use-fresh-funding-utxos';
import { useOtherAssetsOnCatCoins } from './use-other-assets-on-cat-coins';
import { useWindowReturn } from './use-window-return';
import { withShownCoinNames } from './with-shown-coin-names';

/**
 * What a refusal by the person's own limits was decided on. With another
 * policy, or another spend today, it says nothing any more.
 */
interface LimitBasis {
  policy: AgentPolicy | undefined;
  spentTodaySats: number | undefined;
}

/**
 * Generic container for the five Cat21 confirmation popups
 * (mint / transfer / create-ask / accept-bid / buy). The five routes
 * registered in `app-routes.tsx` all point at this single component, and
 * the route itself declares the action (`cat21ActionForRoute`). The payload
 * is bound to that action only when it has the action's shape
 * (`declaredCat21Intent`); otherwise it is refused, never re-routed to the
 * action it resembles.
 *
 * Two paths reach this route, distinguished by where the intent lives:
 *
 *   Path 2 (manual cat-flow)
 *     Intent rides on react-router's `location.state.intent`. The
 *     popup loads, the user sees the dialog, clicks Confirm, the
 *     service runs against the keychain and broadcasts. No
 *     chrome.runtime round-trip back to the background.
 *
 *   Path 3 (autonomous, NMH-driven)
 *     The background's NMH listener stashed the intent in
 *     chrome.storage.session and opened this popup with
 *     `?cat21RequestId=<id>`. `useCat21RequestFromUrl` reads the
 *     stash; if `transport === 'mcp-nmh'` we auto-confirm without a
 *     user click and post the result back to the background via
 *     `postCat21Result` so the NMH listener can write it over the
 *     port to the MCP agent. Storage is cleared on completion.
 *
 *     The popup may briefly flash visible for the user; that's by
 *     design: Chrome lets the user see (and intercept) any
 *     keychain-touching operation an agent triggers. The keychain
 *     itself requires the wallet to be unlocked, so a sleeping
 *     wallet rejects autonomous calls before any signature happens.
 */

function Cat21ConfirmRoute() {
  const location = useLocation();
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The full address a refusal names, shown on hover over the error line.
  const [errorTitle, setErrorTitle] = useState<string | null>(null);
  // A refusal by the person's own limits (caps, allowlist; HARD RULE #12 binds
  // both modes, no override): Approve stays disabled while those limits and
  // today's spend are what they were at the click.
  const [policyRefusal, setPolicyRefusal] = useState<LimitBasis | null>(null);
  // The transaction may have gone out: Approve stays held in this dialog, a
  // coin pick does not release it (outcomeHoldsApprove).
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  // Set on a successful `cat21_place_bid` (Path 2). The service already POSTed
  // the bid to the orderbook; this renders the "bid posted" acknowledgement
  // instead of silently navigating away.
  const [bidPosted, setBidPosted] = useState<Cat21RpcBidSuccess | null>(null);
  // Guard against `useEffect` firing the auto-confirm twice in
  // React strict mode (dev) and against re-mounts during the async
  // service call. A ref is stable across renders and survives the
  // strict-mode double-invoke.
  const autoConfirmedRef = useRef(false);

  const stateIntent = (location.state as { intent?: Cat21Intent } | null)?.intent;
  const urlRequest = useCat21RequestFromUrl();
  // Audit H1: gate Path 3 autoconfirm on the wallet being unlocked.
  // Otherwise an AFK user (or a sleeping wallet) sees no popup
  // interaction but the keychain access can still proceed if it's
  // ever cached. Hard-fail-closed: if locked, send a typed denial
  // back to the agent instead of triggering keychain decryption.
  const isWalletUnlocked = useHasActiveInMemoryWalletSecretKey();
  // Distinguishes a wallet that is merely DERIVING its in-memory key on popup
  // boot (the browser session still holds the encryptionKey, so it WILL unlock)
  // from one that is genuinely logged out (no session key). The Path-3
  // autoconfirm below must WAIT for derivation rather than false-deny a
  // legitimately-unlockable wallet; only a truly logged-out wallet earns the
  // terminal wallet-locked denial. `undefined` while the async read is in
  // flight (also treated as "wait").
  const [hasSessionKey, setHasSessionKey] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void chrome.storage.session.get(['encryptionKey']).then(({ encryptionKey }) => {
      if (!cancelled) {
        setHasSessionKey(typeof encryptionKey === 'string' && encryptionKey.length > 0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The popup may be reached two ways: Path 2 (intent on react-router
  // `location.state`) or Path 3 (the background's NMH listener stashed
  // it under `?cat21RequestId=<id>` via popup-bridge). URL wins when
  // present so a stray location.state from a previous navigation
  // can't override a fresh agent-driven request.
  const requestedIntent: Cat21Intent | undefined =
    urlRequest.status === 'ready' ? urlRequest.intent : stateIntent;
  const transport: Cat21Transport = urlRequest.status === 'ready' ? urlRequest.transport : 'popup';

  // The action is the one this route DECLARES (the background opened the route
  // for the NMH method name; each Path-2 page navigates to its own route), never
  // the one the payload's shape suggests (HARD RULE #6). A payload that does not
  // have the declared action's shape binds to nothing and is refused below.
  const declaredAction = cat21ActionForRoute(location.pathname);
  // Memoised, so what is derived from it (the gate's names) is computed once per request.
  const declared = useMemo(
    () =>
      requestedIntent && declaredAction
        ? declaredCat21Intent(declaredAction, requestedIntent)
        : null,
    [requestedIntent, declaredAction]
  );
  const intent = declared?.intent;

  // catId for the deps' cat21-ord pre-fetch (used by `resolveCatUtxo`).
  // Transfer/createAsk carry it as `catId`; acceptBid as `expectedCatId`;
  // mint has none. The hook treats `undefined` as "no cat to look up".
  const catIdHint = extractCatIdHint(intent);
  // The account's limits as they are now, changed in another window or not.
  const policy = useCurrentAgentPolicy();
  const deps = useCat21RpcDeps(catIdHint, policy);
  const orderbook = usePublishToOrderbook();

  // Path-3 funding gate. mint/transfer/buy read the native-segwit spendable set
  // during their funding pick; `useCurrentNativeSegwitUtxos` reports `isLoading`
  // (state !== 'success') until its first fetch lands. On a fresh popup boot
  // that query is still loading, so the single-shot autoconfirm must WAIT for it
  // instead of firing on the still-empty set and false-rejecting a fundable
  // action as "insufficient funds". createAsk + acceptBid take no funding,
  // so they are not gated on it. (Same React-Query cache key as the deps hook;
  // this second call dedupes, no extra fetch.) The dialog reads the set fresh
  // when it opens and counts as loading until that read is in
  // (`useFreshFundingUtxos`), so it never funds from a set cached before the
  // account's last broadcast.
  const fundingUtxos = useFreshFundingUtxos(deps.getAccountContext().paymentAddress);
  // Today's booked spend, which the caps check reads; the autoconfirm waits for it.
  const spentToday = useCat21SpentToday();
  // An agent, or another window, may have spent meanwhile.
  useWindowReturn(() => void spentToday.refetch());
  // What an inbound bid pays and the seller input it pays back, as
  // acceptBid validates it (null for every other action, or an offer it
  // would refuse).
  const acceptBidProceeds = useMemo(
    () =>
      intent != null && 'expectedPriceSats' in intent
        ? new Cat21RpcService(deps).acceptBidProceeds(intent)
        : null,
    // `policy` is read behind `deps`, whose object stays the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [intent, deps, policy]
  );
  // The wallet's BTC price, for the cost line's fiat half.
  const btcMarketData = useCryptoCurrencyMarketDataMeanAverage('BTC');
  const fiatOf = fiatAtPrice(btcMarketData?.price ?? null);
  const fundingQueryLoading = fundingUtxos.loading;
  const intentNeedsFunding =
    urlRequest.status === 'ready' &&
    declared != null &&
    declared.kind !== 'create_ask' &&
    declared.kind !== 'accept_bid';

  // Path-3 cat-resolution gate. transfer / acceptBid resolve a cat UTXO
  // synchronously in the deps' `resolveCatUtxo`, backed by the cached
  // `/cat/<id>` fetch keyed on `catIdHint`. On a cold NMH boot that fetch may
  // not have landed when the funding gate opens, so a funding-gated autoconfirm
  // would fire early and the service would reject with `cat-data-not-loaded`.
  // WAIT for it too (same query key as the deps hook; this dedupes, no extra
  // fetch). Intents with no cat (mint) pass `catIdHint === undefined`, are not
  // enabled, and skip the gate.
  const catQuery = useQuery({
    queryKey: ['cat21-ord-cat', catIdHint],
    queryFn: () =>
      catIdHint
        ? fetchCatById(getCat21OrdApiClient(), catIdHint)
        : Promise.reject(new Error('no cat to read')),
    enabled: catIdHint != null,
  });
  const catQueryLoading = catQuery.isLoading;

  const { chain } = useCurrentNetworkState();
  // Gate on fundingQueryLoading: a preview over the still-loading empty utxo set
  // caches a wrong `insufficient` for a funded wallet. Gate on catQueryLoading:
  // transfer and buy resolve their cat inside the preview.
  // The coin the person picked in the coin picker; null keeps the SDK's own
  // choice. The preview re-runs with it, and execution pins what it resolved.
  const [pickedCoin, setPickedCoin] = useState<FundingCandidate | null>(null);
  // Whether the coin list is open. Held here because the picker unmounts while
  // the preview re-runs after a pick; it opens on its own while Approve waits
  // for a pick (`mustChoose`). Both belong to one dialog: the route is mounted
  // fresh per dialog (`Cat21ConfirmDialogRoute`).
  const [pickerOpen, setPickerOpen] = useState(false);
  // What sits on the cat UTXO a transfer, ask, buy or accept moves, under
  // the rule its execute applies (a bid against the names it carries): every
  // item is named, and a coin the SDK refuses holds Approve with the SDK's
  // sentence before the click.
  const tradeNames = useMemo(
    () => tradeNamesFor(declared, transport, new Cat21RpcService(deps)),
    // `policy` is read behind `deps`, whose object stays the same: a gate that
    // refuses the action keeps its names to itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [declared, transport, deps, policy]
  );
  // The person may confirm what leaves with the coin of a manual transfer or
  // the seller's manual accept, whichever transport delivered it: the click
  // in this dialog is the only source of the confirmation. An autonomous
  // request never shows a box.
  const confirmable = consentConfirmable(declared);
  // Another coin helps nobody while a limit holds the button, and after a
  // transaction that may be out nothing about coins is told any more.
  const [heldByLimit, setHeldByLimit] = useState(false);
  const readsWithoutLimit = heldByLimit ? 'once' : 'repeat';
  const coinReads = outcomeUnknown ? 'off' : readsWithoutLimit;
  const catUnit = useCat21CatUnit(
    declared,
    deps,
    catQueryLoading,
    tradeNames,
    confirmable,
    coinReads
  );
  // What is on the coin stays on it: a coin the action cannot move is not
  // helped by another funding coin.
  const catRefusedForGood = catUnit.status === 'refused' && !catContentUnknown(catUnit);
  // The person's confirmations, by token: empty when the dialog opens, never
  // read from storage. A request with another token shows unticked.
  const [assetConsents, setAssetConsents] = useState<AssetConsent[]>([]);
  const fundingState = useCat21FundingPreview(
    intent,
    deps,
    fundingQueryLoading,
    catQueryLoading,
    pickedCoin,
    fundingUtxos.setKey,
    fundingUtxos.readFailed,
    catRefusedForGood && coinReads === 'repeat' ? 'once' : coinReads,
    assetConsents
  );
  // A read of the plan under way may still change its coin and its price.
  const planIsRead = useIsFetching({ queryKey: ['cat21-funding-preview'] }) === 0;
  // Sats at other addresses cannot pay a mint, a transfer or a bid. Their
  // coins are scanned once the price is in and the payment address does not
  // cover it: only then would a person need them.
  const elsewhere = useOtherAddressFunds({
    coins: fundingUtxos.otherAddressCoins,
    paymentAddress: deps.getAccountContext().paymentAddress,
    enabled: fundingState.status === 'insufficient' || fundingState.status === 'expert-required',
  });
  const otherAssetsOnCatCoins = useOtherAssetsOnCatCoins(
    fundingUtxos.catCoins,
    deps,
    fundingState.status === 'insufficient' && coinReads === 'repeat'
  );
  // What the person pays and the size, from the same preview, in sats and in
  // the wallet's BTC price (no price: sats only).
  const costLineModel = describeCostLine(intent, fundingState);
  // The person's own limits, checked for every action before the click by the
  // service's own check. The click runs the check again, and the signer books
  // against it. Only the daily limit needs today's booked spend: while that is
  // not read, the other limits are told all the same.
  const paidSats = costLineModel?.youPaySats ?? null;
  const spentTodaySats = spentToday.isError ? undefined : spentToday.data;
  const policyRefused =
    policyRefusal != null &&
    policyRefusal.policy === policy &&
    policyRefusal.spentTodaySats === spentTodaySats;
  const limit = useMemo(() => {
    if (declared == null) return null;
    const denial = new Cat21RpcService(deps).limitDenial(declared, transport, paidSats);
    if (denial == null || !refusalHoldsApprove(denial.reason, denial.detail)) return null;
    return {
      sentence: humanizeCat21Error(denial.reason, denial.detail),
      address: refusedAllowlistAddress(denial.detail),
    };
    // `policy` and `spentTodaySats` are read behind `deps`, whose object stays the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [declared, deps, transport, paidSats, policy, spentTodaySats]);
  useEffect(() => setHeldByLimit(limit != null || policyRefused), [limit, policyRefused]);
  // The click needs today's spend for the daily limit of a policy, and to book
  // what the action spends; an ask or an accept without a policy needs neither.
  const needsSpentToday =
    spentTodaySats === undefined &&
    declared != null &&
    (policy != null || (declared.kind !== 'create_ask' && declared.kind !== 'accept_bid'));
  // The request to confirm: a transfer's from its preview (the simulated
  // transaction), an accept's from the bid's own outputs.
  const acceptConsentQuery = useQuery({
    // A policy that does not allow the accept gives no request to confirm.
    queryKey: ['cat21-accept-consent-request', declared, deps.catUtxoContent, policy ?? null],
    enabled: confirmable && declared?.kind === 'accept_bid' && !outcomeUnknown,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: ({ state }) =>
      coinReads === 'repeat' &&
      state.data?.unchecked != null &&
      !consentGiven(state.data, assetConsents) &&
      !contentReadEndedByLimit(state.data.outpoint)
        ? COINS_READ_AGAIN_MS
        : false,
    queryFn: () =>
      declared?.kind === 'accept_bid'
        ? new Cat21RpcService(deps).acceptBidConsentRequest(declared.intent)
        : Promise.resolve(null),
  });
  // What the dialog knows about that request: a transfer's counts only once
  // its preview ran for the current recipient, cat coin and fee rate, so a
  // preview still loading, failed, stale or late holds a coin that needs a
  // confirmation, and a finished "nothing leaves" releases it.
  const consentOutlook = consentOutlookOf(
    confirmable ? (declared?.kind ?? null) : null,
    fundingState,
    acceptConsentQuery.data ?? null,
    currentTransferConsentKey(declared, catUnit)
  );
  const assetConsentRequest = consentRequestOf(consentOutlook);
  const confirmedConsents =
    assetConsentRequest && consentGiven(assetConsentRequest, assetConsents)
      ? [{ token: assetConsentRequest.token }]
      : [];
  // What a mint's new cat lands on: information for what stays the wallet's
  // own, a box per request for what leaves it; the same confirmations state.
  const mintLanding = mintLandingOf(fundingState);
  // While one of its requests is open, the landing's sentence above the boxes
  // stands for a click's refusal; a limit the action is over still shows.
  const landingRequestOpen = mintLandingHoldsApprove(mintLanding, assetConsents);
  // Rune etching links for the coin cards, resolved for every rune on a listed coin.
  const pickerRuneTxids = useRuneEtchingTxids(
    fundingPickerRuneNames(fundingState),
    getOrdpoolOrdBasePath()
  );
  // A card's "Check again" scans the coins once more. The preview is reset, not
  // only refetched, so the dialog shows "Checking…" and holds Approve until the
  // fresh answer is in.
  const queryClient = useQueryClient();
  function rescanFundingCoins() {
    setConsentRefusal(null);
    void queryClient.resetQueries({ queryKey: ['cat21-funding-preview'] });
  }
  // A click refused for its confirmation: the SDK's sentence stands above what
  // goes along, and the requests are read again, so the boxes are the
  // requests as they are now, unticked, with Approve held until they are. The
  // sentence goes with the next tick, pick, scan or click, and shows only
  // while a box for a request it is about is open (`shownConsentRefusal`).
  const [consentRefusal, setConsentRefusal] = useState<ConsentRefusal | null>(null);
  function changeAssetConsents(next: AssetConsent[]) {
    setConsentRefusal(null);
    setAssetConsents(next);
  }
  function readConsentRequestsAgain() {
    for (const queryKey of [
      ['cat21-funding-preview'],
      ['cat21-accept-consent-request'],
      ['cat21-cat-unit'],
    ]) {
      void queryClient.resetQueries({ queryKey });
    }
  }
  // A person may confirm a cat coin that could not be checked. Once it is
  // checked, that tick was for something else: it goes, and the requests are
  // read for what is on the coin. Before paint, so no click falls in between.
  const catWasUnchecked = useRef(false);
  const catIsUnchecked = catContentUnknown(catUnit);
  const catIsRead = catUnit.status !== 'loading';
  useLayoutEffect(() => {
    if (!catIsRead) return;
    if (catWasUnchecked.current && !catIsUnchecked) {
      setAssetConsents([]);
      void queryClient.resetQueries({ queryKey: ['cat21-funding-preview'] });
      void queryClient.resetQueries({ queryKey: ['cat21-accept-consent-request'] });
    }
    catWasUnchecked.current = catIsUnchecked;
  }, [catIsRead, catIsUnchecked, queryClient]);

  async function runService(action: DeclaredCat21Intent): Promise<Cat21RpcResult> {
    const service = new Cat21RpcService(deps);
    // mint, transfer and buy pin the coin the preview showed (the asset coin
    // the notice named, the SDK's choice or the human's pick), so execution
    // spends exactly that coin, the one the cost line describes. On a dropped
    // pin (gone from the set, or carrying more than shown) the service denies
    // `funding-selection-changed` and nothing is signed; the
    // preview then runs again for a new click. Every other preview state
    // (blocked, insufficient, autonomous) pins nothing, so the service runs
    // under the `'refuse'` policy, which refuses any asset coin.
    const previewCoin = fundingPreviewCoin(fundingState);
    // An ask or bid from the popup's own forms names the chosen cat; the
    // names of everything else on its coin are what this dialog showed. An
    // agent's request (Path 3) keeps the names the agent gave.
    function named<T extends { expectedCatIds: string[]; expectedInscriptionIds: string[] }>(
      bid: T
    ): T {
      return transport === 'popup' ? withShownCoinNames(bid, catUnit) : bid;
    }
    // The declared action, exhaustively: a sixth action is a compile error here.
    switch (action.kind) {
      case 'mint':
        return service.mint(
          action.intent,
          transport,
          previewCoin,
          mintLandingConsents(mintLanding, assetConsents)
        );
      case 'transfer':
        return service.transfer(action.intent, transport, previewCoin, confirmedConsents);
      case 'place_bid':
        return service.placeBid(named(action.intent), transport, previewCoin);
      case 'create_ask':
        return service.createAsk(named(action.intent), transport);
      case 'accept_bid':
        return service.acceptBid(action.intent, transport, confirmedConsents);
      default: {
        const exhaustive: never = action;
        return exhaustive;
      }
    }
  }

  // Path 3 finalisation: post the rpc result onto the result bus so
  // the NMH listener's `subscribeToCat21Result` resolves; then clear
  // the storage entry (defence in depth: the relay's `finally` also
  // clears, but if the popup was killed mid-flight we still clean up).
  async function finalisePath3(requestId: string, result: Cat21RpcResult): Promise<void> {
    await postCat21Result(msg => chrome.runtime.sendMessage(msg), requestId, result);
    await clearCat21Request(
      {
        set(items) {
          return chrome.storage.session.set(items);
        },
        get(keys) {
          return chrome.storage.session.get(keys);
        },
        remove(keys) {
          return chrome.storage.session.remove(keys);
        },
      },
      requestId
    );
  }

  // Confirm shared between user-click and Path-3-auto. Idempotent
  // via the `isSubmitting` setter: a second click while submitting
  // is a noop. For Path 3 the `useEffect` below calls this exactly
  // once via `autoConfirmedRef`.
  //
  // Path 2 createAsk success does NOT navigate away: instead the
  // just-validated ask is published to the orderbook and the popup
  // renders the publish state machine (resolving → signing-session →
  // posting → success | error). On Path 3 the service has already
  // published it (`publishAsk`) before the result arrives here.
  function confirm(action: DeclaredCat21Intent) {
    setIsSubmitting(true);
    setError(null);
    setErrorTitle(null);
    setConsentRefusal(null);
    void (async () => {
      const result = await namingWhatStaysBooked(deps.bookings, () => runService(action));
      setIsSubmitting(false);
      if (urlRequest.status === 'ready') {
        // Deliver the result to the agent's result bus (Path 3), FIRE-AND-
        // FORGET: the NMH relay listens for it, so the popup must not await a
        // response. A slow or absent receiver otherwise HANGS the underlying
        // sendMessage, which stalled the popup's own outcome below and left an
        // autonomous denial invisible in the briefly-flashed popup. Decouple
        // the agent-bus post from the human-visible outcome.
        void finalisePath3(urlRequest.requestId, result).catch(() => undefined);
      }
      if (result.ok) {
        if (transport === 'popup' && result.value.kind === 'ask' && action.kind === 'create_ask') {
          const { ask } = result.value;
          orderbook.publish({
            catId: ask.catId,
            askSats: ask.priceSats,
            paymentAddress: ask.paymentAddress,
            sellerUtxo: ask.sellerUtxo,
          });
          return;
        }
        // Path 2 buy: the service already POSTed the bid; show the
        // acknowledgement rather than navigating straight back. Path 3
        // keeps the return-the-payload contract (the agent gets the
        // `{ kind: 'bid', psbtBase64, ... }` result over the port).
        if (transport === 'popup' && result.value.kind === 'bid') {
          setBidPosted(result.value);
          return;
        }
        void navigate(-1);
        return;
      }
      const { reason, detail } = result.value;
      // The user reads an actionable, second-person sentence, never the raw
      // `reason: detail` code (§7.4 / §7.6). A funding
      // block's copy follows its structured cause, not the SDK's wording; a
      // refusal that asks for a confirmation shows the SDK's own sentence.
      const refusal = clickRefusalView(result.value);
      setError(refusal.error);
      setConsentRefusal(refusal.consentRefusal);
      if (refusal.consentRefusal) readConsentRequestsAgain();
      // The coins may not be what the plan was made for: a new plan, for a new
      // click. After an unknown outcome none is made.
      if (!outcomeHoldsApprove(reason)) {
        void queryClient.resetQueries({ queryKey: ['cat21-funding-preview'] });
      }
      setErrorTitle(refusedAllowlistAddress(detail));
      setPolicyRefusal(refusalHoldsApprove(reason, detail) ? { policy, spentTodaySats } : null);
      // What the try booked counts from now on.
      void spentToday.refetch();
      if (outcomeHoldsApprove(reason)) setOutcomeUnknown(true);
    })();
  }

  // Path 3 autoconfirm: when an NMH-driven request lands `ready`
  // and policy/transport allow autonomous, fire `confirm` without
  // waiting for a click. The mode-resolver then either signs
  // silently (autonomous granted) or surfaces a typed denial
  // (policy refused / agent-mode off), and either outcome is what
  // gets posted back to the agent.
  //
  // The dep array reads `urlRequest.status` only; the `transport`
  // field exists only on the `'ready'` variant of the union, so we
  // narrow inside the body and use `transport` (already narrowed
  // above) which TypeScript can index safely.
  useEffect(() => {
    if (urlRequest.status !== 'ready') return;
    // A stashed request whose payload does not have the declared action's shape
    // is answered once with a typed denial, in any mode, and never confirmed:
    // the agent learns why instead of waiting on a dialog that cannot proceed.
    const declaredRequest = declared;
    if (declaredRequest == null) {
      if (autoConfirmedRef.current) return;
      autoConfirmedRef.current = true;
      // Fire-and-forget, like the confirm path below: the NMH relay listens for
      // the post, so the popup must not wait on a response that may never come.
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: {
          reason: 'intent-shape-invalid',
          detail: `declared-action-mismatch: the payload is not a ${declaredAction ?? 'known'} intent`,
        },
      }).catch(() => undefined);
      return;
    }
    // Only an NMH request that explicitly declares `mode: 'autonomous'` may
    // auto-sign without a human click; every other request falls through to the
    // human-confirm dialog below (see `mayAutoConfirm`).
    if (!mayAutoConfirm(urlRequest)) return;
    if (autoConfirmedRef.current) return;
    // Audit H1: locked-wallet gate. Never let the autoconfirm reach a service
    // call (and therefore any keychain access) while the wallet is not unlocked.
    if (!isWalletUnlocked) {
      // But a fresh popup boot derives the in-memory key ASYNC from the session
      // encryptionKey, so `isWalletUnlocked` is transiently false before the
      // key lands. If the session still holds the key (or we haven't finished
      // checking), WAIT: do not latch, do not deny. The effect re-runs when
      // `isWalletUnlocked` flips true (it is in the dep array) and auto-confirms
      // then. Latching + denying here is the race that false-denied a
      // legitimately-unlockable wallet. Only a genuinely logged-out wallet
      // (no session key) gets the terminal wallet-locked denial.
      if (hasSessionKey !== false) return;
      autoConfirmedRef.current = true;
      const { requestId } = urlRequest;
      void finalisePath3(requestId, {
        ok: false,
        value: { reason: 'agent-disabled', detail: 'wallet-locked' },
      });
      return;
    }
    // Wait for the funding UTXO query's first success before firing a
    // funding-requiring autoconfirm; otherwise the funding pick reads an empty
    // spendable set and false-rejects with "insufficient funds". WAIT, do not
    // deny: the effect re-runs when `fundingQueryLoading` flips (it is in the
    // dep array), and a genuinely unfunded wallet still reaches a real
    // insufficient-funds rejection once the query settles.
    if (intentNeedsFunding && fundingQueryLoading) return;
    // A failed read of the coin set is a terminal answer, not a wait: there is
    // no set to fund from, so the agent is told instead of left waiting.
    if (intentNeedsFunding && fundingUtxos.readFailed) {
      autoConfirmedRef.current = true;
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: 'funding-read-failed: the coin set could not be read',
        },
      });
      return;
    }
    // Cat-bearing autonomous actions (transfer / acceptBid) must not fire
    // before the cat UTXO is resolvable; otherwise the service rejects with
    // `cat-data-not-loaded`. WAIT, do not deny: the effect re-runs when
    // `catQueryLoading` flips (it is in the dep array). A genuinely bad cat id
    // still reaches a real rejection once the query settles with an error.
    if (catIdHint != null && catQueryLoading) return;
    // The caps count from today's booked spend, read from the service
    // worker's ledger: an autoconfirm before a read made for this dialog is
    // in would be refused for the missing figure, not by the caps. WAIT: the
    // effect re-runs when the read settles (it is in the dep array). A failed
    // read is a terminal answer with the ledger's own reason.
    if (!spentToday.isFetchedAfterMount || spentToday.isFetching) return;
    if (spentToday.isError) {
      autoConfirmedRef.current = true;
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: `spend-ledger-not-read: ${spentToday.error.message}`,
        },
      });
      return;
    }
    autoConfirmedRef.current = true;
    confirm(declaredRequest);
    // `deps` and `confirm` close over many things that re-render-thrash
    // (the React-Query cache snapshot, the redux store reference,
    // etc.). The `autoConfirmedRef` guard keeps this at-most-once;
    // intentionally not listing the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    urlRequest.status,
    isWalletUnlocked,
    hasSessionKey,
    intentNeedsFunding,
    fundingQueryLoading,
    fundingUtxos.readFailed,
    catIdHint,
    catQueryLoading,
    spentToday.isFetchedAfterMount,
    spentToday.isFetching,
    spentToday.isError,
  ]);

  if (urlRequest.status === 'loading') {
    return <div data-testid="cat21-confirm-loading">Loading request…</div>;
  }

  if (urlRequest.status === 'expired') {
    return (
      <div data-testid="cat21-confirm-expired">
        Request expired. Re-issue from the agent or open from the wallet UI.
      </div>
    );
  }

  if (urlRequest.status === 'error') {
    return (
      <div data-testid="cat21-confirm-storage-error">
        Could not read request from storage: {urlRequest.message}
      </div>
    );
  }

  if (requestedIntent && !declared) {
    return (
      <div data-testid="cat21-confirm-intent-mismatch">
        This request does not match the action it was opened for, so nothing was signed. Issue it
        again from the agent or the wallet.
      </div>
    );
  }

  if (!declared || !intent) {
    return (
      <div data-testid="cat21-confirm-missing-intent">
        Missing intent. Re-open from the wallet UI.
      </div>
    );
  }

  // orderbook publish in flight or settled: replaces the confirmation
  // dialog once the createAsk gate has succeeded (Path 2 only).
  if (orderbook.state.step !== 'idle') {
    return (
      <Cat21OrderbookPublishStatus state={orderbook.state} onClose={() => void navigate(-1)} />
    );
  }

  // Bid posted (Path 2 buy success): the service already published the
  // bid to the orderbook. Acknowledge and let the buyer close.
  if (bidPosted) {
    return (
      <Content>
        <Flex direction="column" gap="space.05" px="space.05" data-testid="cat21-bid-posted">
          <styled.h1 textStyle="heading.03">Bid posted</styled.h1>
          <styled.p textStyle="body.02">
            You bid{NBSP}
            {formatSatAmount(bidPosted.bidSats)} for Cat{NBSP}#{bidPosted.catNumber}. The seller can
            now accept it. You'll pay only if they do.
          </styled.p>
          <Button
            variant="solid"
            fullWidth
            type="button"
            onClick={() => void navigate(-1)}
            data-testid="cat21-bid-posted-done"
          >
            Done
          </Button>
        </Flex>
      </Content>
    );
  }

  const copy = makeCat21ConfirmationCopy(intent, catQuery.data?.number ?? null);

  // The cat this action touches, drawn locally from txid + block hash (no
  // fetch). Shown so the user visually confirms WHICH cat they are selling /
  // sending / bidding on, not just its id. Empty when it cannot be drawn (an
  // unconfirmed or unresolved cat) or when there is no cat (mint).
  const renderedCat = catQuery.data ? catThumbnailSrc(catQuery.data) : '';
  const catImageSrc = renderedCat || undefined;

  // Notice + CTA gate from one model so they cannot disagree. mint, transfer and
  // buy have a preview; create-ask and accept-bid spend no funding coin and
  // are `not-applicable` (no notice, CTA ungated).
  const fundingModel = describeFundingNotice(fundingState);
  // The notice shown: one problem box per decision, so a limit's sentence
  // replaces the "can't fund" notice beside it (`noticeBesideLimit`). The CTA
  // gate below still reads the full model.
  const shownNotice = noticeBesideLimit(
    fundingModel,
    isSubmitting || limit != null || (policyRefused && error != null)
  );
  const unreadLimit =
    needsSpentToday && spentToday.isError
      ? { sentence: DAILY_LIMIT_NOT_CHECKED, address: null }
      : null;
  // One sentence stands above the button: the reason that holds it now. A
  // transaction that may be out comes first and stays, then a click a limit
  // refused, then the limit itself, which takes the place of any other answer
  // to a click (one that may have reached the orderbook stays beside it).
  // While the action runs, what it books is no reason to show.
  const shownLimit =
    isSubmitting || outcomeUnknown || policyRefused ? null : (limit ?? unreadLimit);
  const outdatedRefusal = policyRefusal != null && !policyRefused;
  const answerSteppedBack = (landingRequestOpen && !policyRefused) || outdatedRefusal;
  const clickError = !outcomeUnknown && answerSteppedBack ? null : error;
  function shownError(): string | null {
    if (shownLimit == null) return clickError;
    return mayBePosted(clickError) ? `${clickError} ${shownLimit.sentence}` : shownLimit.sentence;
  }
  const accountContext = deps.getAccountContext();
  const fundingViewContext: FundingViewContext = {
    feeRate: 'feeRate' in intent ? intent.feeRate : null,
    linkFor: walletCoinLink({
      mainnet: chain.bitcoin.bitcoinNetwork === 'mainnet',
      runeEtchingTxid: name => pickerRuneTxids[name] ?? null,
      txLink: linkForTxid,
    }),
    topology: resolveWalletFundingTopology(
      accountContext.paymentAddress,
      accountContext.ordinalsAddress
    ),
  };
  const pickerModel = describeFundingPicker(fundingState, fundingViewContext);
  // An ask or an accept pays the person; their line says what they
  // receive. An ask's seller input is the cat's coin, the value
  // `resolveCatUtxo` builds the ask on (the same cached /cat/<id>).
  const proceedsModel = describeProceedsLine(
    intent,
    catQuery.data?.value ?? null,
    acceptBidProceeds
  );
  function renderCostLine() {
    if (outcomeUnknown) return undefined;
    if (costLineModel != null) {
      return (
        <Cat21CostLine
          model={costLineModel}
          fiat={fiatOf}
          onChangeCoin={() => setPickerOpen(true)}
        />
      );
    }
    if (proceedsModel != null) return <Cat21ProceedsLine model={proceedsModel} fiat={fiatOf} />;
    // A tipped mint whose preview is done but whose cost the line refused:
    // say why Approve waits (while the preview runs, its notice says so).
    if (
      !landingRequestOpen &&
      tipHoldsApprove(intent, costLineModel) &&
      (fundingState.status === 'ready' || fundingState.status === 'asset-notice')
    ) {
      return (
        <styled.p textStyle="body.02" data-testid="cat21-cost-tip-held">
          This mint pays a tip, and what it costs could not be worked out, so it cannot be approved.
          Try again in a moment.
        </styled.p>
      );
    }
    return undefined;
  }
  function linkForTxid(txid: string) {
    return getBitcoinExplorerLink({
      id: txid,
      type: 'tx',
      networkPreference: chain.bitcoin.bitcoinNetwork,
    });
  }
  function pickCoin(outpoint: string) {
    if (fundingState.status === 'not-applicable' || fundingState.status === 'loading') return;
    if (fundingState.status === 'error' || fundingState.status === 'coins-not-read') return;
    // Only a row the picker offers as pickable is taken, not just any outpoint.
    const row = pickerModel?.rows.find(r => r.card.outpoint === outpoint);
    if (row == null || !row.pickable) return;
    const coin = fundingState.picker.candidates.find(c => outpointOf(c) === outpoint);
    if (coin) {
      setPickedCoin(coin);
      // Another coin can change the fee and so the spend a limit refused.
      setPolicyRefusal(null);
      setError(null);
      setErrorTitle(null);
      setConsentRefusal(null);
    }
  }
  const catUnitView = describeCatUnit(catUnit, fundingViewContext.linkFor);
  const fundingBox =
    shownNotice.kind === 'none' &&
    pickerModel == null &&
    mintLanding == null &&
    elsewhere == null ? undefined : (
      <>
        {shownNotice.kind === 'none' ? null : (
          <Cat21FundingNotice
            model={shownNotice}
            context={fundingViewContext}
            heldBack={heldBackLines(fundingUtxos.heldBack, otherAssetsOnCatCoins)}
            oneCoinPays={oneCoinHasToCover(fundingState, fundingUtxos.freeCoins)}
            onChooseCoin={() => setPickerOpen(true)}
          />
        )}
        {elsewhere ? <Cat21OtherAddressFunds funds={elsewhere} /> : null}
        {mintLanding ? (
          <Cat21MintLanding
            landing={mintLanding}
            consents={assetConsents}
            onChange={changeAssetConsents}
          />
        ) : null}
        {coinListOpener(pickerModel, costLineModel != null, shownNotice) === 'own' &&
        !pickerOpen ? (
          <styled.button
            type="button"
            onClick={() => setPickerOpen(true)}
            textStyle="label.02"
            textDecoration="underline"
            cursor="pointer"
            alignSelf="flex-start"
            data-testid="cat21-funding-choose-coin"
          >
            Choose a coin
          </styled.button>
        ) : null}
        {pickerModel ? (
          <Cat21FundingPicker
            model={pickerModel}
            open={pickerOpen || pickerModel.mustChoose}
            onPick={pickCoin}
            onScan={rescanFundingCoins}
          />
        ) : null}
      </>
    );
  // What sits on the cat's coin comes first, then the funding coin. A refused
  // cat coin funds nothing, so its sentence stands alone.
  const fundingArea =
    catUnitView == null ? (
      fundingBox
    ) : (
      <>
        <Cat21CatUnitNotice
          view={catUnitView}
          consent={
            consentBoxShown(catUnitView, assetConsentRequest) && assetConsentRequest ? (
              <Cat21AssetConsent
                request={assetConsentRequest}
                consents={assetConsents}
                onChange={changeAssetConsents}
              />
            ) : undefined
          }
        />
        {catUnitView.kind === 'refused' ? null : fundingBox}
      </>
    );
  const consentRequestOpen =
    consentHoldsApprove(catUnit, consentOutlook, assetConsents) || landingRequestOpen;
  // The SDK's sentence of a click refused for its confirmation, above the list
  // it asks to read again, while a box for a request it is about is shown.
  // The boxes on screen: the cat coin's while its notice shows it, the mint's
  // landing while the funding area shows.
  const catCoinBox =
    catUnitView != null && consentBoxShown(catUnitView, assetConsentRequest)
      ? assetConsentRequest
      : null;
  const landingBoxes = catUnitView?.kind === 'refused' ? [] : (mintLanding?.requests ?? []);
  const refusalSentence = shownConsentRefusal(
    consentRefusal,
    [...(catCoinBox ? [catCoinBox] : []), ...landingBoxes],
    assetConsents
  );
  // One line at a time: the coins' own check says it already.
  const limitsChecking =
    needsSpentToday && !spentToday.isError && limit == null && fundingModel.kind !== 'checking';
  const decisionNotes =
    refusalSentence == null && !limitsChecking ? (
      fundingArea
    ) : (
      <>
        {refusalSentence == null ? null : (
          <styled.p textStyle="body.02" overflowWrap="anywhere" data-testid="cat21-consent-refusal">
            {refusalSentence}
          </styled.p>
        )}
        {fundingArea}
        {limitsChecking ? (
          <styled.p
            textStyle="body.02"
            color="ink.text-subdued"
            data-testid="cat21-limits-checking"
          >
            Checking your spending limits…
          </styled.p>
        ) : null}
      </>
    );
  // After a transaction that may be out, coins and funds are no topic any more.
  const fundingNotice = outcomeUnknown ? undefined : decisionNotes;
  // A mint's tip is read in the cost line; without the line the mint waits.
  const tipHeld = tipHoldsApprove(intent, costLineModel);
  const approveDisabled =
    isApproveBlocked(fundingModel) ||
    !planIsRead ||
    tipHeld ||
    limit != null ||
    needsSpentToday ||
    policyRefused ||
    outcomeUnknown ||
    catUnitHoldsApprove(catUnit) ||
    consentRequestOpen;
  // The button names the action and its amount once the amount is known; an
  // accept whose coin cannot be accepted says so instead.
  const approveLabel =
    refusedAcceptLabel(intent, catUnit) ??
    approveLabelWithAmount(intent, costLineModel, proceedsModel) ??
    copy.approveButtonLabel;

  return (
    <Cat21ConfirmationDialog
      copy={{ ...copy, approveButtonLabel: approveLabel }}
      catImageSrc={catImageSrc}
      costLine={renderCostLine()}
      fundingNotice={fundingNotice}
      approveDisabled={approveDisabled}
      isSubmitting={isSubmitting}
      submitError={shownError()}
      submitErrorTitle={shownLimit == null ? errorTitle : shownLimit.address}
      // An intent over the agent bridge: the person did not click it themselves.
      requestedByAgent={transport === 'mcp-nmh'}
      onApprove={() => confirm(declared)}
      onReject={() => {
        if (urlRequest.status === 'ready') {
          void finalisePath3(urlRequest.requestId, {
            ok: false,
            value: { reason: 'transport-not-trusted-for-autonomous', detail: 'user-rejected' },
          });
        }
        void navigate(-1);
      }}
    />
  );
}

/**
 * The confirm route as the router mounts it: one fresh `Cat21ConfirmRoute` per
 * dialog. Without the key React keeps one instance across confirm
 * navigations (a transfer dialog, then a buy dialog in the same popup), and
 * its state (the picked funding coin, an open coin list, a posted bid, an
 * error) would carry into the next action. The dialog is the navigation key
 * plus path and query: an in-app navigation changes the key, while a hash
 * change made outside the app can leave the key as it was, so the path and the
 * request id in the query tell those dialogs apart.
 */
export function Cat21ConfirmDialogRoute() {
  const location = useLocation();
  return <Cat21ConfirmRoute key={`${location.key}|${location.pathname}${location.search}`} />;
}
