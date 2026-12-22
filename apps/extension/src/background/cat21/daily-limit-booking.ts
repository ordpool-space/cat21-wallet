import { NBSP, formatSats } from 'ordpool-sdk/core';

import type { Cat21RpcResult, DailyLimitBooking } from './types';

/** The bookings of a signer, running totals. */
export interface LimitBookings {
  /** The sats booked. */
  sats: number;
  /** How many bookings were tried without an answer whether they are stored. */
  unclear: number;
}

/**
 * Runs one action and adds to its denial what the attempt booked. The spend is
 * booked before the signature and never given back, so a refusal by the node,
 * a busy API, an unclear outcome or an orderbook refusal keeps it, and the
 * agent has to count with it. Of a booking nothing confirms, the denial says
 * that it is not known. A denial without a booking (every check before it)
 * stays as it is.
 */
export async function namingWhatStaysBooked(
  bookings: () => LimitBookings,
  run: () => Promise<Cat21RpcResult>
): Promise<Cat21RpcResult> {
  const before = bookings();
  const result = await run();
  const after = bookings();
  if (result.ok) return result;
  if (after.unclear > before.unclear) {
    const dailyLimit: DailyLimitBooking = {
      bookedSats: null,
      message: "It is not known whether this attempt counts towards today's limit.",
    };
    return { ok: false, value: { ...result.value, dailyLimit } };
  }
  const booked = after.sats - before.sats;
  if (booked <= 0) return result;
  const amount = `${formatSats(booked)}${NBSP}${booked === 1 ? 'sat' : 'sats'}`;
  const dailyLimit: DailyLimitBooking = {
    bookedSats: booked,
    message: `This attempt still counts towards today's limit, with ${amount}.`,
  };
  return { ok: false, value: { ...result.value, dailyLimit } };
}
