/**
 * The service worker's answer to the popup's spend questions
 * (`Cat21SpendRequest`): the account's spend booked today, and booking a
 * manual signature's spend before the popup signs, both on the spend ledger
 * the agent's calls book into, so the daily limits count both modes on one
 * counter (HARD RULE #12).
 *
 * Only our own extension pages are answered (`isOwnPage`). The account the
 * popup names must be the active account of the stored wallet state; another
 * one is refused, so a popup left open on a switched account cannot book onto
 * the wrong one. So must the network a booking names, or the question before an ask is
 * published (`in-use`). The policy is read fresh in the step that books.
 *
 * Who asked for a spend counts while the ledger is damaged. It is read from the kept
 * request of the window, which the service worker wrote itself, and never taken from the
 * page: a request that is not found or cannot be read counts as an agent's.
 */
import { hex } from '@scure/base';
import type { AgentPolicy } from 'ordpool-sdk/core';

import {
  type Cat21SpendReply,
  type Cat21SpendRequest,
  isCat21SpendRequest,
} from '@shared/cat21-spend-messages';
import type { AccountLimits } from '@shared/cat21/agent-limits';
import { LIMITS_UNREADABLE } from '@shared/cat21/stored-agent-policy';

import { type ExpectedAccount, SignerError } from './background-signer';
import { storedAgentAccount } from './decode-agent-policy';
import type { Cat21Transport } from './mode-resolver';
import { RecordDamagedError } from './spend-ledger';
import { StateUnreadableError, readKnownRoot } from './stored-root';

interface Cat21SpendWires {
  /** Whether the sender is one of our own extension pages (`isOwnExtensionPageSender`). */
  isOwnPage(sender: unknown): boolean;
  /** The stored redux root (`persist:root`). */
  readRoot(): Promise<unknown>;
  /** The limits of an account as they count now (`agent-limits.ts`). */
  readLimits(accountId: string): Promise<AccountLimits>;
  /** The background signer for `expected`, its policy read by `readPolicy`. */
  signerFor(
    expected: ExpectedAccount,
    readPolicy: () => Promise<AgentPolicy | undefined>,
    checkedPolicy: AgentPolicy | null
  ): {
    bookManualSpend(
      psbt: Uint8Array,
      inputIndexes: 'all' | number[],
      own: { paymentAddress: string; ordinalsAddress: string; ordinalsPublicKey: string },
      unbooked: { isByAgent(): Promise<boolean>; isTicked: boolean }
    ): Promise<number>;
  };
  /** How the kept request `requestId` came in, null when there is none. */
  transportOf(requestId: string): Promise<Cat21Transport | null>;
  /** `SpendLedger.spentToday`. */
  spentToday(accountId: string): Promise<number>;
}

function refused(reason: string): Cat21SpendReply {
  return { ok: false, reason };
}

async function isByAgent(requestId: string | null, wires: Cat21SpendWires): Promise<boolean> {
  if (requestId === null) return false;
  try {
    return (await wires.transportOf(requestId)) !== 'popup';
  } catch {
    return true;
  }
}

export async function answerCat21SpendRequest(
  request: Cat21SpendRequest,
  sender: unknown,
  wires: Cat21SpendWires
): Promise<Cat21SpendReply> {
  if (!wires.isOwnPage(sender)) return refused('sender-refused');
  try {
    const stored = await storedAgentAccount(
      await readKnownRoot(() => wires.readRoot()),
      () => wires.readRoot(),
      id => wires.readLimits(id)
    );
    if (!stored) return refused('no-active-account');
    const { expected } = stored;
    if (expected.accountId !== request.accountId) return refused('account-changed');
    if (request.kind === 'spent-today') {
      return { ok: true, sats: await wires.spentToday(expected.accountId) };
    }
    // By its id: two test networks have the same mode.
    if (stored.networkConfiguration.id !== request.networkId) return refused('account-changed');
    if (request.kind === 'in-use') return { ok: true, sats: 0 };
    let psbt: Uint8Array;
    try {
      psbt = hex.decode(request.psbtHex);
    } catch {
      return refused('invalid-psbt');
    }
    // A stored policy that cannot be read refuses: its caps are unknown.
    if (stored.policyDamaged) return refused(LIMITS_UNREADABLE);
    // This signer only books; its autonomous methods refuse without a checked policy.
    const signer = wires.signerFor(expected, stored.readPolicy, null);
    return {
      ok: true,
      sats: await signer.bookManualSpend(psbt, request.inputIndexes, request.account, {
        isByAgent: () => isByAgent(request.requestId, wires),
        isTicked: request.isTicked,
      }),
    };
  } catch (err) {
    if (err instanceof StateUnreadableError) return refused('storage-failed');
    // Told apart from storage that fails: the window says when a damaged ledger ends.
    if (
      err instanceof RecordDamagedError ||
      (err instanceof SignerError &&
        (err.reason === 'record-damaged' || err.reason === 'agent-locked'))
    ) {
      return { ok: false, reason: err.reason, opensAt: err.opensAt };
    }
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
