/**
 * The one place this wallet sends a bitcoin transaction from, for its windows
 * and for the agent. In order: the transaction is read, everything in
 * `conditions` is asked, the network is asked about those of its coins that were
 * noted long enough ago, `conditions` are asked again and its coins are checked and
 * noted, in one step under one lock (`SpentCoins.hold`), and only then it is sent,
 * once, to the server the wallet itself knows under the order's network id. Nothing is
 * noted or sent when any of that fails. Between the note and the request no server is asked.
 *
 * The request runs outside the lock of the notes, so one that hangs holds up no
 * other. The notes from before it stay when this service worker ends meanwhile.
 *
 * The same transaction asked for twice at a time is sent once, and both get
 * that outcome. Asked for again later it is sent again, which is safe.
 */
import {
  BroadcastNotSentError,
  BroadcastOutcomeUnknownError,
  broadcastVia,
} from 'ordpool-sdk/core';

import { BITCOIN_API_BASE_URL_MAINNET, type NetworkConfiguration } from '@leather.io/models';

import {
  type BroadcastOutcome,
  isTurnedDown,
  outcomeOfFailure,
} from '@shared/cat21/after-broadcast';
import type { NoteOptions, SendAnswer, SendOrder } from '@shared/cat21/send-order';
import { type SendRefusal, SendRefusedError } from '@shared/cat21/send-refusals';
import { refusalOf as refusalOfHeld } from '@shared/cat21/spent-coin-refusals';
import {
  type SpendAttempt,
  type TransactionSpend,
  fixedNetworkIdOf,
  isTxid,
  spendOf,
} from '@shared/cat21/spent-outpoints';

import type { createOwnSends } from './own-sends';
import type { AlsoStored, HoldRefusal, createSpentCoins } from './spent-coins';

/**
 * How long the server may take. Chrome ends a service worker whose fetch waits
 * longer than 30 seconds for its answer
 * (developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle);
 * ending it here first keeps the outcome "unknown" a told one. Together with the
 * look-up of noted coins before it (`OUTSPEND_TIMEOUT_MS`) `sendTransaction` waits 25
 * seconds at most for servers. A whole agent's call takes longer: it reads its own coins
 * before it signs.
 */
export const SEND_TIMEOUT_MS = 20_000;

/**
 * The most bytes a transaction has that nodes relay: `MAX_STANDARD_TX_WEIGHT`,
 * 400,000 weight units (Bitcoin Core, policy/policy.h), and no byte weighs less than one.
 */
export const MAX_TX_BYTES = 400_000;

interface SendDeps {
  /** The record of what this wallet sends itself; what somebody else sends is not in it. */
  ownSends: Pick<ReturnType<typeof createOwnSends>, 'begins' | 'isOver' | 'recordOf' | 'settled'>;
  coins: Pick<
    ReturnType<typeof createSpentCoins>,
    'hasNoteLeft' | 'hold' | 'mayBeOut' | 'settle' | 'touchedAmong'
  >;
  /** The network configuration the wallet has stored under this id; undefined for none. */
  networkOf(networkId: string): Promise<NetworkConfiguration | undefined>;
  /**
   * What has to hold for every transaction, asked in this order under the lock of
   * the notes. Each rejects with a `SendRefusedError` when it does not.
   */
  conditions: readonly ((order: SendOrder) => Promise<void>)[];
  /** `POST <bitcoinUrl>/tx`, given up when `signal` says so. */
  post(bitcoinUrl: string, rawTx: string, signal: AbortSignal): Promise<Response>;
  /**
   * Keeps the bytes of a transaction that left or may have left, for the fee dialog
   * (`SentTransactions.keep`). Called once the outcome is noted; never rejects.
   */
  keepSent(attempt: SpendAttempt, rawTx: string): Promise<void>;
}

