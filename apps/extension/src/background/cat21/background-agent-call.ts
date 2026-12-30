/**
 * One autonomous agent call, run in the service worker with no window (B-31,
 * plan "The background runs the agent, without a popup"). The relay hands
 * every NMH request that declares `mode: 'autonomous'` here; a manual request
 * keeps its confirm dialog in the popup.
 *
 * Per call, in this order:
 *   1. the payload has the declared action's shape (`declaredCat21Intent`),
 *      else `intent-shape-invalid`, as the popup answers;
 *   2. the wallet is unlocked (only the existence of the session key is
 *      checked), else `agent-disabled: wallet-locked`;
 *   3. the stored wallet state names the active account, its network and a
 *      policy with agent mode on (`decodeAgentPolicy`), else
 *      `agent-disabled`. Nothing is decrypted before this point;
 *   4. the account's public values, pinned to that account and network
 *      (`readAccount`, one decryption that hands out public values only), and
 *      the day's spend from the ledger;
 *   5. the cat the intent names, from cat21-ord (transfer, ask, accept,
 *      buy);
 *   6. `Cat21RpcService` on the `mcp-nmh` transport: the SDK gate, the mode
 *      resolver with the caps, the build, then the background signer, which
 *      books the spend in the ledger before it signs, and the broadcast.
 *
 * A call whose time is up (`AGENT_REQUEST_MS` after it arrived) begins nothing, and what it
 * signed by then does not leave.
 *
 * Everything the call reads lives in this call only: no account, key or
 * snapshot is kept between calls.
 */
import {
  type AgentPolicy,
  type CatId,
  type CoreFundingUtxo,
  isCatId,
  parseCatId,
} from 'ordpool-sdk/core';

