/**
 * The one function of the service worker that sends a bitcoin transaction; the
 * agent's actions go through it. In order: the transaction is read, everything in
 * `conditions` is asked and its coins are checked and noted, in one step under one
 * lock (`SpentCoins.hold`), and only then it is sent, once, to the server the
 * wallet itself knows under the order's network id. Nothing is noted or sent
 * when any of that fails.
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
  describeTxFailure,
} from 'ordpool-sdk/core';

import type { NetworkConfiguration } from '@leather.io/models';

import { outcomeOfFailure } from '@shared/cat21/after-broadcast';
import type { SendAnswer, SendOrder } from '@shared/cat21/send-order';
import { SendRefusedError } from '@shared/cat21/send-refusals';
import {
  type SpendAttempt,
  type SpendOutcome,
  type TransactionSpend,
  fixedNetworkIdOf,
  spendOf,
} from '@shared/cat21/spent-outpoints';

import type { createSpentCoins } from './spent-coins';

/**
 * How long the server may take. Chrome ends a service worker whose fetch waits
 * longer than 30 seconds for its answer
 * (developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle);
 * ending it here first keeps the outcome "unknown" a told one.
 */
export const SEND_TIMEOUT_MS = 25_000;

/**
 * The most bytes a transaction has that nodes relay: `MAX_STANDARD_TX_WEIGHT`,
 * 400,000 weight units (Bitcoin Core, policy/policy.h), and no byte weighs less than one.
 */
export const MAX_TX_BYTES = 400_000;

interface SendDeps {
  coins: Pick<ReturnType<typeof createSpentCoins>, 'hold' | 'settle'>;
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

function readTransaction(rawTx: string): TransactionSpend {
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

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Whether the server's error says that it did not take the transaction. */
function isTurnedDown(message: string): boolean {
  if (!/^broadcast HTTP 4\d\d: /u.test(message) || message.startsWith('broadcast HTTP 408: ')) {
    return false;
  }
  // The text of a 400 nobody knows may be a fault between the server and its node.
  return (
    !message.startsWith('broadcast HTTP 400: ') || describeTxFailure(message).code !== 'unknown'
  );
}

/** An error of the request as its callers tell them apart: any that leaves it open says so. */
function toldAs(err: unknown): unknown {
  if (err instanceof BroadcastNotSentError || err instanceof BroadcastOutcomeUnknownError)
    return err;
  const message = messageOf(err);
  return isTurnedDown(message) ? err : new BroadcastOutcomeUnknownError(message, { cause: err });
}

export function createSendTransaction({ coins, networkOf, conditions, post }: SendDeps) {
  const underway = new Map<string, Promise<string>>();

  async function holdCoins(
    attempt: SpendAttempt,
    order: SendOrder,
    { assertMaySend, alsoStore }: SendStep
  ): Promise<void> {
    let taken: SpendOutcome | null;
    try {
      taken = await coins.hold(attempt, {
        isReplacement: order.isReplacement,
        alsoStore,
        async assertMayHold() {
          for (const assertHolds of conditions) await assertHolds(order);
          await assertMaySend?.();
        },
      });
    } catch (cause) {
      if (cause instanceof SendRefusedError) throw cause;
      throw new SendRefusedError('spent-coins-unreadable', { cause });
    }
    if (taken) {
      throw new SendRefusedError(taken === 'sent' ? 'coin-already-spent' : 'coin-maybe-spent');
    }
  }

  async function sendOnce(
    order: SendOrder,
    step: SendStep,
    spend: TransactionSpend,
    network: NetworkConfiguration
  ): Promise<string> {
    const { rawTx, isReplacement } = order;
    const attempt = {
      id: crypto.randomUUID(),
      network: fixedNetworkIdOf(network),
      accountId: order.accountId,
      ...spend,
    };
    await holdCoins(attempt, order, step);
    const { bitcoinUrl } = network.chain.bitcoin;
    try {
      const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
      await broadcastVia(raw => post(bitcoinUrl, raw, signal))(rawTx);
    } catch (err) {
      const outcome = outcomeOfFailure(err);
      await coins.settle(attempt, outcome, { isReplacement });
      // The node has this very transaction already.
      if (outcome === 'sent') return spend.txid;
      throw toldAs(err);
    }
    await coins.settle(attempt, 'sent', { isReplacement });
    return spend.txid;
  }

  /**
   * Sends the transaction and answers its txid. Rejects with a `SendRefusedError`
   * or `BroadcastNotSentError` when nothing was sent, with the server's words when
   * that turned it down, and else with a `BroadcastOutcomeUnknownError`.
   */
  return async function sendTransaction(order: SendOrder, step: SendStep = {}): Promise<string> {
    const spend = readTransaction(order.rawTx);
    const network = await networkOf(order.networkId);
    if (!network) throw new SendRefusedError('network-unknown');

    const key = `${order.networkId} ${spend.txid}`;
    const earlier = underway.get(key);
    if (earlier) {
      step.onJoined?.();
      return earlier;
    }
    const sending = sendOnce(order, step, spend, network);
    underway.set(key, sending);
    try {
      return await sending;
    } finally {
      underway.delete(key);
    }
  };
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
