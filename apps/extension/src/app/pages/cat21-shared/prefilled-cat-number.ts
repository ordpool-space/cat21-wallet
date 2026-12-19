/**
 * The cat number a per-cat button passes in `location.state.prefilledCatNumber`
 * (the cat list's Send and List for sale), or null when the page was opened
 * without one or with anything that is not a cat number.
 */
export function prefilledCatNumberOf(state: unknown): number | null {
  if (typeof state !== 'object' || state === null || !('prefilledCatNumber' in state)) {
    return null;
  }
  const { prefilledCatNumber } = state;
  return typeof prefilledCatNumber === 'number' &&
    Number.isSafeInteger(prefilledCatNumber) &&
    prefilledCatNumber >= 0
    ? prefilledCatNumber
    : null;
}
