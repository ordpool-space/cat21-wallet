/**
 * What a window stores when another one of the same wallet may have stored since. Each window
 * holds the whole state, so what it did not change itself can be older than what is stored.
 */

interface States {
  /**
   * What the storage can have of this window: its state as of the last write that succeeded, or
   * as it took it over, and as of each write that failed since. One that failed may have landed.
   */
  known: readonly unknown[];
  /** The state of this window now. */
  own: unknown;
  /** What is stored now. */
  stored: unknown;
}

/** What the storage can have (`known`) once the write of this state failed, each state once. */
export function withFailed(known: readonly unknown[], _state: unknown): readonly unknown[] {
  return known;
}

/** The state to store. The slices of `whole` belong together and come from one state. */
export function mergeStates(
  { own }: States,
  _: { whole: readonly string[]; isActiveChosen: boolean }
): unknown {
  return own;
}
