import { type MadeFor, ownerChange } from '@shared/cat21/signed-for';

/**
 * The cat number a per-cat button passes in `location.state.prefilledCatNumber`
 * (the cat list's Send and List for sale), or null when the page was opened
 * without one or with anything that is not a cat number. It counts only for the
 * account and the network whose list it was chosen in (`madeFor` in the state).
 */
export function prefilledCatNumberOf(state: unknown, now: MadeFor): number | null {
  if (typeof state !== 'object' || state === null || !('prefilledCatNumber' in state)) {
    return null;
  }
  if (ownerChange('madeFor' in state ? state.madeFor : undefined, now)) return null;
  const { prefilledCatNumber } = state;
  return typeof prefilledCatNumber === 'number' &&
    Number.isSafeInteger(prefilledCatNumber) &&
    prefilledCatNumber >= 0
    ? prefilledCatNumber
    : null;
}
