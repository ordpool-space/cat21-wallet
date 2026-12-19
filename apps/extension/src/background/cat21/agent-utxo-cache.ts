/* Spec sketch: the agent path's read of the payment account's coins. */

export interface AgentUtxoCacheOptions<T> {
  read(): Promise<T>;
  now(): number;
}

export interface AgentUtxoCache<T> {
  /** The last successful read while it is younger than the reuse window, else a new read. */
  get(): Promise<T>;
}

export function createAgentUtxoCache<T>(_options: AgentUtxoCacheOptions<T>): AgentUtxoCache<T> {
  throw new Error('not implemented: spec commit');
}
