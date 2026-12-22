/**
 * How long the reads of one coin's content may take together, so an index that
 * does not answer ends as a failed read and the coin is read again. It covers
 * every request of the coin (one per asset), and is as long as the relay waits
 * for an agent's whole action (`RELAY_AUTONOMOUS_ROUNDTRIP_TIMEOUT_MS`).
 */
const CONTENT_READ_TIMEOUT_MS = 120_000;

/** The signal that ends the reads of one coin's content (`CONTENT_READ_TIMEOUT_MS`). */
export function contentReadSignal(): AbortSignal {
  return AbortSignal.timeout(CONTENT_READ_TIMEOUT_MS);
}
