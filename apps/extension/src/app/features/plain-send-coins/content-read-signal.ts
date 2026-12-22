/**
 * How long the reads of one coin's content may take together, so an index that
 * does not answer ends as a failed read. It covers every request of the coin
 * (one per asset), and is as long as the relay waits for an agent's whole
 * action (`RELAY_AUTONOMOUS_ROUNDTRIP_TIMEOUT_MS`).
 *
 * The SDK takes one signal for the whole coin and none per request, so the
 * limit also ends the reads of a coin with very much content while they go on.
 * Such a read would start over each time and end the same way: what this limit
 * ended is not read again by itself (`contentReadEndedByLimit`), only when the
 * person asks for it or opens the dialog again.
 */
const CONTENT_READ_TIMEOUT_MS = 120_000;

/** What is read of a coin: its content scan, or the cat coin an action moves. */
type ContentRead = 'scan' | 'cat-coin';

const endedByLimit = new Set<string>();

function readKey(read: ContentRead, outpoint: string): string {
  return `${read} ${outpoint}`;
}

/**
 * Reads one coin's content under the time limit and remembers whether the
 * limit ended it, until a later read of the same kind ends otherwise.
 */
export async function readContentWithinLimit<T>(
  read: ContentRead,
  outpoint: string,
  readContent: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const signal = AbortSignal.timeout(CONTENT_READ_TIMEOUT_MS);
  const key = readKey(read, outpoint);
  try {
    return await readContent(signal);
  } finally {
    if (signal.aborted) endedByLimit.add(key);
    else endedByLimit.delete(key);
  }
}

/** Whether the time limit ended the last scan or the last cat-coin read of the coin. */
export function contentReadEndedByLimit(outpoint: string): boolean {
  return (
    endedByLimit.has(readKey('scan', outpoint)) || endedByLimit.has(readKey('cat-coin', outpoint))
  );
}