import type { AccountLimits } from '@shared/cat21/agent-limits';
import { isAgentRequestOver, requestOverText } from '@shared/cat21/agent-request-end';
import { staysKept } from '@shared/cat21/bid-refusals';
import { bidToNote } from '@shared/cat21/bid-to-note';
import type { Cat21OrdCat } from '@shared/cat21/cat21-ord-cats';
import { agentLockedDetail } from '@shared/cat21/damaged-spend-record';
import {
  type BidTries,
  type KeptBid,
  bidRequestOf,
  canBeNotedLater,
  type createKeptBids,
} from '@shared/cat21/kept-bids';
import { ASK_IS_OPEN } from '@shared/cat21/outcome-unknown';
import type { NoteOptions, SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import { LEFT_TO_THE_PERSON, refusalOf, spentCoinText } from '@shared/cat21/spent-coin-refusals';
import { type HeldAs, fixedNetworkIdOf, worstOf } from '@shared/cat21/spent-outpoints';
import { LIMITS_UNREADABLE, withLimitsSentence } from '@shared/cat21/stored-agent-policy';
import { within } from '@shared/storage/within';

import { notEnoughText } from '@app/features/plain-send-coins/not-enough-text';
import { stripCat21Prefix, toNetworkLabel } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import {
  type DeclaredCat21Intent,
  declaredCat21Intent,
} from '@app/pages/cat21-confirm/declared-cat21-intent';
import { outputScriptOf } from '@app/pages/cat21-confirm/output-script-of';
import { resolveCatFundingUtxo } from '@app/pages/cat21-confirm/resolve-cat-funding-utxo';

import { evaluateCat21Caps } from './agent-policy-deps';
import { answerForAgent } from './answer-for-agent';
import { type AccountPublic, type ExpectedAccount, SignerError } from './background-signer';
import { validateBidPsbtWithSdk } from './builders/validate-bid-psbt';
import type { CoinReadNetwork } from './cat21-deps-io';
import { type Cat21PostBidArgs, type Cat21RpcDeps, Cat21RpcService } from './cat21-rpc.service';
import { storedAccount, storedAgentAccount } from './decode-agent-policy';
import { assertOrderInUse } from './order-in-use';
import type { createOwnSends } from './own-sends';
import type { Cat21ActionKind } from './popup-bridge';
import { NewLedgerNotStoredError, RecordDamagedError, type SpentBeside } from './spend-ledger';
import type { TouchedCoins } from './spent-coins';
import { isRootUnreadable } from './stored-root';
import type { Cat21Intent, Cat21RpcDenyReason, Cat21RpcResult, SignPurpose } from './types';

/** The signer one call uses, pinned to the account and policy it checked. */
interface AgentCallSigner {
  readAccount(): Promise<AccountPublic>;
  signSilently(
    psbt: Uint8Array,
    inputIndexes: 'all' | number[],
    purpose: SignPurpose
  ): ReturnType<Cat21RpcDeps['signSilently']>;
  signBidInputs(psbt: Uint8Array, inputIndexes: number[], bookingId: string): Promise<Uint8Array>;
  signOrderbookSessionMessage(message: string): Promise<string>;
  confirmPolicy(): Promise<void>;
}

/** A signed bid of an agent, with the id of its booking in the spend ledger. */
export interface AgentKeptBid extends KeptBid<Cat21PostBidArgs> {
  bookingId: string;
}

export interface AgentCallWires {
  /** When the call arrived, before it waited for another one. */
  arrivedAt: number;
  /** Whether `chrome.storage.session` holds the session key; its value is not read. */
  isUnlocked(): Promise<boolean>;
  /** The id of the unlock the wallet is in; null while it is locked. */
  readUnlockId(): Promise<string | null>;
  /** The name of the stored wallet; null without one. */
  readWalletId(): Promise<string | null>;
  /** The stored redux root (`persist:root`), as redux-persist stores it. */
  readRoot(): Promise<unknown>;
  /** The limits of an account as they count now (`agent-limits.ts`). */
  readLimits(accountId: string): Promise<AccountLimits>;
  /**
   * The background signer for this call's account; `readPolicy` reads the
   * account's stored policy fresh, and the signer refuses unless it equals
   * `checkedPolicy`, the policy the caps checked at the call's start.
   */
  signerFor(
    expected: ExpectedAccount,
    readPolicy: () => Promise<AgentPolicy | undefined>,
    checkedPolicy: AgentPolicy
  ): AgentCallSigner;
  /** The account's booked spend today (`SpendLedger.spentToday`). */
  spentToday(accountId: string): Promise<number>;
  /** The same beside one booking (`SpendLedger.spentBeside`). */
  spentBeside(accountId: string, bookingId: string): Promise<SpentBeside>;
  /** Another one after every change of the stored wallet and its unlock (`createWalletChangeMark`). */
  changeMark(): unknown;
  /** The cat `catId` as cat21-ord has it now (`fetchCatById`). */
  fetchCat(catId: CatId): Promise<Cat21OrdCat>;
  /** The `available` bucket (no cat, no asset) of the native-segwit descriptor. */
  availableUtxos(fingerprint: string, nativeSegwitDescriptor: string): Promise<CoreFundingUtxo[]>;
  /** Which of these coins a transaction of this wallet holds, or held once; rejects when unknown. */
  touchedAmong(outpoints: readonly string[]): Promise<TouchedCoins>;
  contentPorts(network: CoinReadNetwork): Pick<Cat21RpcDeps, 'classifyOutpoint' | 'catUtxoContent'>;
  /**
   * The one way out for a signed transaction (`createSendTransaction`); answers its txid.
   * `lastLook` is asked right before it leaves.
   */
  sendTransaction(
    order: SendOrder,
    step: LastLook & { assertMaySend(): Promise<void> }
  ): Promise<string>;
  /** Which earlier sends hold up a mint (`createOwnSends`). */
  earlierTries: Pick<ReturnType<typeof createOwnSends>, 'holdingUpAgent' | 'holdingUpAgentNow'>;
  /**
   * Notes the coins this wallet signed for in a transaction somebody else may finish and
   * send (`createNoteTransaction`). `lastLook` is asked right before it may leave.
   */
  noteTransaction(
    order: SendOrder,
    outpoints: readonly string[],
    step: LastLook & NoteOptions
  ): Promise<void>;
  /**
   * The bid post, its session signed by `signBip322`; `beforePosting` runs right before
   * the bid leaves, `assertMayPostAgain` right before a retry, and the bid stays here when one
   * rejects (`postBidWithSession`).
   */
  bidPoster(session: {
    signBip322(message: string): Promise<string>;
    beforePosting(bid: Cat21PostBidArgs): Promise<void>;
    assertMayPostAgain(): Promise<void>;
    tries: BidTries;
  }): Cat21RpcDeps['postBid'];
  /** The signed bids of this service worker's calls that are not posted, or not surely. */
  keptBids: ReturnType<typeof createKeptBids<AgentKeptBid>>;
  /** The ask publish; `assertMayPost` is asked right before each POST (`askPublisher`). */
  askPublisher(session: {
    signBip322(message: string): Promise<string>;
    assertMayPost(): Promise<void>;
  }): Cat21RpcDeps['publishAsk'];
}

interface LastLook {
  lastLook(): Promise<void>;
}

/** How long the last look may take: another send can wait behind it. */
const LAST_LOOK_MS = 5_000;

/** The mutating NMH request types and the action each declares. */
const ACTION_OF_TYPE: Record<string, Cat21ActionKind> = {
  cat21_mint: 'mint',
  cat21_transfer: 'transfer',
  cat21_create_ask: 'create_ask',
  cat21_accept_bid: 'accept_bid',
  cat21_place_bid: 'place_bid',
};

/** The call ends before a key is read. */
const STATE_NOT_READ =
  'storage-failed: The wallet could not read its own state, so nothing was signed. Try again.';
/** A signer's refusal, in words an agent reads. */
const ACCOUNT_CHANGED =
  'account-changed. The account or the network of the wallet changed, so nothing was signed.';

/** Runs one signature of a transaction; a refusal before it says that nothing was signed. */
async function signing<T>(sign: () => Promise<T>): Promise<T> {
  try {
    return await sign();
  } catch (err) {
    if (err instanceof SignerError && err.reason === 'account-changed') {
      throw new Error(ACCOUNT_CHANGED);
    }
    if (err instanceof SignerError && err.reason === 'storage-failed') {
      throw new Error(STATE_NOT_READ);
    }
    if (err instanceof SignerError && err.reason === 'record-damaged') {
      throw new Error(agentLockedDetail(err.opensAt));
    }
    throw err;
  }
}

function denied(reason: Cat21RpcDenyReason, detail: string): Cat21RpcResult {
  return { ok: false, value: { reason, detail } };
}

/** A mint that waits for the outcome of earlier sends to its recipient, by their txids. */
function heldUp(earlierTxids: string[], isSigned: boolean): Cat21RpcResult {
  const undone = isSigned ? 'sent' : 'signed';
  return {
    ok: false,
    value: {
      reason: 'intent-invariant-violated',
      detail: `An earlier transaction to this address may have been sent, so nothing was ${undone}. Do not ask for this mint again. Ask the person to check the wallet's activity; they can mint again in the wallet.`,
      earlierTxids,
    },
  };
}

/** The cat id an intent acts on, or null for a mint. */
function catIdOf(intent: Cat21Intent): string | null {
  if ('expectedCatId' in intent) return intent.expectedCatId;
  if ('catId' in intent) return intent.catId;
  return null;
}

type StoredAccount = NonNullable<ReturnType<typeof storedAccount>>;

function outpointOf({ txid, vout }: { txid: string; vout: number }): string {
  return `${txid}:${vout}`;
}

/** Why a coin another transaction of this wallet holds is not signed for. */
function heldCoinText(held: HeldAs): string {
  return spentCoinText(refusalOf(held));
}

/** Why no coin can pay while a transaction holds some that could, with when to try again. */
function notEnoughBecauseOf(held: HeldAs): string {
  return `${refusalOf(held)}: ${notEnoughText(held, '')}`;
}

/** Which of `coins` are touched; a wallet that cannot tell signs nothing. */
async function touchedOrRefuse(
  wires: AgentCallWires,
  coins: readonly { txid: string; vout: number }[]
): Promise<TouchedCoins> {
  try {
    return await wires.touchedAmong(coins.map(outpointOf));
  } catch {
    throw new Error(spentCoinText('spent-coins-unreadable'));
  }
}

/** The stored state after a signature, or a refusal: from here on no step says "nothing was signed". */
async function readStateToSend(wires: AgentCallWires): Promise<unknown> {
  const root = await wires.readRoot().catch((cause: unknown) => {
    throw new SendRefusedError('storage-failed', { cause });
  });
  if (isRootUnreadable(root)) throw new SendRefusedError('storage-failed');
  return root;
}

/** A refusal of the send as an agent reads it: `<reason>: <sentence>`. */
async function asAgentReads<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (!(err instanceof SendRefusedError)) throw err;
    throw new Error(`${err.reason}: ${err.message}`, { cause: err });
  }
}

