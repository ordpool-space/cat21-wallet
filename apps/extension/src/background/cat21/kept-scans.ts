/**
 * `scan` with one answer kept per network and outpoint for the worker's life, as
 * the popup's query cache keeps it: what sits on a confirmed output does not
 * change. Calls that overlap share one scan; a failed one is not kept.
 */
export function keepScans<N extends string, T>(
  scan: (network: N, outpoint: string) => Promise<T>
): (network: N, outpoint: string) => Promise<T> {
  const kept = new Map<string, Promise<T>>();
  return (network, outpoint) => {
    const key = `${network} ${outpoint}`;
    const known = kept.get(key);
    if (known) return known;
    const scanning = scan(network, outpoint);
    kept.set(key, scanning);
    void scanning.catch(() => kept.delete(key));
    return scanning;
  };
}
