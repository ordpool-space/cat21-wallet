/**
 * The agent path's read of an account's coins in the service worker, which has
 * no HTTP cache: the last successful read serves for `AGENT_UTXO_REUSE_MS`,
 * then the coins are read again. A failed read rejects and drops the earlier
 * state, so it is never handed out after a failure; the next call reads anew.
 * `drop` ends the reuse early, after a broadcast: the coins it spent are gone.
 */

/** Security decision Q9 of the address-scan design: the agent reuses a successful scan for 30 s. */
export const AGENT_UTXO_REUSE_MS = 30_000;

interface AgentUtxoCacheOptions<K, T> {
  read(key: K): Promise<T>;
  keyOf(key: K): string;
  now(): number;
}

interface AgentUtxoCache<K, T> {
  get(key: K): Promise<T>;
  /** Forgets every read, those still running included. */
  drop(): void;
}

export function createAgentUtxoCache<K, T>({
  read,
  keyOf,
  now,
}: AgentUtxoCacheOptions<K, T>): AgentUtxoCache<K, T> {
  const last = new Map<string, { at: number; value: T }>();
  /** The reads still running, each with the count of drops at its start. */
  const running = new Set<{ id: string; drops: number; done: Promise<unknown> }>();
  let drops = 0;

  /**
   * Waits out the reads of `id` that started before the last drop. The address
   * scan underneath is shared by callers that ask while it runs, so a read
   * started beside an old one would get the old one's answer.
   */
  async function outdatedReadsDone(id: string): Promise<void> {
    let outdated = [...running].filter(r => r.id === id && r.drops !== drops);
    while (outdated.length > 0) {
      await Promise.allSettled(outdated.map(r => r.done));
      outdated = [...running].filter(r => r.id === id && r.drops !== drops);
    }
  }

  return {
    async get(key) {
      const id = keyOf(key);
      const hit = last.get(id);
      if (hit && now() - hit.at < AGENT_UTXO_REUSE_MS) return hit.value;
      last.delete(id);
      await outdatedReadsDone(id);
      const done = read(key);
      const entry = { id, drops, done };
      running.add(entry);
      try {
        const value = await done;
        if (entry.drops === drops) last.set(id, { at: now(), value });
        return value;
      } finally {
        running.delete(entry);
      }
    },
    drop() {
      drops += 1;
      last.clear();
    },
  };
}
