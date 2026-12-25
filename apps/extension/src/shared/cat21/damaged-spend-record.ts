/**
 * What the wallet says while its spend ledger is damaged (`spend-ledger.ts`).
 */
const DAY_MS = 86_400_000;

/** What a person reads in the window, and ticks to go on. */
export const DAY_NOT_CHECKED_NOTICE =
  "The wallet's record of what you spent today is damaged, so your daily limit cannot be checked. Your other limits still apply.";
export const DAY_NOT_CHECKED_TICK = 'I know that my daily limit is not checked this time';

/**
 * When a new ledger begins and an agent can spend again: the moment itself, or the earliest
 * it can be while the day it follows from could not be stored; null while nothing is known.
 */
export type OpensAt = number | { atLeast: number } | null;

export function isOpensAt(value: unknown): value is OpensAt {
  if (value === null || typeof value === 'number') return true;
  return typeof value === 'object' && 'atLeast' in value && typeof value.atLeast === 'number';
}

/**
 * Day and time of a moment, in UTC or else in the person's own time zone. Never the day
 * alone: the ledger's day changes at midnight UTC. The year stands with it where the day
 * could be taken for a nearer one.
 */
function dayAndTime(at: number, now: number, timeZone?: 'UTC'): string {
  const isFar = at - now > 300 * DAY_MS;
  const day = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    ...(isFar ? { year: 'numeric' } : {}),
    timeZone,
  }).format(at);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(at);
  return `${day}, ${time}`;
}

/** The answer to an agent, in UTC: its spend is refused as the daily limit used up. */
export function agentLockedDetail(opensAt: OpensAt, now = Date.now()): string {
  const damaged = "spend-above-daily-cap: The wallet's record of what was spent is damaged";
  if (opensAt === null) {
    return `${damaged}, and a new one could not be stored yet, so nothing was signed.`;
  }
  if (typeof opensAt === 'number') {
    return `${damaged}. Agent spending is locked until ${dayAndTime(opensAt, now, 'UTC')} (UTC).`;
  }
  return `${damaged}. Agent spending is locked at least until ${dayAndTime(opensAt.atLeast, now, 'UTC')} (UTC). Trying again before then does not help.`;
}

function windowLockEnd(opensAt: OpensAt, now: number): string {
  if (opensAt === null) return 'for now';
  if (typeof opensAt === 'number') return `until ${dayAndTime(opensAt, now)}`;
  return `at least until ${dayAndTime(opensAt.atLeast, now)}`;
}

/** What the window of an agent's request says instead of Approve. */
export function agentWindowLockedSentence(opensAt: OpensAt, now = Date.now()): string {
  return `The wallet's record of what you spent today is damaged, so an agent cannot spend ${windowLockEnd(opensAt, now)}. You can do this yourself in the wallet.`;
}
