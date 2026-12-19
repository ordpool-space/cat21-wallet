/**
 * The agent path's read of an account's coins in the service worker, which has
 * no HTTP cache: the last successful read serves for `AGENT_UTXO_REUSE_MS`,
 * then the coins are read again. A failed read rejects and drops the earlier
 * state, so it is never handed out after a failure; the next call reads anew.
 */

/** Security decision Q9 of the address-scan design: the agent reuses a successful scan for 30 s. */
export const AGENT_UTXO_REUSE_MS = 30_000;

export interface AgentUtxoCacheOptions<K, T> {
  read(key: K): Promise<T>;
  keyOf(key: K): string;
  now(): number;
}

export interface AgentUtxoCache<K, T> {
  get(key: K): Promise<T>;
}

export function createAgentUtxoCache<K, T>({
  read,
  keyOf,
  now,
}: AgentUtxoCacheOptions<K, T>): AgentUtxoCache<K, T> {
  const last = new Map<string, { at: number; value: T }>();
  return {
    async get(key) {
      const id = keyOf(key);
      const hit = last.get(id);
      if (hit && now() - hit.at < AGENT_UTXO_REUSE_MS) return hit.value;
      last.delete(id);
      const value = await read(key);
      last.set(id, { at: now(), value });
      return value;
    },
  };
}
