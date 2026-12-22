/**
 * The service worker's answer to the popup's spend questions
 * (`Cat21SpendRequest`): the account's spend booked today, and booking a
 * manual signature's spend before the popup signs, both on the spend ledger
 * the agent's calls book into, so the daily limits count both modes on one
 * counter (HARD RULE #12). It also takes the popup's word on the coins of a
 * transaction, before it is sent and after, and keeps them from the agent, and
 * tells the popup whether one spent the coin of a cat it is about to offer.
 *
 * Only our own extension pages are answered (`isOwnPage`). The account the
 * popup names must be the active account of the stored wallet state; another
 * one is refused, so a popup left open on a switched account cannot book onto
 * the wrong one. The policy is read fresh from the stored state at the booking.
 */
import { hex } from '@scure/base';
import type { AgentPolicy } from 'ordpool-sdk/core';

import {
  type Cat21SpendReply,
  type Cat21SpendRequest,
  isCat21SpendRequest,
} from '@shared/cat21-spend-messages';
import type { CoinAddresses } from '@shared/cat21/coin-addresses';
import { type SpentCoinRefusal, refusalOf } from '@shared/cat21/spent-coin-refusals';
import type { SpendAttempt, SpendOutcome } from '@shared/cat21/spent-outpoints';

import { type ExpectedAccount, SignerError } from './background-signer';
import { storedAgentAccount } from './decode-agent-policy';

interface Cat21SpendWires {
  /** Whether the sender is one of our own extension pages (`isOwnExtensionPageSender`). */
  isOwnPage(sender: unknown): boolean;
  /** The stored redux root (`persist:root`). */
  readRoot(): Promise<unknown>;
  /**
   * The background signer for `expected`, its policy read by `readPolicy`, its
   * coins' addresses the ones the popup's scan found.
   */
  signerFor(
    expected: ExpectedAccount,
    readPolicy: () => Promise<AgentPolicy | undefined>,
    checkedPolicy: AgentPolicy | null,
    coinAddresses: () => CoinAddresses
  ): {
    bookManualSpend(
      psbt: Uint8Array,
      inputIndexes: 'all' | number[],
      own: { paymentAddress: string; ordinalsAddress: string; ordinalsPublicKey: string }
    ): Promise<number>;
  };
  /** Keeps a broadcast's coins from the agent (`settle` of its coins); whether it is stored. */
  noteSpend(attempt: SpendAttempt, outcome: SpendOutcome | 'refused'): Promise<boolean>;
  /** Whether a broadcast spent the coin, for a page (`spentSince` of the agent's coins). */
  spentSince(outpoint: string, since: number): Promise<SpendOutcome | null>;
  /** `SpendLedger.spentToday`. */
  spentToday(accountId: string): Promise<number>;
}

const UNREADABLE = 'spent-coins-unreadable' satisfies SpentCoinRefusal;

function refused(reason: string): Cat21SpendReply {
  return { ok: false, reason };
}

export async function answerCat21SpendRequest(
  request: Cat21SpendRequest,
  sender: unknown,
  wires: Cat21SpendWires
): Promise<Cat21SpendReply> {
  if (!wires.isOwnPage(sender)) return refused('sender-refused');
  if (request.kind === 'coins-spent') {
    const { attemptId: id, outpoints, outcome } = request;
    // It books nothing.
    return (await wires.noteSpend({ id, outpoints }, outcome))
      ? { ok: true, sats: 0 }
      : refused(UNREADABLE);
  }
  if (request.kind === 'coin-state') {
    try {
      const outcome = await wires.spentSince(request.outpoint, request.since);
      return outcome ? refused(refusalOf(outcome)) : { ok: true, sats: 0 };
    } catch {
      return refused(UNREADABLE);
    }
  }
  try {
    const stored = storedAgentAccount(await wires.readRoot(), () => wires.readRoot());
    if (!stored) return refused('no-active-account');
    const { expected } = stored;
    if (expected.accountId !== request.accountId) return refused('account-changed');
    if (request.kind === 'spent-today') {
      return { ok: true, sats: await wires.spentToday(expected.accountId) };
    }
    let psbt: Uint8Array;
    try {
      psbt = hex.decode(request.psbtHex);
    } catch {
      return refused('invalid-psbt');
    }
    // A stored policy that cannot be read refuses: its caps are unknown.
    if (stored.policyDamaged) return refused('policy-unreadable');
    // This signer only books; its autonomous methods refuse without a checked policy.
    const signer = wires.signerFor(expected, stored.readPolicy, null, () => request.coinAddresses);
    return {
      ok: true,
      sats: await signer.bookManualSpend(psbt, request.inputIndexes, request.account),
    };
  } catch (err) {
    return refused(err instanceof SignerError ? err.reason : 'spend-ledger-failed');
  }
}

/** The parts of a `chrome.runtime.Port` the service worker answers on. */
interface SpendPortLike {
  sender?: unknown;
  postMessage(message: unknown): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
}

/**
 * Answers every question on a `CAT21_SPEND_PORT` connection: a request of
 * another shape is refused (`invalid-request`), a failure underneath answers
 * `spend-ledger-failed`, so the asking page never waits on a silent port. A
 * page that closed meanwhile (a disconnected port throws) gets no answer.
 */
export function answerCat21SpendPort(port: SpendPortLike, wires: Cat21SpendWires): void {
  function answer(reply: Cat21SpendReply) {
    try {
      port.postMessage(reply);
    } catch {
      // The page is gone; nobody waits for the answer.
    }
  }
  port.onMessage.addListener(message => {
    if (!isCat21SpendRequest(message)) {
      answer(refused('invalid-request'));
      return;
    }
    void answerCat21SpendRequest(message, port.sender, wires).then(answer, () =>
      answer(refused('spend-ledger-failed'))
    );
  });
}