/** What a caller adds to the step that notes the coins. */
interface SendStep {
  /** A condition of its own, asked after the others; rejects with a `SendRefusedError`. */
  assertMaySend?(): Promise<void>;
  /** Session records written in the one call that writes the notes. */
  alsoStore?: Record<string, unknown>;
  /**
   * Asked last, once the coins are noted and right before the transaction leaves; rejects
   * with a `SendRefusedError`, and then the note is taken back (`SpentCoins.hold`).
   */
  lastLook?(): Promise<void>;
  /**
   * Called when the same transaction is under way already and this call only
   * waits for what becomes of it: nothing else of this step is used then, unless the
   * last look refused the other call.
   */
  onJoined?(): void;
}

/** One call that sends a transaction, while it is under way. */
interface Underway {
  sending: Promise<string>;
  /**
   * What the last look of this call left behind when it refused: nothing of it went out.
   * Null while it did not refuse.
   */
  refusedAtLast: 'nothing' | 'its note' | null;
}

function readTransaction({ rawTx, replacedTxid }: SendOrder): TransactionSpend {
  if (replacedTxid !== null && !isTxid(replacedTxid))
    throw new SendRefusedError('transaction-unreadable');
  if (rawTx.length > MAX_TX_BYTES * 2) throw new SendRefusedError('transaction-unreadable');
  let spend: TransactionSpend;
  try {
    spend = spendOf(rawTx);
  } catch (cause) {
    throw new SendRefusedError('transaction-unreadable', { cause });
  }
  if (spend.outpoints.length === 0) throw new SendRefusedError('transaction-unreadable');
  return spend;
}

