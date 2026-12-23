interface ActivityRead {
  data?: readonly unknown[];
  isError: boolean;
  isPaused: boolean;
}

/**
 * HACK -- Cat21: whether an activity read has to say that it was not read: it
 * failed and there is no entry from before, or it waits for the network and
 * never had an answer. A disabled read asks nothing and is neither.
 */
export function isActivityNotRead({ data, isError, isPaused }: ActivityRead): boolean {
  if (!data) return isError || isPaused;
  return isError && data.length === 0;
}
