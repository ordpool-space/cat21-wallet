import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';
import { type AssetConsent, NBSP, consentGiven, formatSatAmount } from 'ordpool-sdk/core';

import { getBitcoinExplorerLink } from '@leather.io/features';
import { serverFor } from '@leather.io/models';
import { getCat21OrdApiClient } from '@leather.io/services';
import { Button } from '@leather.io/ui';
import { delay } from '@leather.io/utils';

import {
  agentNoLongerWaits,
  isAgentRequestOver,
  msToEndOfAgentRequest,
} from '@shared/cat21/agent-request-end';
import { BID_NOT_CONFIRMED } from '@shared/cat21/bid-refusals';
import { catThumbnailSrc, fetchCatById } from '@shared/cat21/cat21-ord-cats';
import { agentLockedDetail, agentWindowLockedSentence } from '@shared/cat21/damaged-spend-record';
import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { type OwnerChange, ownerChange } from '@shared/cat21/signed-for';
import {
  CHECKING_LIMITS,
  LIMITS_NOT_READ,
  LIMITS_UNREADABLE,
  withLimitsSentence,
} from '@shared/cat21/stored-agent-policy';
import { RouteUrls } from '@shared/route-urls';
import { readUnlock } from '@shared/storage/goes-with-wallet';
import { assertOwnWallet, hasLostWallet } from '@shared/storage/wallet-of-window';
import { closeWindow } from '@shared/utils';

