import { vi } from 'vitest';

/**
 * Stands in for `use-deliberate-press` in a spec about something else, so that a
 * button that is off there is off for the reason the test names, and not because
 * its second has not passed. `hold.isReal = true` gives a test the real one, and
 * `hold.shown` is what the button last drawn approves.
 *
 * vi.mock('@app/features/shown-fee/use-deliberate-press', () =>
 *   import('@tests/unit/approve-without-hold')
 * );
 */
const actual = await vi.importActual<typeof import('@app/features/shown-fee/use-deliberate-press')>(
  '@app/features/shown-fee/use-deliberate-press'
);

export const hold: { isReal: boolean; shown: string | null } = { isReal: false, shown: null };

export function useDeliberatePress(shown: string | null) {
  const press = actual.useDeliberatePress(shown);
  hold.shown = shown;
  if (hold.isReal) return press;
  return {
    isHeld: shown === null,
    pressProps: (onPress: () => unknown) => ({ onClick: () => void onPress() }),
  };
}
