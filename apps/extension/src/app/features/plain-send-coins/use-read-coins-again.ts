import { useInterval } from '@leather.io/ui';
import { secondsInMs } from '@leather.io/utils';

/** How often a wallet without the funds is asked again. */
export const coinsReadInterval = secondsInMs(15);

/**
 * Reads the coins again while a send falls short, so the send opens by itself
 * once the funds are there.
 */
export function useReadCoinsAgain(fallsShort: boolean, refetchCoins: () => Promise<void>) {
  useInterval(() => refetchCoins(), coinsReadInterval, { enabled: fallsShort });
}
