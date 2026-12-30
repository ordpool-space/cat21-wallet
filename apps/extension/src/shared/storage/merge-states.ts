/**
 * What a window stores when another one of the same wallet may have stored since. Each window
 * holds the whole state, so what it did not change itself can be older than what is stored.
 */

interface States {
  /** The state of this window as of its last write, or as it took it over. */
  known: unknown;
  /** The state of this window now. */
  own: unknown;
  /** What is stored now. */
  stored: unknown;
}

/** The state to store. The slices of `_whole` belong together and come from one state. */
export function mergeStates({ own }: States, _whole: readonly string[]): unknown {
  return own;
}
