/**
 * What the wallet says while its spend ledger is damaged (`spend-ledger.ts`). `opensAt`
 * is when a new ledger begins, or null while that day could not be stored.
 */
const DAY_MS = 86_400_000;

/** What a person reads in the window, and ticks to go on. */
export const DAY_NOT_CHECKED_NOTICE =
  "The wallet's record of what you spent today is damaged, so your daily limit cannot be checked. Your other limits still apply.";
export const DAY_NOT_CHECKED_TICK = 'I know that my daily limit is not checked this time';

/**
 * Day and time in the person's own time zone, since the ledger's day changes at midnight
 * UTC. The year stands with it where the day alone could be taken for a nearer one.
 */
function dayAndTime(at: number, now: number): string {
  const isFar = at - now > 300 * DAY_MS;
  const day = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    ...(isFar ? { year: 'numeric' } : {}),
  }).format(at);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return `${day}, ${time}`;
}

function lockEnd(opensAt: number | null, now: number): string {
  return opensAt === null ? 'for now' : `until ${dayAndTime(opensAt, now)}`;
}

/** The answer to an agent: its spend is refused as the daily limit used up. */
export function agentLockedDetail(opensAt: number | null, now = Date.now()): string {
  return `spend-above-daily-cap: The wallet's record of what was spent is damaged. Agent spending is locked ${lockEnd(opensAt, now)}.`;
}

/** What the window of an agent's request says instead of Approve. */
export function agentWindowLockedSentence(opensAt: number | null, now = Date.now()): string {
  return `The wallet's record of what you spent today is damaged, so an agent cannot spend ${lockEnd(opensAt, now)}. You can do this yourself in the wallet.`;
}
