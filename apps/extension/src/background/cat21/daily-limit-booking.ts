import { NBSP, formatSats } from 'ordpool-sdk/core';

import type { Cat21RpcResult, DailyLimitBooking } from './types';

/**
 * Runs one action and adds to its denial what the attempt booked. The spend is
 * booked before the signature and never given back, so a refusal by the node,
 * a busy API, an unclear outcome or an orderbook refusal keeps it, and the
 * agent has to count with it. `bookedSats` is the running total of the
 * bookings; a denial without a booking (every check before it) stays as it is.
 */
export async function namingWhatStaysBooked(
  bookedSats: () => number,
  run: () => Promise<Cat21RpcResult>
): Promise<Cat21RpcResult> {
  const before = bookedSats();
  const result = await run();
  const booked = bookedSats() - before;
  if (result.ok || booked <= 0) return result;
  const amount = `${formatSats(booked)}${NBSP}${booked === 1 ? 'sat' : 'sats'}`;
  const dailyLimit: DailyLimitBooking = {
    bookedSats: booked,
    message: `This attempt still counts towards today's limit, with ${amount}.`,
  };
  return { ok: false, value: { ...result.value, dailyLimit } };
}