/**
 * Refuses unless the wallet is as the call began: the same one is stored, in the same unlock,
 * on the same account and the same network. All of it is read at the same time.
 */
async function assertAsBegun(
  signedIn: Pick<SendOrder, 'unlockId' | 'walletId'>,
  {
    expected: { accountId },
    networkConfiguration,
  }: Pick<StoredAccount, 'expected' | 'networkConfiguration'>,
  wires: AgentCallWires
): Promise<void> {
  const reads = Promise.all([wires.readRoot(), wires.readUnlockId(), wires.readWalletId()]);
  await assertOrderInUse(
    {
      accountId,
      isAccountNamedByRequest: false,
      ...signedIn,
      networkId: networkConfiguration.id,
      isNetworkNamedBySite: false,
    },
    {
      readRoot: async () => (await reads)[0],
      readUnlockId: async () => (await reads)[1],
      readWalletId: async () => (await reads)[2],
    }
  );
  const [root] = await reads;
  const now = storedAccount(root);
  if (now?.expected.accountId !== accountId) throw new SendRefusedError('account-changed');
}

/**
 * Gives `take` the order for what the call signed, while the wallet is on the account and
 * the network the call began on.
 */
function handOver<T>(
  rawTx: string,
  signedIn: Pick<SendOrder, 'unlockId' | 'walletId'>,
  { expected, networkConfiguration }: StoredAccount,
  wires: AgentCallWires,
  take: (order: SendOrder) => Promise<T>
): Promise<T> {
  const { accountId } = expected;
  return asAgentReads(async () => {
    const root = await readStateToSend(wires);
    const now = storedAccount(root);
    if (now?.expected.accountId !== accountId) throw new SendRefusedError('account-changed');
    return take({
      rawTx,
      accountId,
      isAccountNamedByRequest: false,
      ...signedIn,
      networkId: networkConfiguration.id,
      isNetworkNamedBySite: false,
      replacedTxid: null,
    });
  });
}

