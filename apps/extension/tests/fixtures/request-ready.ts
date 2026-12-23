/**
 * How long the window of a site's request may take until its "Confirm" or
 * "Approve" can be pressed. The window reads the coins first, and those reads
 * share the wallet's request limiter (30 requests in 5 s, bitcoin-rate-limiter.ts
 * in packages/query) with the scan of the account's addresses after the sign-in.
 */
export const requestReady = { timeout: 40_000 };
