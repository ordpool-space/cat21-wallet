/**
 * How long a sign-in to the orderbook lasts that the wallet signs for itself. A sign-in
 * cannot be ended early, and the wallet makes the next one on its own, so it is short.
 */
export const ownSessionMs = 60 * 60 * 1_000;
