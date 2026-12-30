/**
 * What the wallet's pages ask the service worker about the spending limits: the limits
 * of every account, saving those of one, turning agent mode off for one, and closing the
 * request to check them. One question per connection on `CAT21_LIMITS_PORT`, so only the service worker answers,
 * and it answers only its own extension pages (`answerCat21LimitsPort`).
 */
import type { AgentPolicy } from 'ordpool-sdk/core';

import {
  type AccountLimits,
  type AgentLimits,
  type SavedLimits,
  asAccountLimits,
  asAgentLimits,
} from './cat21/agent-limits';
import { readStoredAgentPolicy } from './cat21/stored-agent-policy';
import { within } from './storage/within';

export const CAT21_LIMITS_PORT = 'cat21-limits';

type Cat21LimitsRequest =
  | { kind: 'read' }
  | { kind: 'checked'; accountId: string }
  | { kind: 'turn-off'; accountId: string }
  | {
      kind: 'save';
      accountId: string;
      limits: AgentPolicy;
      /** The limits the form was opened with. */
      openedWith: AccountLimits;
    };

/** `<fingerprint hex>:<account index>`, as `accountIdToSliceKey` writes it. */
const ACCOUNT_ID = /^[0-9a-f]{8}:(0|[1-9]\d{0,8})$/u;

/** Longer than the service worker gives storage for one save. */
const ANSWER_LIMIT_MS = 45_000;

/** How long a page waits for the limits before it says that it could not read them. */
const READ_LIMIT_MS = 10_000;

const NOT_SAVED = [
  'old-limits-apply',
  'agent-mode-stays-off',
  'saved-agent-mode-stays-off',
  'saved-agent-mode-off-for-now',
  'agent-mode-off-for-now',
  'agent-mode-off-may-not-last',
  'limits-not-checked',
  'agent-mode-not-checked',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `message` as a request with its limits read strictly, or null for any other shape. */
export function asCat21LimitsRequest(message: unknown): Cat21LimitsRequest | null {
  if (!isRecord(message)) return null;
  if (message.kind === 'read') return { kind: 'read' };
  const { accountId } = message;
  if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) return null;
  if (message.kind === 'checked') return { kind: 'checked', accountId };
  if (message.kind === 'turn-off') return { kind: 'turn-off', accountId };
  if (message.kind !== 'save') return null;
  const limits = readStoredAgentPolicy(message.limits);
  const openedWith = asAccountLimits(message.openedWith);
  return limits && openedWith ? { kind: 'save', accountId, limits, openedWith } : null;
}

/** The parts of a `chrome.runtime.Port` one question needs. */
interface LimitsPortLike {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

type Connect = (info: { name: string }) => LimitsPortLike;

/** The first answer to `request`, or a failure when none comes in time. */
async function ask(connect: Connect, limitMs: number, request: Cat21LimitsRequest) {
  const port = connect({ name: CAT21_LIMITS_PORT });
  try {
    return await within(
      limitMs,
      'the spending limits',
      new Promise<unknown>((resolve, reject) => {
        port.onMessage.addListener(resolve);
        port.onDisconnect.addListener(() => reject(new Error('the service worker is gone')));
        port.postMessage(request);
      })
    );
  } finally {
    port.disconnect();
  }
}

export async function askForLimits(connect: Connect): Promise<AgentLimits> {
  const limits = asAgentLimits(await ask(connect, READ_LIMIT_MS, { kind: 'read' }));
  if (!limits) throw new Error('the spending limits could not be read');
  return limits;
}

async function askForChange(connect: Connect, request: Cat21LimitsRequest): Promise<SavedLimits> {
  const answer = await ask(connect, ANSWER_LIMIT_MS, request);
  if (!isRecord(answer)) throw new Error('no answer to a save');
  if (answer.outcome === 'stored') return { outcome: 'stored' };
  const notSaved = NOT_SAVED.find(outcome => outcome === answer.outcome);
  if (notSaved) return { outcome: notSaved };
  const stored = asAccountLimits(answer.stored);
  if (answer.outcome !== 'changed' || !stored) throw new Error('no answer to a save');
  return { outcome: 'changed', stored };
}

export function askToSaveLimits(
  connect: Connect,
  request: Omit<Extract<Cat21LimitsRequest, { kind: 'save' }>, 'kind'>
): Promise<SavedLimits> {
  return askForChange(connect, { kind: 'save', ...request });
}

export function askToTurnAgentModeOff(connect: Connect, accountId: string): Promise<SavedLimits> {
  return askForChange(connect, { kind: 'turn-off', accountId });
}

export async function sayLimitsAreChecked(connect: Connect, accountId: string): Promise<void> {
  const answer = await ask(connect, READ_LIMIT_MS, { kind: 'checked', accountId });
  if (!isRecord(answer) || answer.outcome !== 'stored') throw new Error('not stored');
}