/** A call whose time is up, and that surely nothing left for. */
function timeRanOut(action: DeclaredCat21Intent['kind']): Cat21RpcResult {
  return denied('broadcast-failed', requestOverText('nobody', action));
}

/** Whether no coin could pay: the SDK's own refusal, raised before anything is signed. */
function isFundingRefused(result: Cat21RpcResult): boolean {
  return !result.ok && result.value.detail?.startsWith('funding-pick-failed: ') === true;
}

export async function runAutonomousCat21Call(
  request: { type: string; payload: Cat21Intent },
  wires: AgentCallWires
): Promise<Cat21RpcResult> {
  const kind = Object.hasOwn(ACTION_OF_TYPE, request.type) ? ACTION_OF_TYPE[request.type] : null;
  const declared = kind ? declaredCat21Intent(kind, request.payload) : null;
  if (!kind || !declared) {
    return denied(
      'intent-shape-invalid',
      `declared-action-mismatch: the payload is not a ${kind ?? 'known'} intent`
    );
  }
  if (declared.intent.mode !== 'autonomous') {
    return denied('intent-shape-invalid', 'not-autonomous: the background runs autonomous calls');
  }
  if (isAgentRequestOver(wires.arrivedAt)) return timeRanOut(kind);
  let signedIn: Pick<SendOrder, 'unlockId' | 'walletId'>;
  let root: unknown;
  let keptBids: ReturnType<AgentCallWires['keptBids']['forCall']>;
  try {
    if (!(await wires.isUnlocked())) return denied('agent-disabled', 'wallet-locked');
    // Read before any key, so a lock from here on is seen before anything is sent.
    signedIn = { unlockId: await wires.readUnlockId(), walletId: await wires.readWalletId() };
    keptBids = wires.keptBids.forCall();
    root = await wires.readRoot();
  } catch {
    return denied('agent-disabled', STATE_NOT_READ);
  }
  if (isRootUnreadable(root)) return denied('agent-disabled', STATE_NOT_READ);
  const { unlockId } = signedIn;
  const stored = await storedAgentAccount(
    root,
    () => wires.readRoot(),
    id => wires.readLimits(id)
  );
  if (!stored) return denied('agent-disabled', 'no-active-account');
  const { expected, policy } = stored;
  if (stored.policyDamaged) return denied('agent-disabled', withLimitsSentence(LIMITS_UNREADABLE));
  // Agent mode is on only with at least one allowed action (`readStoredAgentPolicy`);
  // the SDK gate would read an empty list as every action.
  if (!policy?.enabled || !policy.allowedOperations?.length)
    return denied('agent-disabled', 'agent mode is off');
  const signer = wires.signerFor(expected, stored.readPolicy, policy);
  let account: AccountPublic;
  let spentTodaySats: number;
  try {
    account = await signer.readAccount();
    spentTodaySats = await wires.spentToday(expected.accountId);
  } catch (err) {
    if (err instanceof SignerError && err.reason === 'locked') {
      return denied('agent-disabled', 'wallet-locked');
    }
    if (err instanceof RecordDamagedError) {
      return denied('policy-denied', agentLockedDetail(err.opensAt));
    }
    if (err instanceof NewLedgerNotStoredError) {
      return denied('policy-denied', agentLockedDetail(null));
    }
    return denied(
      'intent-invariant-violated',
      `account-read-failed: ${err instanceof SignerError ? err.reason : 'spend-ledger'}`
    );
  }

  const networkLabel = toNetworkLabel(account.network);
  // A mint waits for the outcome of what went to its recipient before. Asked here, before
  // anything is signed or booked, and again in the step that notes its coins, since another
  // one can be sent meanwhile.
  const mintScript =
    declared.kind === 'mint' ? outputScriptOf(declared.intent.recipient, networkLabel) : null;
  const owner = {
    accountId: expected.accountId,
    network: fixedNetworkIdOf(stored.networkConfiguration),
  };
  if (mintScript !== null) {
    try {
      const earlier = await wires.earlierTries.holdingUpAgent(owner, mintScript);
      if (earlier.length > 0) return heldUp(earlier, false);
    } catch {
      return denied('intent-invariant-violated', spentCoinText('spent-coins-unreadable'));
    }
  }
  let sentMeanwhile: string[] = [];
  async function assertNoOtherTry(): Promise<void> {
    if (mintScript === null) return;
    sentMeanwhile = await wires.earlierTries.holdingUpAgentNow(owner, mintScript);
    // The agent reads `heldUp` for it below.
    if (sentMeanwhile.length > 0) throw new Error('an earlier send to the recipient is open');
  }
  // The cat id as the gate normalises it (lower-case hex); a value that is
  // no cat id reads no cat, and the gate refuses it with its own reason
  // before the service asks for the cat.
  const rawCatId = catIdOf(declared.intent);
  const catId = isCatId(rawCatId) ? parseCatId(rawCatId) : null;
  const cat =
    catId === null
      ? null
      : await wires
          .fetchCat(catId)
          .then(async found => {
            const coin = resolveCatFundingUtxo(found, networkLabel);
            const { held, freed } = await touchedOrRefuse(wires, [coin]);
            const outcome = held.get(outpointOf(coin));
            if (outcome) throw new Error(heldCoinText(outcome));
            if (freed.has(outpointOf(coin))) throw new Error(LEFT_TO_THE_PERSON);
            return { coin };
          })
          .catch((error: unknown) => ({ error }));
  const [fingerprint] = expected.accountId.split(':');
  const heldOutcomes = new Set<HeldAs>();
  let hasFreedCoins = false;

  const bidRequest =
    cat && 'coin' in cat
      ? bidRequestOf(
          {
            unlockId,
            accountId: expected.accountId,
            networkId: stored.networkConfiguration.id,
            catCoin: outpointOf(cat.coin),
          },
          declared.intent
        )
      : '';
  const keptBid = keptBids.get(bidRequest) ?? null;
  const bookingId = crypto.randomUUID();
  const keptSpend = keptBid
    ? await wires.spentBeside(expected.accountId, keptBid.bookingId).catch(() => null)
    : null;
  /** The tries to post the bid of this call, also those of an earlier one. */
  let bidTries: BidTries = { open: 0 };
  let isTimeUp = false;
  const { networkConfiguration } = stored;
  // What is signed leaves only while the wallet is as the call began, in the same unlock and
  // on the same account and network, and the policy still holds: any difference and no answer
  // send nothing (the booking stays).
  async function lastLook(): Promise<void> {
    let isWalletRead = false;
    async function look(): Promise<void> {
      const mark = wires.changeMark();
      isWalletRead = false;
      const limits = signer.confirmPolicy().then(
        () => null,
        (cause: unknown) =>
          new SendRefusedError(
            cause instanceof SignerError && cause.reason === 'account-changed'
              ? 'account-changed'
              : 'limits-changed',
            { cause }
          )
      );
      const wallet = await assertAsBegun(signedIn, { expected, networkConfiguration }, wires).then(
        () => null,
        (cause: unknown) =>
          cause instanceof SendRefusedError
            ? cause
            : new SendRefusedError('storage-failed', { cause })
      );
      isWalletRead = true;
      const refusal = wallet ?? (await limits);
      // One answer can be older than a change that another one waited through.
      if (wires.changeMark() !== mark) return look();
      if (refusal) throw refusal;
    }
    try {
      await within(LAST_LOOK_MS, 'the last look', look());
    } catch (cause) {
      if (cause instanceof SendRefusedError) throw cause;
      throw new SendRefusedError(isWalletRead ? 'limits-changed' : 'storage-failed', { cause });
    }
    // Asked last, since the reads take their time. The agent reads `timeRanOut` for it below;
    // the reason keeps a signed bid for the next call, which posts it without a second booking.
    if (isAgentRequestOver(wires.arrivedAt)) {
      isTimeUp = true;
      throw new SendRefusedError('limits-changed');
    }
  }
  const bidSession = {
    signBip322: (message: string) => signer.signOrderbookSessionMessage(message),
    assertMayPostAgain: () => asAgentReads(lastLook),
    // The seller finishes and sends a bid, so its coins are noted before it leaves.
    beforePosting: async (bid: Cat21PostBidArgs) => {
      const { rawTx, outpoints } = bidToNote(bid.psbtBase64);
      try {
        await handOver(rawTx, signedIn, stored, wires, order =>
          wires.noteTransaction(order, outpoints, { lastLook, mayShareUnclear: false })
        );
      } catch (err) {
        // Else it is of no use any more, and the next try signs a new one.
        if (!canBeNotedLater(err)) keptBids.delete(bidRequest);
        throw err;
      }
    },
  };
  const publishAsk = wires.askPublisher({
    signBip322: message => signer.signOrderbookSessionMessage(message),
    assertMayPost: () => asAgentReads(lastLook),
  });
  const deps: Cat21RpcDeps = {
    getAccountContext: () => ({
      paymentAddress: account.paymentAddress,
      paymentPublicKey: account.paymentPublicKey,
      ordinalsAddress: account.ordinalsAddress,
      ordinalsPublicKey: account.ordinalsPublicKey,
      network: networkLabel,
      allowedOperations: stripCat21Prefix(policy.allowedOperations),
    }),
    agentMode: { enabled: policy.enabled },
    evaluateAgentPolicy: (intent, resolved) =>
      evaluateCat21Caps(
        {
          policy,
          // A kept bid is booked already: it counts once, beside all others. Without its own
          // booking everything counts, and the bid once more.
          spentToday: () => keptSpend?.others ?? spentTodaySats,
          ownAddresses: [account.paymentAddress, account.ordinalsAddress],
        },
        intent,
        keptSpend?.own ? { ...resolved, spendSats: keptSpend.own } : resolved
      ),
    spendableUtxos: async () => {
      try {
        const coins = await wires.availableUtxos(fingerprint, account.nativeSegwitDescriptor);
        const { held, freed } = await touchedOrRefuse(wires, coins);
        for (const outcome of held.values()) heldOutcomes.add(outcome);
        // A coin the network has freed again stays with the person: an earlier
        // transaction can still spend it.
        if (freed.size > 0) hasFreedCoins = true;
        return coins.filter(coin => !held.has(outpointOf(coin)) && !freed.has(outpointOf(coin)));
      } catch (err) {
        throw new Error(`funding-read-failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    ...wires.contentPorts({
      mode: account.network,
      bitcoinUrl: stored.networkConfiguration.chain.bitcoin.bitcoinUrl,
    }),
    resolveCatUtxo: requested => {
      if (cat === null || requested !== catId) {
        throw new Error(
          `catId mismatch: call names ${catId ?? '<none>'}, service asked for ${requested}`
        );
      }
      if ('error' in cat) throw cat.error;
      return cat.coin;
    },
    // An autonomous ask needs no consent; the service asks for it only
    // in manual mode, which runs in the popup.
    confirmAskPublication: () => Promise.reject(new Error('manual confirmation runs in the popup')),
    validateBidPsbt: args => validateBidPsbtWithSdk(args),
    signWithConfirmation: () => Promise.reject(new Error('manual signing runs in the popup')),
    signSilently: (psbt, inputIndexes, purpose) =>
      signing(() => signer.signSilently(psbt, inputIndexes, purpose)),
    signBidInputs: (psbt, inputIndexes) =>
      signing(() => signer.signBidInputs(psbt, inputIndexes, bookingId)),
    keptBid: () => keptBid?.bid ?? null,
    postBid: async bid => {
      // It is signed and booked, so whatever fails from here on, the next try posts it.
      const kept = keptBid?.bid === bid ? keptBid : { bid, tries: { open: 0 }, bookingId };
      bidTries = kept.tries;
      keptBids.set(bidRequest, kept);
      try {
        await wires.bidPoster({ ...bidSession, tries: kept.tries })(bid);
      } catch (err) {
        if (!staysKept(err)) keptBids.delete(bidRequest);
        throw err;
      }
      keptBids.delete(bidRequest);
    },
    publishAsk,
    broadcast: rawTx =>
      handOver(rawTx, signedIn, stored, wires, async order => ({
        txid: await wires.sendTransaction(order, { lastLook, assertMaySend: assertNoOtherTry }),
        channel: 'mempool',
      })),
  };

  const service = new Cat21RpcService(deps);
  const result = answerForAgent(await runDeclared(service, declared));
  if (sentMeanwhile.length > 0) return heldUp(sentMeanwhile, true);
  if (isTimeUp && !result.ok) {
    const mayBeOut = bidTries.open > 0 || result.value.detail?.includes(ASK_IS_OPEN) === true;
    return mayBeOut ? result : timeRanOut(kind);
  }
  const worst = worstOf([...heldOutcomes]);
  if (result.ok || !isFundingRefused(result)) return result;
  if (worst === null && !hasFreedCoins) return result;
  // Whether the coins that are left out are why none can pay: the same call over all
  // coins, which ends where it would sign.
  let wouldPay = false;
  function endHere() {
    wouldPay = true;
    return Promise.reject(new Error('this call signs nothing'));
  }
  await runDeclared(
    new Cat21RpcService({
      ...deps,
      spendableUtxos: () => wires.availableUtxos(fingerprint, account.nativeSegwitDescriptor),
      signSilently: endHere,
      signBidInputs: endHere,
    }),
    declared
  );
  if (!wouldPay) return result;
  const why = worst === null ? LEFT_TO_THE_PERSON : notEnoughBecauseOf(worst);
  return { ok: false, value: { ...result.value, detail: `funding-pick-failed: ${why}` } };
}

function runDeclared(
  service: Cat21RpcService,
  declared: DeclaredCat21Intent
): Promise<Cat21RpcResult> {
  switch (declared.kind) {
    case 'mint':
      return service.mint(declared.intent, 'mcp-nmh');
    case 'transfer':
      return service.transfer(declared.intent, 'mcp-nmh');
    case 'create_ask':
      return service.createAsk(declared.intent, 'mcp-nmh');
    case 'accept_bid':
      return service.acceptBid(declared.intent, 'mcp-nmh');
    case 'place_bid':
      return service.placeBid(declared.intent, 'mcp-nmh');
    default: {
      const exhaustive: never = declared;
      return exhaustive;
    }
  }
}
