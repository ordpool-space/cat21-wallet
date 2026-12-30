/**
 * Hands a finished transaction to a bitcoin API (`POST <bitcoinUrl>/tx`, the hex
 * as plain text), given up when `signal` says so. Only `createSendTransaction` sends with it.
 */
export function postTransaction(
  bitcoinUrl: string,
  rawTx: string,
  signal: AbortSignal
): Promise<Response> {
  return fetch(`${bitcoinUrl}/tx`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: rawTx,
    signal,
  });
}
