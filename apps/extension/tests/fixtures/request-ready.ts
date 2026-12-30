/**
 * How long the window of a site's request may take until its "Confirm" or
 * "Approve" can be pressed. The window reads the coins first, and those reads
 * share the wallet's limiter for address requests (sliding-window-limiter.ts in
 * packages/utils) with the scan of the account's addresses after the sign-in.
 */
export const requestReady = { timeout: 40_000 };
