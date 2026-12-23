/* HACK -- Cat21: how old a price may be and when it is asked for again. The
   shared price read, the wallet's price query and a price restored from the
   stored cache all follow these rules. The present time is always passed in,
   in milliseconds. */
import { hoursInMs, minutesInMs, secondsInMs } from '@leather.io/utils';

/** A price whose own time lies further back counts as no price. */
const priceMaxAgeMs = hoursInMs(3);

/** How long an open, visible window shows a price before it asks again. */
export const priceRefreshMs = minutesInMs(10);

/** How long it waits after a failed read. */
const priceRetryMs = minutesInMs(1);

/** How long one request may take, its body included. */
export const priceRequestTimeoutMs = secondsInMs(15);

interface TimedPrice {
  /** When the backend took the price, Unix seconds. */
  time: number;
}

/** How long the price still counts, 0 once it is older than three hours. */
export function msUntilPriceExpires(price: TimedPrice, now: number): number {
  return Math.max(0, secondsInMs(price.time) + priceMaxAgeMs + 1 - now);
}

export function isPriceCurrent(price: TimedPrice, now: number): boolean {
  return msUntilPriceExpires(price, now) > 0;
}

interface LastPriceRead {
  /** When the last answer came. */
  answeredAt: number;
  /** When the last read failed, null when it answered. */
  failedAt: number | null;
}

/**
 * How long until the price may be asked for again: ten minutes after an
 * answer, one minute after a failure. A device clock set back never makes it
 * longer than that.
 */
export function msUntilNextPriceRead({ answeredAt, failedAt }: LastPriceRead, now: number): number {
  const wait = failedAt === null ? priceRefreshMs : priceRetryMs;
  const due = (failedAt ?? answeredAt) + wait;
  return Math.min(wait, Math.max(0, due - now));
}