import { useIsShown } from '@app/common/hooks/use-is-shown';
import { useKeptFailures } from '@app/common/hooks/use-kept-failures';
import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
import { useMadeFor } from '@app/common/made-for';
import { otherOwnerInRequestText, otherOwnerText } from '@app/common/nothing-signed';
import { EarlierTryNotice } from '@app/components/earlier-try-notice';
import { Content } from '@app/components/layout';
import { SignedBeforeNote } from '@app/components/signed-before-note';
import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';
import { Cat21CatUnitNotice } from '@app/features/cat21-confirmation/cat21-cat-unit-notice';
import {
  type CatUnitState,
  catCoinStaysOf,
  catUnitHoldsApprove,
  consentBoxShown,
  consentHoldsApprove,
  consentRequestOf,
  describeCatUnit,
  refusedAcceptLabel,
  shownCatUnit,
} from '@app/features/cat21-confirmation/cat21-cat-unit.model';
import { makeCat21ConfirmationCopy } from '@app/features/cat21-confirmation/cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from '@app/features/cat21-confirmation/cat21-confirmation-dialog';
import { Cat21CostLine } from '@app/features/cat21-confirmation/cat21-cost-line';
import {
  approveLabelWithAmount,
  describeCostLine,
  describeProceedsLine,
  fiatAtPrice,
  fiatRateOf,
} from '@app/features/cat21-confirmation/cat21-cost-line.model';
import {
  type ConsentRefusal,
  clickRefusalView,
  errorBesideNotice,
  humanizeCat21Error,
  outcomeHoldsApprove,
  refusalCode,
  refusalHoldsApprove,
  refusalOpensLimits,
  refusedAllowlistAddress,
  shownConsentRefusal,
  withoutAnotherClick,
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
  isApproveBlocked,
  isPreviewOpen,
  outpointOf,
  waitsForFunds,
  walletCoinLink,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { Cat21FundingPicker } from '@app/features/cat21-confirmation/cat21-funding-picker';
import { Cat21InfoLines } from '@app/features/cat21-confirmation/cat21-info-lines';
import {
  Cat21MintLanding,
  mintLandingConsents,
  mintLandingHoldsApprove,
  mintLandingOf,
} from '@app/features/cat21-confirmation/cat21-mint-landing';
import { Cat21ProceedsLine } from '@app/features/cat21-confirmation/cat21-proceeds-line';
import { Cat21UncheckedDayNotice } from '@app/features/cat21-confirmation/cat21-unchecked-day-notice';
import { shownAssetText } from '@app/features/cat21-confirmation/shown-asset-text';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';
import { useSignedBefore } from '@app/query/bitcoin/utxos/use-signed-before';
import { useCryptoCurrencyMarketDataMeanAverage } from '@app/query/common/market-data/market-data.hooks';
import { useCurrentAgentPolicyAccountKey } from '@app/store/agent-policy/agent-policy.hooks';
import { useAgentLimits } from '@app/store/agent-policy/use-agent-limits';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';
import { postCat21Result } from '@background/cat21/cat21-result-bus';
import { Cat21RpcService, resolveWalletFundingTopology } from '@background/cat21/cat21-rpc.service';
import type { Cat21Transport } from '@background/cat21/mode-resolver';
import {
  agentAnswerOf,
  cat21ActionForRoute,
  claimCat21Outgoing,
  clearCat21Request,
  endOverdueCat21Request,
  endUnsentCat21Request,
  fetchCat21Request,
  inTime,
  outcomeUnknownResult,
} from '@background/cat21/popup-bridge';
import type {
  Cat21Intent,
  Cat21RpcBidSuccess,
  Cat21RpcDenied,
  Cat21RpcResult,
} from '@background/cat21/types';

import { usePublishToOrderbook } from '../cat21-create-ask/use-publish-to-orderbook';
import { amountMissingReason, isAmountShown } from './amount-shown';
import { mayAutoConfirm } from './auto-confirm-gate';
import { Cat21OrderbookPublishStatus } from './cat21-orderbook-publish-status';
import { consentConfirmable } from './consent-confirmable';
import { consentOutlookOf, currentTransferConsentKey } from './consent-outlook';
import { type DeclaredCat21Intent, declaredCat21Intent } from './declared-cat21-intent';
import { extractCatIdHint } from './extract-cat-id-hint';
import { type ShownFee, assertAskAsShown, shownFeeOf } from './signed-as-shown';
import { tradeNamesFor } from './trade-names';
import { useCat21CatUnit } from './use-cat21-cat-unit';
import { useCat21FundingPreview } from './use-cat21-funding-preview';
import { requestStorage, useCat21RequestFromUrl } from './use-cat21-request-from-url';
import { type RequestGate, useCat21RpcDeps, useCat21SpentToday } from './use-cat21-rpc-deps';
import { useFreshFundingUtxos } from './use-fresh-funding-utxos';
import { useHeldForShortfall } from './use-held-for-shortfall';
import { withShownCoinNames } from './with-shown-coin-names';

/** Why Approve waits while the spending limits are not read. */
const LIMITS_MISSING = {
  checking: CHECKING_LIMITS,
  'not-read': LIMITS_NOT_READ,
};

/** How long the window waits until the service worker has the answer for the agent. */
const ANSWER_TIMEOUT_MS = 3_000;

/** Whether this page is in a window of its own, as the service worker opens it, and in no tab. */
async function isWindowOfRequest(): Promise<boolean> {
  try {
    return (await chrome.windows.getCurrent()).type === 'popup';
  } catch {
    // Not known, so the window is not closed.
    return false;
  }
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
 *
 * An action belongs to the account and the network it was made in: the ones the
 * form names beside the intent (`madeFor`), or those the window of a request
 * opened with. For any other the dialog previews nothing, holds Approve and says
 * why; what was picked or confirmed before counts for nothing afterwards.
 */

function Cat21ConfirmRoute() {
  const location = useLocation();
  const navigate = useNavigate();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [clickError, setError] = useState<string | null>(null);
  // What `clickError` is about (`refusalCode`).
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // The full address a refusal names, shown on hover over the error line.
  const [errorTitle, setErrorTitle] = useState<string | null>(null);
  // The refusal is one the limits page lifts.
  const [isLimitsLinkShown, setIsLimitsLinkShown] = useState(false);
  // A refusal by the person's own limits (caps, allowlist; HARD RULE #12 binds
  // both modes, no override): Approve stays disabled until the dialog opens
  // again, after the limit is changed, or until another coin or new funds change
  // what the action spends.
  const [policyRefused, setPolicyRefused] = useState(false);
  // The transaction may have gone out: Approve stays held in this dialog and the
  // sentence that says so stays, whatever is picked, ticked or read again
  // (outcomeHoldsApprove).
  const [isOutcomeOfClickUnknown, setOutcomeUnknown] = useState(false);
  // Set on a successful `cat21_place_bid` (Path 2). The service already POSTed
  // the bid to the orderbook; this renders the "bid posted" acknowledgement
  // instead of silently navigating away.
  const [bidPosted, setBidPosted] = useState<Cat21RpcBidSuccess | null>(null);
  // Guard against `useEffect` firing the auto-confirm twice in
  // React strict mode (dev) and against re-mounts during the async
  // service call. A ref is stable across renders and survives the
  // strict-mode double-invoke.
  const autoConfirmedRef = useRef(false);
  // An agent gets one answer from this window, whatever it does after it.
  const isAnswerSentRef = useRef(false);
  const isShown = useIsShown();
  // The agent has its one answer, so this window sends nothing for it any more.
  const [isAgentAnswered, setIsAgentAnswered] = useState(false);
  // The agent no longer waits, and surely nothing left for its request.
  const [isRequestOver, setIsRequestOver] = useState(false);

  const state = location.state as { intent?: Cat21Intent; madeFor?: unknown } | null;
  const stateIntent = state?.intent;
  const urlRequest = useCat21RequestFromUrl();
  const owner = useMadeFor();
  const [openedFor] = useState(owner);
  const otherOwner: OwnerChange | null = ownerChange(
    urlRequest.status === 'ready' ? openedFor : state?.madeFor,
    owner
  );
  // The page was loaded again after its request may have sent something.
  const isMaybeOut = urlRequest.status === 'ready' && urlRequest.isMaybeOut;
  const outcomeUnknown = isOutcomeOfClickUnknown || isMaybeOut;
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
    void readUnlock().then(({ encryptionKey }) => {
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
  // What is worked out with the coins, keys and limits of the account that is set.
  const ownDeclared = otherOwner ? null : declared;
  const ownIntent = ownDeclared?.intent;

  // catId for the deps' cat21-ord pre-fetch (used by `resolveCatUtxo`).
  // Transfer/createAsk carry it as `catId`; acceptBid as `expectedCatId`;
  // mint has none. The hook treats `undefined` as "no cat to look up".
  const catIdHint = extractCatIdHint(intent);
  // What this window shows, for the comparison right before a signature.
  const shownRef = useRef(declared);
  useEffect(() => {
    shownRef.current = declared;
  }, [declared]);
  // What this window says about the fee, set when it is confirmed, with the coin
  // the fee was worked out for. Nothing is signed on the value it starts with.
  const shownFeeRef = useRef<ShownFee>({ kind: 'person', sats: null });
  const requestId = urlRequest.status === 'idle' ? null : urlRequest.requestId;
  const bookingRef = useRef({ requestId, isTicked: false });
  // Whether this window sent what the request asks for, or why it must not. A
  // request that is not in the service worker's storage has one window only.
  const outgoingRef = useRef<Awaited<ReturnType<typeof claimCat21Outgoing>> | null>(null);
  const requestGateRef = useRef<RequestGate>({
    assertOpen: assertRequestOpen,
    claim: claimOutgoing,
  });
  requestGateRef.current = { assertOpen: assertRequestOpen, claim: claimOutgoing };
  async function claimOutgoing(txid: string | null) {
    if (urlRequest.status !== 'ready') return;
    try {
      outgoingRef.current = await claimCat21Outgoing(requestStorage(), urlRequest.requestId, txid);
    } catch (cause) {
      throw new SendRefusedError('storage-failed', { cause });
    }
    if (outgoingRef.current !== 'claimed') throw new Error('the request sends nothing any more');
  }
  // The earlier mints this window named when the person confirmed that they know them.
  const knownTriesRef = useRef<string[]>([]);
  const deps = useCat21RpcDeps(
    catIdHint,
    shownRef,
    shownFeeRef,
    bookingRef,
    requestGateRef,
    knownTriesRef
  );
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
  const fundingUtxos = useFreshFundingUtxos();
  // Today's booked spend, which the caps check reads; the autoconfirm waits for it.
  const spentToday = useCat21SpentToday();
  const damagedRecord = typeof spentToday.data === 'object' ? spentToday.data : null;
  // The tick for a damaged ledger counts for one signature of the account it was set for.
  const accountKey = useCurrentAgentPolicyAccountKey();
  const [tickedAccount, setTickedAccount] = useState<string | null>(null);
  const isDayTicked = tickedAccount === accountKey;
  // The account's limits, which the caps check reads; Approve and the autoconfirm
  // wait for them.
  const { shown: shownLimits, readAgain: readLimitsAgain } = useAgentLimits(accountKey);
  // What an inbound bid pays and the seller input it pays back, as
  // acceptBid validates it (null for every other action, or an offer it
  // would refuse).
  const acceptBidProceeds = useMemo(
    () =>
      ownIntent != null && 'expectedPriceSats' in ownIntent
        ? new Cat21RpcService(deps).acceptBidProceeds(ownIntent)
        : null,
    [ownIntent, deps]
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

  const { chain } = useCurrentNetworkState();

  // Path-3 cat-resolution gate. transfer / acceptBid resolve a cat UTXO
  // synchronously in the deps' `resolveCatUtxo`, backed by the dialog's own
  // `/cat/<id>` fetch keyed on `catIdHint`. On a cold NMH boot that fetch may
  // not have landed when the funding gate opens, so a funding-gated autoconfirm
  // would fire early and the service would reject with `cat-data-not-loaded`.
  // WAIT for it too (same query key as the deps hook; this dedupes, no extra
  // fetch). Intents with no cat (mint) pass `catIdHint === undefined`, are not
  // enabled, and skip the gate. The list of cats leaves its answer under the same
  // key, and a cat can have moved since, so only a read of this dialog counts.
  const catQuery = useQuery({
    queryKey: ['cat21-ord-cat', chain.bitcoin.bitcoinNetwork, catIdHint],
    queryFn: () =>
      catIdHint
        ? fetchCatById(getCat21OrdApiClient(), catIdHint, { skipCache: true })
        : Promise.reject(new Error('no cat to read')),
    enabled: catIdHint != null,
  });
  // A person's window reads a cat that could not be read again, so its preview
  // and its fee come without a new dialog; until then the failure stays shown.
  // An agent is answered at once.
  const failureOf = useKeptFailures();
  const catReadFailed = catIdHint != null && failureOf('cat', catQuery) !== null;
  const catQueryLoading = catIdHint != null && !catQuery.isFetchedAfterMount && !catReadFailed;
  useReadAgainWhileHeld(catReadFailed && intent?.mode !== 'autonomous', () =>
    catQuery.refetch({ cancelRefetch: false })
  );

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
  const fundingState = useCat21FundingPreview(
    ownIntent,
    deps,
    fundingQueryLoading,
    catQueryLoading,
    pickedCoin,
    fundingUtxos.setKey,
    fundingUtxos.readFailed
  );
  // Notice + CTA gate from one model so they cannot disagree. mint, transfer and
  // buy have a preview; create-ask and accept-bid spend no funding coin and
  // are `not-applicable` (no notice, CTA ungated).
  const heldForShortfall = useHeldForShortfall(ownIntent, deps, fundingUtxos, fundingState);
  const noticeModel = describeFundingNotice(fundingState, heldForShortfall);
  // Once the agent has its answer nothing here can be picked or approved any more.
  const fundingModel =
    isAgentAnswered && 'reason' in noticeModel
      ? { ...noticeModel, reason: withoutAnotherClick(noticeModel.reason) }
      : noticeModel;
  // Once the funds are there, a refusal from before them goes with the wait: the
  // next click is checked anew, against the limits too. An answer that the
  // transaction may have gone out stays, and holds Approve.
  const [waitedForFunds, setWaitedForFunds] = useState(false);
  const isWaitingForFunds = waitsForFunds(waitedForFunds, fundingModel);
  if (isWaitingForFunds !== waitedForFunds) {
    setWaitedForFunds(isWaitingForFunds);
    if (!isWaitingForFunds && !outcomeUnknown) {
      setPolicyRefused(false);
      setError(null);
      setErrorTitle(null);
    }
  }
  // What sits on the cat UTXO a transfer, ask, buy or accept moves, under
  // the rule its execute applies (a bid against the names it carries): every
  // item is named, and a coin the SDK refuses holds Approve with the SDK's
  // sentence before the click.
  const tradeNames = useMemo(
    () => tradeNamesFor(ownDeclared, transport, new Cat21RpcService(deps)),
    [ownDeclared, transport, deps]
  );
  // The person may confirm what leaves with the coin of a manual transfer or
  // the seller's manual accept, whichever transport delivered it: the click
  // in this dialog is the only source of the confirmation. An autonomous
  // request never shows a box.
  const confirmable = consentConfirmable(ownDeclared);
  // The request to confirm: a transfer's from its preview (the simulated
  // transaction), an accept's from the bid's own outputs.
  const asksForAccept = confirmable && declared?.kind === 'accept_bid';
  const acceptConsentQuery = useQuery({
    queryKey: ['cat21-accept-consent-request', declared, deps.catUtxoContent],
    enabled: asksForAccept,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () =>
      declared?.kind === 'accept_bid'
        ? new Cat21RpcService(deps).acceptBidConsent(declared.intent)
        : Promise.resolve(null),
  });
  // What the dialog knows about that request: a transfer's counts only once
  // its preview ran for the current recipient, cat coin and fee rate, so a
  // preview still loading, failed, stale or late holds a coin that needs a
  // confirmation, and a finished "nothing leaves" releases it.
  function outlookOf(coin: CatUnitState) {
    return consentOutlookOf(
      confirmable ? (declared?.kind ?? null) : null,
      fundingState,
      acceptConsentQuery.data ?? null,
      currentTransferConsentKey(declared, coin)
    );
  }
  const catUnit = useCat21CatUnit(ownDeclared, deps, catQueryLoading, tradeNames, confirmable, {
    outlookOf,
    // A transfer's request comes with its preview, which reads again by itself.
    readAgain: () =>
      asksForAccept ? acceptConsentQuery.refetch({ cancelRefetch: false }) : Promise.resolve(),
  });
  // The wallet's coins this action spends, for what was signed with them before. The
  // cat's coin of a bid is the seller's, and an ask spends none.
  const spentCoin = fundingPreviewCoin(fundingState);
  const signedBefore = useSignedBefore([
    ...((declared?.kind === 'transfer' || declared?.kind === 'accept_bid') && 'outpoint' in catUnit
      ? [catUnit.outpoint]
      : []),
    ...(spentCoin ? [outpointOf(spentCoin)] : []),
  ]);
  // Only a mint can go through twice: a cat and its coin move once. An agent's request
  // without a click has no window to say it in.
  const earlierMint = useEarlierTries({
    recipients:
      declared?.kind === 'mint' && declared.intent.mode !== 'autonomous'
        ? [declared.intent.recipient]
        : [],
    next: 'mint',
    isPaused: isSubmitting,
  });
  const consentOutlook = outlookOf(catUnit);
  const assetConsentRequest = consentRequestOf(consentOutlook);
  // The person's confirmations, by token: empty when the dialog opens, never
  // read from storage. A request with another token shows unticked.
  const [assetConsents, setAssetConsents] = useState<AssetConsent[]>([]);
  const confirmedConsents =
    assetConsentRequest && consentGiven(assetConsentRequest, assetConsents)
      ? [{ token: assetConsentRequest.token }]
      : [];
  // What a mint's new cat lands on: information for what stays the wallet's
  // own, a box per request for what leaves it; the same confirmations state.
  const mintLanding = mintLandingOf(fundingState);
  // While one of its requests is open, the landing's sentence above the boxes
  // is the only refusal the dialog shows. That the transaction may have gone out
  // is none, and is shown beside it.
  const landingRequestOpen = mintLandingHoldsApprove(mintLanding, assetConsents);
  // Rune etching links for the coin cards, resolved for every rune on a listed coin.
  const pickerRuneTxids = useRuneEtchingTxids(
    fundingPickerRuneNames(fundingState),
    serverFor('ord', chain.bitcoin.bitcoinNetwork)
  );
  // A card's "Check again" scans the coins once more. The preview is reset, not
  // only refetched, so the dialog shows "Checking…" and holds Approve until the
  // fresh answer is in. What was ticked before counts for nothing, also when the
  // same request comes back.
  const queryClient = useQueryClient();
  function rescanFundingCoins() {
    changeAssetConsents([]);
    void queryClient.resetQueries({ queryKey: ['cat21-funding-preview'] });
    if (catReadFailed) void catQuery.refetch({ cancelRefetch: false });
  }
  // A click refused for its confirmation: the SDK's sentence stands above what
  // goes along, and the requests are read again, so the boxes are the
  // requests as they are now, unticked, with Approve held until they are. The
  // sentence goes with the next tick, pick, scan or click, and shows only
  // while a box for a request it is about is open (`shownConsentRefusal`).
  const [consentRefusal, setConsentRefusal] = useState<ConsentRefusal | null>(null);
  // The picks and confirmations are for the coins of one account.
  const [pickedFor, setPickedFor] = useState(owner);
  if (pickedFor !== owner) {
    setPickedFor(owner);
    setPickedCoin(null);
    setPickerOpen(false);
    setAssetConsents([]);
    setConsentRefusal(null);
    setTickedAccount(null);
  }
  function changeAssetConsents(next: AssetConsent[]) {
    setConsentRefusal(null);
    setAssetConsents(next);
  }
  function readConsentRequestsAgain() {
    setAssetConsents([]);
    for (const queryKey of [
      ['cat21-funding-preview'],
      ['cat21-accept-consent-request'],
      ['cat21-cat-unit'],
    ]) {
      void queryClient.resetQueries({ queryKey });
    }
  }

  async function runService(action: DeclaredCat21Intent): Promise<Cat21RpcResult> {
    const service = new Cat21RpcService(deps);
    // mint, transfer and buy pin the coin the preview showed (the asset coin
    // the notice named, the SDK's choice or the human's pick), so execution
    // spends exactly that coin, the one the cost line describes. On a dropped
    // pin (gone from the set, or carrying more than shown) the service denies
    // `funding-selection-changed` and nothing is signed; the dialog then reads
    // the coins again and shows what is on them now. Every other preview state
    // (blocked, insufficient, autonomous) pins nothing, so the service runs
    // under the `'refuse'` policy, which refuses any asset coin.
    const previewCoin = fundingPreviewCoin(fundingState);
    shownFeeRef.current = shownFeeOf(action, fundingState);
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
  // Resolves once the service worker has it, or after a while: a slow or absent
  // receiver never settles the message.
  async function answerAgent(requestId: string, result: Cat21RpcResult): Promise<void> {
    if (isAnswerSentRef.current) return;
    isAnswerSentRef.current = true;
    if (transport === 'mcp-nmh') setIsAgentAnswered(true);
    const answer = agentAnswerOf(result);
    const heard = postCat21Result(msg => chrome.runtime.sendMessage(msg), requestId, answer);
    // Cleared only once it is heard: a note of what left is what the service worker answers
    // with when this window closes and its message did not arrive.
    const over = heard
      .then(() => void clearCat21Request(requestStorage(), requestId).catch(() => undefined))
      .catch(() => undefined);
    await Promise.race([over, delay(ANSWER_TIMEOUT_MS)]);
  }

  // Answers with what this window did, and resolves once the agent has it. Before
  // that the storage holds that the request takes no approval any more: by the claim of this
  // window, or by the end of a request nothing left for. Where another window may have sent,
  // that one answers. Where nothing tells whether something left, the agent hears so.
  async function finalisePath3(requestId: string, result: Cat21RpcResult): Promise<void> {
    if (outgoingRef.current !== 'claimed') {
      const end = await endUnsent(requestId);
      if (end === null) {
        await answerAgent(requestId, outcomeUnknownResult(null, declaredAction));
        return;
      }
      if (end.state === 'out' || wasAnswered(end)) return;
    }
    await answerAgent(requestId, result);
  }

  // Ends the request, or gives null when nothing tells whether something left for it: the
  // storage or the wallet does not answer, or the request went with its wallet.
  async function endUnsent(requestId: string) {
    const end = await endUnsentCat21Request(requestStorage(), requestId).catch(() => null);
    if (end?.state !== 'gone') return end;
    // The window knows that it lost its wallet only once it looked.
    const hasLooked = await inTime(assertOwnWallet().catch(() => undefined)).then(
      () => true,
      () => false
    );
    return hasLooked && !hasLostWallet() ? end : null;
  }

  // Whoever ended the request answers it.
  function wasAnswered({ state }: Awaited<ReturnType<typeof endUnsentCat21Request>>) {
    return state === 'unsent' || state === 'gone';
  }

  // The person's "Cancel". A request that may have sent something, from this
  // window before it was loaded again or from another one, is not refused by it.
  async function cancelPath3(requestId: string, value: Cat21RpcDenied): Promise<void> {
    const refusal: Cat21RpcResult = { ok: false, value };
    const end = await endUnsent(requestId);
    if (end === null) {
      await answerAgent(requestId, outcomeUnknownResult(null, declaredAction));
      return;
    }
    if (wasAnswered(end)) return;
    await answerAgent(
      requestId,
      end.state === 'out' ? outcomeUnknownResult(end.txid, declaredAction) : refusal
    );
  }

  // The window the service worker opened for the request closes, as the ones of the sites do.
  // A tab in which the person opened the wallet never does: it goes back.
  async function leave(): Promise<void> {
    if (urlRequest.status === 'ready' && (await isWindowOfRequest())) {
      closeWindow();
      return;
    }
    if (isShown()) void navigate(-1);
  }

  // Leaves once `answered` is over: the page can end with it, and with the page whatever it
  // has not sent yet.
  async function leaveAfter(answered: Promise<void>): Promise<void> {
    await answered;
    if (isShown()) await leave();
  }

  // Why the request takes no approval any more, or null while it takes one.
  async function readRequestEnd(): Promise<'already-out' | 'ended' | null> {
    if (urlRequest.status !== 'ready') return null;
    const stashed = await fetchCat21Request(requestStorage(), urlRequest.requestId);
    if (!stashed) {
      // Without its wallet the service says why nothing is signed.
      const isOwn = await inTime(
        assertOwnWallet().then(
          () => true,
          () => false
        )
      );
      return isOwn ? 'ended' : null;
    }
    return stashed.outgoingTxid === undefined ? null : 'already-out';
  }

  // What this window says when another one sent for the request, or answered it. An
  // ask sends no transaction, so nothing is said about one.
  function maybeOutSentence(): string | null {
    if (declaredAction === 'create_ask') return null;
    return declaredAction === 'place_bid'
      ? withoutAnotherClick(BID_NOT_CONFIRMED)
      : outcomeUnknownText.line;
  }

  // Asked right before a booking, since the checks after the click take their time.
  async function assertRequestOpen() {
    let end;
    try {
      end = await readRequestEnd();
    } catch (cause) {
      throw new SendRefusedError('storage-failed', { cause });
    }
    if (end === null) return;
    outgoingRef.current = end;
    throw new Error('the request takes no approval any more');
  }

  // Says that the agent no longer waits, only where the storage holds that nothing left.
  const showIfOver = useCallback(async () => {
    if (urlRequest.status !== 'ready' || !isAgentRequestOver(urlRequest.stashedAt)) return false;
    const { requestId } = urlRequest;
    // No answer says neither.
    const isOver = await endOverdueCat21Request(requestStorage(), requestId).catch(() => false);
    if (isOver) {
      setIsRequestOver(true);
      setIsAgentAnswered(true);
    }
    return isOver;
  }, [urlRequest]);

  // The time of the request ends while the window is open.
  const awaited =
    urlRequest.status === 'ready' && transport === 'mcp-nmh' && !isAgentAnswered
      ? urlRequest
      : null;
  const awaitedId = awaited?.requestId ?? null;
  const arrivedAt = awaited?.stashedAt ?? null;
  useEffect(() => {
    if (awaitedId === null || arrivedAt === null) return;
    const timer = setTimeout(() => {
      void showIfOver();
    }, msToEndOfAgentRequest(arrivedAt));
    return () => clearTimeout(timer);
  }, [awaitedId, arrivedAt, showIfOver]);

  async function showRequestEnd(end: 'already-out' | 'ended') {
    if (end === 'ended' && (await showIfOver())) return;
    setError(maybeOutSentence());
    setOutcomeUnknown(true);
    if (end === 'ended' && transport === 'mcp-nmh') setIsAgentAnswered(true);
  }

  function requestUnreadable(): Cat21RpcResult {
    const { message } = new SendRefusedError('storage-failed');
    return { ok: false, value: { reason: 'broadcast-failed', detail: message } };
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
    if (otherOwner) return;
    bookingRef.current = { requestId, isTicked: isDayTicked };
    setTickedAccount(null);
    knownTriesRef.current = earlierMint.spendTick();
    setIsSubmitting(true);
    setError(null);
    setErrorTitle(null);
    setConsentRefusal(null);
    void (async () => {
      // The stored request decides, not what this window knows of it: before the checks
      // here, before the booking in `assertRequestOpen`, before anything leaves in
      // `claimOutgoing`. One that cannot be read signs nothing.
      const end = await readRequestEnd().catch(() => 'unreadable' as const);
      if (end === 'already-out' || end === 'ended') {
        await showRequestEnd(end);
        setIsSubmitting(false);
        return;
      }
      const result = end === 'unreadable' ? requestUnreadable() : await runService(action);
      if (outgoingRef.current === 'already-out' || outgoingRef.current === 'ended') {
        await showRequestEnd(outgoingRef.current);
        setIsSubmitting(false);
        return;
      }
      setIsSubmitting(false);
      // Deliver the result to the agent's result bus (Path 3). What the person
      // sees below does not wait for it, only the way back does.
      const answered =
        urlRequest.status === 'ready'
          ? finalisePath3(urlRequest.requestId, result)
          : Promise.resolve();
      if (result.ok) {
        if (transport === 'popup' && result.value.kind === 'ask' && action.kind === 'create_ask') {
          const { ask } = result.value;
          try {
            assertAskAsShown(ask, shownRef.current);
          } catch (cause) {
            const denial = { reason: 'broadcast-failed', detail: String(cause) };
            setError(humanizeCat21Error(denial.reason, denial.detail));
            setErrorCode(refusalCode(denial));
            return;
          }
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
        await leaveAfter(answered);
        return;
      }
      const { reason, detail } = result.value;
      // Found only by the booking: the window reads it too, for its notice.
      if (/record-damaged|agent-locked/u.test(detail ?? '')) void spentToday.refetch();
      // The user reads an actionable, second-person sentence, never the raw
      // `reason: detail` code (§7.4 / §7.6). "Add funds..." reads as a step,
      // not a crash, so the Approve button stays live for a retry. A funding
      // block's copy follows its structured cause, not the SDK's wording; a
      // refusal that asks for a confirmation shows the SDK's own sentence.
      const refusal = clickRefusalView(result.value);
      setError(refusal.error);
      setErrorCode(refusalCode(result.value));
      setConsentRefusal(refusal.consentRefusal);
      if (refusal.consentRefusal) readConsentRequestsAgain();
      if (result.value.anotherCoinNeeded) readConsentRequestsAgain();
      // A paying coin that changed is shown and confirmed as it is now: with what
      // stood here before, every further click would be refused as well.
      if (reason === 'funding-selection-changed') readConsentRequestsAgain();
      setErrorTitle(refusedAllowlistAddress(detail));
      setPolicyRefused(refusalHoldsApprove(reason, detail));
      setIsLimitsLinkShown(refusalOpensLimits(detail));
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
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: {
          reason: 'intent-shape-invalid',
          detail: `declared-action-mismatch: the payload is not a ${declaredAction ?? 'known'} intent`,
        },
      });
      return;
    }
    // Only an NMH request that explicitly declares `mode: 'autonomous'` may
    // auto-sign without a human click; every other request falls through to the
    // human-confirm dialog below (see `mayAutoConfirm`).
    if (!mayAutoConfirm(urlRequest)) return;
    if (urlRequest.isMaybeOut) return;
    if (autoConfirmedRef.current) return;
    if (otherOwner) {
      autoConfirmedRef.current = true;
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: {
          reason: 'intent-invariant-violated',
          detail: `${otherOwner}: ${otherOwnerInRequestText}`,
        },
      });
      return;
    }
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
    // A damaged ledger is one too: nothing an agent spends can be checked against the day.
    if (typeof spentToday.data === 'object') {
      autoConfirmedRef.current = true;
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: { reason: 'policy-denied', detail: agentLockedDetail(spentToday.data.opensAt) },
      });
      return;
    }
    // So do the limits themselves. A failed read is a terminal answer too.
    if (shownLimits.state === 'checking') return;
    if (shownLimits.state === 'not-read') {
      autoConfirmedRef.current = true;
      void finalisePath3(urlRequest.requestId, {
        ok: false,
        value: { reason: 'agent-disabled', detail: withLimitsSentence(LIMITS_UNREADABLE) },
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
    otherOwner,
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
    shownLimits.state,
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

  if (urlRequest.status === 'over') {
    return <div data-testid="cat21-confirm-over">{agentNoLongerWaits(declaredAction)}</div>;
  }

  if (urlRequest.status === 'error') {
    return (
      <div data-testid="cat21-confirm-storage-error">
        {urlRequest.message === null
          ? 'Could not read request from storage'
          : `Could not read request from storage: ${urlRequest.message}`}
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
    return <Cat21OrderbookPublishStatus state={orderbook.state} onClose={() => void leave()} />;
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
            onClick={() => void leave()}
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

  // Said with the missing funds: a limit refuses the action after they arrive too.
  const limitRefusal =
    ownDeclared && fundingModel.kind === 'insufficient' && shownLimits.state === 'read'
      ? new Cat21RpcService(deps).limitRefusal(ownDeclared, transport)
      : null;
  // What an accept of this bid is refused for, before any click.
  const bidRefusal =
    ownDeclared?.kind === 'accept_bid'
      ? new Cat21RpcService(deps).acceptBidRefusal(ownDeclared.intent)
      : null;
  const errorOfClick = clickError ?? (isMaybeOut ? maybeOutSentence() : null);
  const error =
    isAgentAnswered && errorOfClick !== null ? withoutAnotherClick(errorOfClick) : errorOfClick;
  // Why nothing goes on for another account or network. A try that was signed, or may
  // have gone out, keeps its own sentence.
  const isTried =
    isSubmitting ||
    outcomeUnknown ||
    (error !== null && errorCode?.startsWith('broadcast-failed') === true);
  const ownerSentence = urlRequest.status === 'ready' ? otherOwnerInRequestText : otherOwnerText;
  const otherOwnerReason = otherOwner !== null && !isTried ? ownerSentence : null;
  // The notice stays beside a click's error, which is dropped when the "can't
  // fund" box says the same.
  const shownError = errorBesideNotice(
    otherOwnerReason === null ? error : null,
    errorCode,
    fundingModel,
    limitRefusal ? refusalCode(limitRefusal) : null
  );
  // A limit the person lifts on the limits page is named, by the error or the box.
  const opensLimits =
    (shownError !== null && isLimitsLinkShown) ||
    refusalOpensLimits(limitRefusal?.detail) ||
    refusalOpensLimits(bidRefusal?.detail);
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
    fiat: fiatRateOf(btcMarketData?.price ?? null),
  };
  const pickerModel = describeFundingPicker(fundingState, fundingViewContext);
  // What the person pays and the size, from the same preview, in sats and in
  // the wallet's BTC price (no price: sats only).
  const costLineModel = describeCostLine(intent, fundingState);
  // An ask or an accept pays the person; their line says what they
  // receive. An ask's seller input is the cat's coin, the value
  // `resolveCatUtxo` builds the ask on (the same /cat/<id> read). After a failed
  // read it is not known, whatever an earlier answer said.
  const proceedsModel = describeProceedsLine(
    intent,
    catReadFailed ? null : (catQuery.data?.value ?? null),
    acceptBidProceeds
  );
  function renderCostLine() {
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
    if (fundingState.status === 'error') return;
    // Only a row the picker offers as pickable is taken, not just any outpoint.
    const row = pickerModel?.rows.find(r => r.card.outpoint === outpoint);
    if (row == null || !row.pickable) return;
    const coin = fundingState.picker.candidates.find(c => outpointOf(c) === outpoint);
    if (coin) {
      setPickedCoin(coin);
      // Another coin can change the fee and so the spend a limit refused.
      setPolicyRefused(false);
      setConsentRefusal(null);
      if (outcomeUnknown) return;
      setError(null);
      setErrorTitle(null);
    }
  }
  const catUnitView = describeCatUnit(
    shownCatUnit(catUnit, consentOutlook, bidRefusal !== null),
    fundingViewContext.linkFor,
    assetConsentRequest
  );
  // What on the cat's coin stays the wallet's own; told beside a coin that can move.
  const catCoinStays =
    catUnitView?.kind === 'moves' || catUnitView?.kind === 'confirm'
      ? catCoinStaysOf(consentOutlook)
      : [];
  // A person can read content again that could not be checked, instead of
  // confirming it. The tick goes with the reread.
  const catUnitUnchecked =
    catUnit.status === 'needs-consent' && catUnit.reason === 'content-unknown';
  function readCatCoinAgain() {
    setConsentRefusal(null);
    readConsentRequestsAgain();
  }
  const fundingBox =
    fundingModel.kind === 'none' && pickerModel == null && mintLanding == null ? undefined : (
      <>
        {fundingModel.kind === 'none' ? null : (
          <Cat21FundingNotice
            model={fundingModel}
            limitReason={
              limitRefusal ? humanizeCat21Error(limitRefusal.reason, limitRefusal.detail) : null
            }
            limitTitle={limitRefusal ? refusedAllowlistAddress(limitRefusal.detail) : null}
            onTryAgain={isPreviewOpen(fundingState) ? rescanFundingCoins : null}
            context={fundingViewContext}
            onChooseCoin={() => setPickerOpen(true)}
          />
        )}
        {mintLanding ? (
          <Cat21MintLanding
            landing={mintLanding}
            linkFor={fundingViewContext.linkFor}
            consents={assetConsents}
            onChange={changeAssetConsents}
          />
        ) : null}
        {coinListOpener(pickerModel, costLineModel != null, fundingModel) === 'own' &&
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
                linkFor={fundingViewContext.linkFor}
                consents={assetConsents}
                onChange={changeAssetConsents}
              />
            ) : undefined
          }
          onTryAgain={catUnitUnchecked && !isSubmitting ? readCatCoinAgain : null}
        />
        <Cat21InfoLines
          lines={catCoinStays}
          linkFor={fundingViewContext.linkFor}
          testId="cat21-cat-unit-stays"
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
  const refusalOfClick = shownConsentRefusal(
    consentRefusal,
    [...(catCoinBox ? [catCoinBox] : []), ...landingBoxes],
    assetConsents
  );
  const refusalSentence =
    isAgentAnswered && refusalOfClick !== null
      ? withoutAnotherClick(refusalOfClick)
      : refusalOfClick;
  const fundingNotice =
    refusalSentence == null && !signedBefore.isSigned && earlierMint.found === 'none' ? (
      fundingArea
    ) : (
      <>
        {refusalSentence == null ? null : (
          <styled.p textStyle="body.02" overflowWrap="anywhere" data-testid="cat21-consent-refusal">
            {shownAssetText(refusalSentence)}
          </styled.p>
        )}
        {fundingArea}
        <SignedBeforeNote isSigned={signedBefore.isSigned} />
        <EarlierTryNotice earlier={earlierMint} next="mint" />
      </>
    );
  // Every action waits for its amount. The window says why, unless a notice or
  // an open request above the buttons says already why Approve is off.
  const amountShown = isAmountShown(declared, {
    costLine: costLineModel,
    proceeds: proceedsModel,
  });
  const isReasonSaid =
    isApproveBlocked(fundingModel) || catUnitHoldsApprove(catUnit) || consentRequestOpen;
  // An open request does not say what the bid itself is refused for, and no tick lifts it.
  const isBidRefusalUnsaid = bidRefusal !== null && !catUnitHoldsApprove(catUnit);
  const amountMissing =
    otherOwner || amountShown || (isReasonSaid && !isBidRefusalUnsaid)
      ? null
      : amountMissingReason(declared, {
          catReadFailed,
          bidRefusal: bidRefusal && humanizeCat21Error(bidRefusal.reason, bidRefusal.detail),
        });
  // It also waits for the limits, and says so unless it says the amount already.
  const limitsMissing =
    shownLimits.state === 'read' || amountMissing !== null
      ? null
      : LIMITS_MISSING[shownLimits.state];
  function readMissingAgain() {
    if (amountMissing !== null) return catReadFailed ? rescanFundingCoins : null;
    return limitsMissing !== null && shownLimits.state === 'not-read' ? readLimitsAgain : null;
  }
  // A damaged ledger: an agent's request waits for the day it ends, a person with limits
  // goes on with a tick. An ask spends nothing and is not held.
  const isDayUnknown = damagedRecord !== null && declared.kind !== 'create_ask';
  const agentLock = isDayUnknown && transport === 'mcp-nmh' ? damagedRecord : null;
  const isTickNeeded =
    isDayUnknown &&
    agentLock === null &&
    shownLimits.state === 'read' &&
    typeof shownLimits.limits === 'object';
  const approveDisabled =
    shownLimits.state !== 'read' ||
    isApproveBlocked(fundingModel) ||
    !amountShown ||
    policyRefused ||
    outcomeUnknown ||
    catUnitHoldsApprove(catUnit) ||
    signedBefore.isReading ||
    earlierMint.holdsSend ||
    consentRequestOpen ||
    otherOwner !== null ||
    agentLock !== null ||
    (isTickNeeded && !isDayTicked);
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
      uncheckedNotice={
        isTickNeeded ? (
          <Cat21UncheckedDayNotice
            isTicked={isDayTicked}
            onChange={isTicked => setTickedAccount(isTicked ? accountKey : null)}
          />
        ) : null
      }
      approveHeldReason={
        otherOwnerReason ??
        (agentLock
          ? agentWindowLockedSentence(agentLock.opensAt)
          : (amountMissing ?? limitsMissing))
      }
      onTryAgain={readMissingAgain()}
      isSubmitting={isSubmitting}
      submitError={(landingRequestOpen || agentLock) && !outcomeUnknown ? null : shownError}
      submitErrorTitle={errorTitle}
      onOpenLimits={opensLimits ? () => void navigate(RouteUrls.Cat21AgentPolicy) : null}
      // An intent over the agent bridge: the person did not click it themselves.
      requestedByAgent={transport === 'mcp-nmh'}
      shown={textOfShown([
        declared,
        costLineModel,
        proceedsModel,
        catUnitView,
        catCoinStays,
        fundingModel,
        mintLanding,
        assetConsents,
        refusalSentence,
        signedBefore.isSigned,
        earlierMint.found,
      ])}
      isAgentAnswered={isAgentAnswered}
      agentGoneText={isRequestOver ? agentNoLongerWaits(declaredAction) : null}
      onApprove={() => confirm(declared)}
      onReject={() => {
        if (urlRequest.status !== 'ready') {
          void leave();
          return;
        }
        setIsSubmitting(true);
        const answered = cancelPath3(
          urlRequest.requestId,
          agentLock
            ? { reason: 'policy-denied', detail: agentLockedDetail(agentLock.opensAt) }
            : { reason: 'transport-not-trusted-for-autonomous', detail: 'user-rejected' }
        );
        void leaveAfter(answered).finally(() => setIsSubmitting(false));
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
