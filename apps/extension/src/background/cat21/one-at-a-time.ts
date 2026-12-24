export type OneAtATime = <T>(step: () => Promise<T>) => Promise<T>;

/**
 * Runs steps strictly one after another, for a read and a write of one storage
 * key that belong together. A step starts once every earlier one is over; its
 * result and its failure go to its own caller, and a failure holds up no later step.
 * It is not reentrant: a step that waits for another one of the same queue never ends.
 */
export function createOneAtATime(): OneAtATime {
  let queue: Promise<unknown> = Promise.resolve();
  return step => {
    const result = queue.then(step);
    // The queue only orders the steps; each caller gets its own outcome.
    queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  };
}
