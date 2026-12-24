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

import { isTurnedDown, outcomeOfFailure } from '@shared/cat21/after-broadcast';
import type { SendAnswer, SendOrder } from '@shared/cat21/send-order';
import { type SendRefusal, SendRefusedError } from '@shared/cat21/send-refusals';
import { refusalOf as refusalOfHeld } from '@shared/cat21/spent-coin-refusals';
import {
  type SpendAttempt,
  type TransactionSpend,
  fixedNetworkIdOf,
  isTxid,
  spendOf,
} from '@shared/cat21/spent-outpoints';

import type { HoldRefusal, createSpentCoins } from './spent-coins';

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
  coins: Pick<ReturnType<typeof createSpentCoins>, 'hold' | 'mayBeOut' | 'settle' | 'touchedAmong'>;
  /** The network configuration the wallet has stored under this id; undefined for none. */
  networkOf(networkId: string): Promise<NetworkConfiguration | undefined>;
  /**
   * What has to hold for every transaction, asked in this order under the lock of
   * the notes. Each rejects with a `SendRefusedError` when it does not.
   */
  conditions: readonly ((order: SendOrder) => Promise<void>)[];
  /** `POST <bitcoinUrl>/tx`, given up when `signal` says so. */
  post(bitcoinUrl: string, rawTx: string, signal: AbortSignal): Promise<Response>;
}

/** What a caller adds to the step that notes the coins. */
interface SendStep {
  /** A condition of its own, asked after the others; rejects with a `SendRefusedError`. */
  assertMaySend?(): Promise<void>;
  /** Session records written in the one call that writes the notes. */
  alsoStore?: Record<string, unknown>;
  /**
   * Called when the same transaction is under way already and this call only
   * waits for what becomes of it: `assertMaySend` and `alsoStore` are not used then.
   */
  onJoined?(): void;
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
  return { id: crypto.randomUUID(), network: fixedNetworkIdOf(network), accountId, ...spend };
}

/**
 * What to tell when this try sent nothing: just that, or that it may have been sent,
 * when an earlier try of the same transaction may be out. When the notes cannot be read
 * nobody knows whether there was one, so that says it too.
 */
async function toldWithEarlierTries(
  { mayBeOut }: Pick<SendDeps['coins'], 'mayBeOut'>,
  txid: string,
  err: unknown
): Promise<unknown> {
  if (!(err instanceof SendRefusedError || err instanceof BroadcastNotSentError)) return err;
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

/** The one step that asks every condition and notes the coins, or refuses. */
async function holdCoins(
  { coins, conditions }: Pick<SendDeps, 'coins' | 'conditions'>,
  attempt: SpendAttempt,
  order: SendOrder,
  { assertMaySend, alsoStore, mayShareUnclear }: SendStep & { mayShareUnclear?: boolean }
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
export function createNoteTransaction({ networkOf, ...deps }: Omit<SendDeps, 'post'>) {
  return async function noteTransaction(
    order: SendOrder,
    signed: readonly string[]
  ): Promise<void> {
    const { txid, outpoints: spent } = readTransaction(order);
    const outpoints = spent.filter(outpoint => signed.includes(outpoint));
    if (outpoints.length === 0 || outpoints.length !== new Set(signed).size)
      throw new SendRefusedError('transaction-unreadable');
    const network = await networkOf(order.networkId);
    if (!network) throw new SendRefusedError('network-unknown');
    const attempt = attemptOf(order, { txid, outpoints }, network);
    await holdCoins(deps, attempt, order, { mayShareUnclear: true });
  };
}

export function createSendTransaction({ coins, networkOf, conditions, post }: SendDeps) {
  const underway = new Map<string, Promise<string>>();

  async function sendOnce(
    order: SendOrder,
    step: SendStep,
    spend: TransactionSpend,
    network: NetworkConfiguration
  ): Promise<string> {
    const { rawTx, replacedTxid } = order;
    const attempt = attemptOf(order, spend, network);
    await holdCoins({ coins, conditions }, attempt, order, step);
    const { bitcoinUrl } = network.chain.bitcoin;
    try {
      const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
      await broadcastVia(raw => post(bitcoinUrl, raw, signal))(rawTx);
    } catch (failure) {
      const err = isOwnServer(bitcoinUrl) ? failure : withoutPromise(failure);
      const outcome = outcomeOfFailure(err);
      await coins.settle(attempt, outcome, { replacedTxid });
      // The node has this very transaction already.
      if (outcome === 'sent') return spend.txid;
      throw toldAs(err);
    }
    await coins.settle(attempt, 'sent', { replacedTxid });
    return spend.txid;
  }

  /**
   * Sends the transaction and answers its txid. Rejects with a `SendRefusedError`
   * or `BroadcastNotSentError` when nothing was sent, also not by an earlier try, with the server's words when
   * that turned it down, and else with a `BroadcastOutcomeUnknownError`.
   */
  return async function sendTransaction(order: SendOrder, step: SendStep = {}): Promise<string> {
    const spend = readTransaction(order);
    const network = await networkOf(order.networkId);
    if (!network) {
      throw await toldWithEarlierTries(coins, spend.txid, new SendRefusedError('network-unknown'));
    }

    const key = `${order.networkId} ${spend.txid}`;
    const earlier = underway.get(key);
    const sending = earlier ?? sendOnce(order, step, spend, network);
    if (earlier) step.onJoined?.();
    else underway.set(key, sending);
    try {
      return await sending;
    } catch (err) {
      throw await toldWithEarlierTries(coins, spend.txid, err);
    } finally {
      if (!earlier) underway.delete(key);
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
      return { result: 'unknown', detail: err.detail };
    }
    return { result: 'turned-down', message: messageOf(err) };
  }
}