/** The refusal for the answer of the notes. */
function toRefusal(held: HoldRefusal): SendRefusal {
  return held === 'replaced-confirmed' ? held : refusalOfHeld(held);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether it is the server of this wallet, whose busy answer comes before it passes anything on. */
function isOwnServer(bitcoinUrl: string): boolean {
  return bitcoinUrl === BITCOIN_API_BASE_URL_MAINNET;
}

/** Whether the node's own words turned a transaction down; a busy server has none. */
function isTurnedDownByNode(err: unknown): boolean {
  return !(err instanceof BroadcastNotSentError) && isTurnedDown(err);
}

/** A busy answer of any other server promises nothing. */
function withoutPromise(err: unknown): unknown {
  return err instanceof BroadcastNotSentError
    ? new BroadcastOutcomeUnknownError('broadcast HTTP 503: busy', { cause: err })
    : err;
}

/** An error of the request as its callers tell them apart: any that leaves it open says so. */
function toldAs(err: unknown): unknown {
  if (err instanceof BroadcastNotSentError || err instanceof BroadcastOutcomeUnknownError)
    return err;
  return isTurnedDown(err) ? err : new BroadcastOutcomeUnknownError(messageOf(err), { cause: err });
}

function attemptOf(
  { accountId }: SendOrder,
  spend: TransactionSpend,
  network: NetworkConfiguration
): SpendAttempt {
  return {
    id: crypto.randomUUID(),
    network: fixedNetworkIdOf(network),
    sentOn: { networkId: network.id, bitcoinUrl: network.chain.bitcoin.bitcoinUrl },
    accountId,
    ...spend,
  };
}

/**
 * What to tell when this try sent nothing, whoever refused it, the wallet or the node: just
 * that, or that it may have been sent, when an earlier try of the same transaction may be
 * out. What a node says about this try says nothing about an earlier one. When the notes
 * cannot be read nobody knows whether there was one, so that says it too. The refusal goes
 * along as the cause.
 */
async function toldWithEarlierTries(
  { mayBeOut }: Pick<SendDeps['coins'], 'mayBeOut'>,
  txid: string,
  err: unknown
): Promise<unknown> {
  if (err instanceof BroadcastOutcomeUnknownError) return err;
  let isOut: boolean;
  try {
    isOut = await mayBeOut(txid);
  } catch {
    return new BroadcastOutcomeUnknownError('the wallet could not read what it sent before', {
      cause: err,
    });
  }
  return isOut
    ? new BroadcastOutcomeUnknownError('it was signed before and may already be on its way', {
        cause: err,
      })
    : err;
}

async function networkFor(networkOf: SendDeps['networkOf'], { networkId }: SendOrder) {
  const network = await networkOf(networkId).catch((cause: unknown) => {
    throw new SendRefusedError('storage-failed', { cause });
  });
  if (!network) throw new SendRefusedError('network-unknown');
  return network;
}

/** The one step that asks every condition and notes the coins, or refuses. */
async function holdCoins(
  { coins, conditions }: Pick<SendDeps, 'coins' | 'conditions'>,
  attempt: SpendAttempt,
  order: SendOrder,
  {
    assertMaySend,
    alsoStore,
    lastLook,
    mayShareUnclear,
  }: Pick<SendStep, 'assertMaySend' | 'lastLook'> & {
    alsoStore?(): Promise<AlsoStored>;
    mayShareUnclear?: boolean;
  }
): Promise<void> {
  let taken: HoldRefusal | null;
  async function assertInUse(): Promise<void> {
    for (const assertHolds of conditions) await assertHolds(order);
  }
  try {
    // An order that is refused anyway waits for no server. The answer that counts is the
    // one under the lock, since the wallet may be locked meanwhile.
    await assertInUse();
    // Only the network frees a coin, and it is asked here about every one, also about
    // those of somebody else, which no list of this wallet's own coins has. Without an
    // answer the coin stays held.
    await coins.touchedAmong(attempt.outpoints);
    taken = await coins.hold(attempt, {
      replacedTxid: order.replacedTxid,
      mayShareUnclear,
      alsoStore,
      lastLook,
      async assertMayHold() {
        await assertInUse();
        await assertMaySend?.();
      },
    });
  } catch (cause) {
    if (cause instanceof SendRefusedError) throw cause;
    throw new SendRefusedError('spent-coins-unreadable', { cause });
  }
  if (taken) {
    throw new SendRefusedError(toRefusal(taken));
  }
}

/**
 * Notes the coins this wallet signed for (`signed`) in a transaction somebody else may
 * finish and send, under the same conditions as sending. A signature that is still missing
 * can change its id, so these coins are held whatever id the network knows. Rejects with a
 * `SendRefusedError`, and then nobody may get it.
 */
export function createNoteTransaction({
  networkOf,
  ...deps
}: Omit<SendDeps, 'ownSends' | 'post' | 'keepSent'>) {
  return async function noteTransaction(
    order: SendOrder,
    signed: readonly string[],
    { mayShareUnclear, lastLook }: NoteOptions & Pick<SendStep, 'lastLook'>
  ): Promise<void> {
    const { txid, outpoints: spent } = readTransaction(order);
    const outpoints = spent.filter(outpoint => signed.includes(outpoint));
    if (outpoints.length === 0 || outpoints.length !== new Set(signed).size)
      throw new SendRefusedError('transaction-unreadable');
    const network = await networkFor(networkOf, order);
    const attempt = attemptOf(order, { txid, outpoints }, network);
    await holdCoins(deps, attempt, order, { lastLook, mayShareUnclear });
  };
}

export function createSendTransaction({
  coins,
  ownSends,
  networkOf,
  conditions,
  post,
  keepSent,
}: SendDeps) {
  const underway = new Map<string, Underway>();

  async function sendOnce(
    order: SendOrder,
    step: SendStep,
    spend: TransactionSpend,
    network: NetworkConfiguration,
    call: Pick<Underway, 'refusedAtLast'>
  ): Promise<string> {
    const { rawTx, replacedTxid } = order;
    const attempt = attemptOf(order, spend, network);
    ownSends.begins(attempt);
    try {
      let isRefusedAtLast = false;
      async function lastLook(): Promise<void> {
        try {
          await step.lastLook?.();
        } catch (refusal) {
          isRefusedAtLast = true;
          throw refusal;
        }
      }
      async function alsoStore(): Promise<AlsoStored> {
        const { entries, ifRefused } = await ownSends.recordOf(attempt, order);
        return { entries: { ...step.alsoStore, ...entries }, ifRefused };
      }
      async function settle(outcome: BroadcastOutcome, turnedDown = false) {
        await coins.settle(attempt, outcome, { replacedTxid, isTurnedDown: turnedDown });
        await ownSends.settled(attempt, outcome, order);
      }
      try {
        await holdCoins({ coins, conditions }, attempt, order, {
          assertMaySend: step.assertMaySend,
          alsoStore,
          lastLook,
        });
      } catch (refusal) {
        if (isRefusedAtLast)
          call.refusedAtLast = coins.hasNoteLeft(attempt.id) ? 'its note' : 'nothing';
        throw refusal;
      }
      const { bitcoinUrl } = network.chain.bitcoin;
      try {
        const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
        await broadcastVia(raw => post(bitcoinUrl, raw, signal))(rawTx);
      } catch (failure) {
        const err = isOwnServer(bitcoinUrl) ? failure : withoutPromise(failure);
        const outcome = outcomeOfFailure(err);
        await settle(outcome, isTurnedDown(err));
        if (outcome !== 'refused') await keepSent(attempt, rawTx);
        // The node has this very transaction already.
        if (outcome === 'sent') return spend.txid;
        throw toldAs(err);
      }
      await settle('sent');
      await keepSent(attempt, rawTx);
      return spend.txid;
    } finally {
      ownSends.isOver(attempt);
    }
  }

  function start(
    order: SendOrder,
    step: SendStep,
    spend: TransactionSpend,
    network: NetworkConfiguration
  ): Underway {
    const call: Pick<Underway, 'refusedAtLast'> = { refusedAtLast: null };
    return Object.assign(call, { sending: sendOnce(order, step, spend, network, call) });
  }

  /**
   * Sends the transaction and answers its txid. Rejects with a `SendRefusedError`
   * or `BroadcastNotSentError` when nothing was sent, with the server's words when that turned
   * it down, each also not by an earlier try, and else with a `BroadcastOutcomeUnknownError`.
   *
   * A call for a transaction that is under way hears what becomes of it. Only the refusal of
   * another call's last look is no answer for one without such a look: nothing went out, so
   * it goes its own way from the start, unless that call's note could not be taken back.
   */
  return async function sendTransaction(order: SendOrder, step: SendStep = {}): Promise<string> {
    const spend = readTransaction(order);
    const network = await networkFor(networkOf, order).catch(async (err: unknown) => {
      throw await toldWithEarlierTries(coins, spend.txid, err);
    });

    const key = `${order.networkId} ${spend.txid}`;
    const found = underway.get(key);
    const earlier = found?.refusedAtLast === null ? found : undefined;
    const call = earlier ?? start(order, step, spend, network);
    if (earlier) step.onJoined?.();
    else underway.set(key, call);
    try {
      return await call.sending;
    } catch (err) {
      const isOfAnother = earlier !== undefined && !step.lastLook;
      if (isOfAnother && earlier.refusedAtLast === 'nothing')
        return await sendTransaction(order, step);
      const told =
        isOfAnother && earlier.refusedAtLast === 'its note'
          ? new SendRefusedError('spent-coins-unreadable', { cause: err })
          : err;
      throw await toldWithEarlierTries(coins, spend.txid, told);
    } finally {
      if (underway.get(key) === call && !earlier) underway.delete(key);
    }
  };
}

/** Why nothing was noted, or null once it is, as the data a window gets over the port. */
export async function refusalOf(noting: Promise<void>): Promise<SendRefusal | null> {
  try {
    await noting;
    return null;
  } catch (err) {
    if (err instanceof SendRefusedError) return err.reason;
    throw err;
  }
}

/** The end of an order as the data a window gets over the port. */
export async function answerOf(sending: Promise<string>): Promise<SendAnswer> {
  try {
    return { result: 'sent', txid: await sending };
  } catch (err) {
    if (err instanceof SendRefusedError) return { result: 'refused', reason: err.reason };
    if (err instanceof BroadcastNotSentError) {
      return { result: 'busy', retryAfterSeconds: err.retryAfterSeconds };
    }
    if (err instanceof BroadcastOutcomeUnknownError) {
      const turnedDown = isTurnedDownByNode(err.cause) ? messageOf(err.cause) : null;
      return { result: 'unknown', detail: err.detail, turnedDown };
    }
    return { result: 'turned-down', message: messageOf(err) };
  }
}
